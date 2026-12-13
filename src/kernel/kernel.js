import { LLMClient } from './llm.js';
import { MemoryStore } from './memory.js';
import { SelfState } from './state.js';
import { SessionStore } from './session.js';
import { buildSystemPrompt } from './persona.js';
import { summarizeExchange } from './reflection.js';
import { resolveOptions } from './options.js';

export class KernelError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.name = 'KernelError';
    this.status = status;
  }
}

/**
 * Animus 内核。
 *
 * 只负责三件事：调用大模型、维护长期记忆、维护会话与内在状态。
 * 它不依赖 HTTP、不读取环境变量、不引用任何 UI；所有配置由调用方注入。
 * HTTP API、终端、未来的智能体主循环都应作为它的上层消费者。
 */
export class AnimusKernel {
  /**
   * @param {object} [options]
   * @param {string} [options.dataDir] 记忆与会话的存储目录
   * @param {object} [options.llm] { baseURL, apiKey, model, temperature, maxTokens, timeoutMs }
   * @param {object} [options.memory] { maxEpisodes, recallLimit }
   * @param {object} [options.session] { maxMessages, maxSessions }
   * @param {boolean} [options.reflection] 是否在每轮后沉淀记忆
   * @param {object} [options.identity] { name, version, tagline }
   * @param {Function} [options.systemPromptBuilder] 自定义人格提示词构建器
   * @param {object} [options.llmClient] 注入自定义模型客户端（需实现 stream/complete）
   * @param {Function} [options.clock]
   */
  constructor(options = {}) {
    this.options = resolveOptions(options);
    this.identity = this.options.identity;
    this.llm = options.llmClient || new LLMClient(this.options.llm);
    this.memory = new MemoryStore({
      dir: this.options.dataDir,
      ...this.options.memory,
      clock: this.options.clock,
    });
    this.state = new SelfState({ dir: this.options.dataDir, clock: this.options.clock });
    this.sessions = new SessionStore({
      dir: this.options.dataDir,
      ...this.options.session,
      clock: this.options.clock,
    });
    this.createdAt = this.options.clock();
    this._closed = false;
  }

  get dataDir() {
    return this.options.dataDir;
  }

  _assertOpen() {
    if (this._closed) throw new KernelError('内核已关闭', 409);
  }

  /** 不包含密钥的运行摘要，可直接暴露给健康检查。 */
  health() {
    return {
      ok: true,
      name: this.identity.name,
      version: this.identity.version,
      tagline: this.identity.tagline,
      uptimeSec: Math.round((this.options.clock() - this.createdAt) / 1000),
      model: this.llm.model || this.options.llm.model,
      baseURL: this.llm.baseURL || this.options.llm.baseURL,
      providerHost: this.llm.providerHost || 'unknown',
      hasKey: Boolean(this.llm.hasKey ?? this.options.llm.apiKey),
      reflection: this.options.reflection,
      memories: this.memory.size,
      turns: this.state.snapshot().turns,
    };
  }

  _buildMessages({ session, userText, recalled }) {
    const builder = this.options.systemPromptBuilder || buildSystemPrompt;
    const system = builder({
      identity: this.identity,
      state: this.state.snapshot(),
      memories: recalled,
      session,
    });
    const history = session.messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .map((message) => ({ role: message.role, content: message.content }));
    return [{ role: 'system', content: system }, ...history, { role: 'user', content: userText }];
  }

  /**
   * 进行一轮对话。
   *
   * 通过 onEvent 实时推送：meta / reasoning / delta / state / done / memory。
   * 返回完整结果，便于不关心流式细节的调用方直接使用。
   *
   * @param {object} params
   * @param {string} [params.sessionId] 省略则新建会话
   * @param {string} params.message
   * @param {AbortSignal} [params.signal]
   * @param {(event: object) => void} [params.onEvent]
   * @param {boolean} [params.reflect] 覆盖全局的反思开关
   * @returns {Promise<object>}
   */
  async chat({ sessionId, message, signal, onEvent, reflect = this.options.reflection } = {}) {
    this._assertOpen();
    const userText = String(message ?? '').trim();
    if (!userText) throw new KernelError('消息不能为空', 400);

    const session = this.sessions.ensure(sessionId ? String(sessionId) : undefined);
    const recalled = this.memory.recall(userText);
    const messages = this._buildMessages({ session, userText, recalled });
    this.sessions.append(session, 'user', userText);

    const emit = (event) => {
      if (!onEvent) return;
      try {
        onEvent(event);
      } catch (err) {
        this.options.logger?.error?.('[animus:kernel] onEvent 回调异常:', err.message);
      }
    };

    emit({
      type: 'meta',
      sessionId: session.id,
      model: this.llm.model || this.options.llm.model,
      recalled: recalled.map((memory) => ({
        id: memory.id,
        summary: memory.summary,
        ts: memory.ts,
        score: memory.score,
      })),
    });

    const result = await this.llm.stream(messages, {
      signal,
      onReasoning: (text) => emit({ type: 'reasoning', text }),
      onContent: (text) => emit({ type: 'delta', text }),
    });

    this.sessions.append(session, 'assistant', result.content, {
      reasoning: result.reasoning ? result.reasoning.slice(0, 8000) : undefined,
    });
    const nextState = this.state.observe(userText, result.content);
    emit({ type: 'state', state: nextState });
    emit({
      type: 'done',
      usage: result.usage,
      finishReason: result.finishReason,
      model: result.model,
      content: result.content,
    });

    let memory = null;
    if (reflect && result.content) {
      try {
        const summarized = await summarizeExchange({
          llm: this.llm,
          userText,
          assistantText: result.content,
        });
        memory = this.memory.add({
          sessionId: session.id,
          user: userText,
          assistant: result.content,
          summary: summarized.summary,
          keywords: summarized.keywords,
          salience: summarized.salience,
        });
        emit({ type: 'memory', memory, memoryCount: this.memory.size });
      } catch (err) {
        this.options.logger?.error?.('[animus:kernel] 记忆沉淀失败:', err.message);
      }
    }

    return {
      sessionId: session.id,
      content: result.content,
      reasoning: result.reasoning,
      usage: result.usage,
      finishReason: result.finishReason,
      model: result.model,
      state: nextState,
      memory,
      recalled,
    };
  }

  /** 手动写入一条长期记忆（供上层智能体主动记录）。 */
  remember({ sessionId = null, user = '', assistant = '', summary, keywords = [], salience = 0.5, ts } = {}) {
    this._assertOpen();
    if (!String(summary || '').trim()) throw new KernelError('summary 不能为空', 400);
    return this.memory.add({ sessionId, user, assistant, summary, keywords, salience, ts });
  }

  recall(query, limit = this.options.memory.recallLimit) {
    this._assertOpen();
    return this.memory.recall(query, limit);
  }

  /** 用一次真实调用自检模型链路。 */
  async verify() {
    this._assertOpen();
    const started = this.options.clock();
    const result = await this.llm.complete(
      [
        { role: 'system', content: '你是健康检查助手，只回复“在线”。' },
        { role: 'user', content: '请回复：在线' },
      ],
      { temperature: 0, maxTokens: 16 },
    );
    const text = (result.content || result.reasoning).trim();
    if (!text) throw new KernelError('模型返回了空内容');
    return {
      ok: true,
      latencyMs: this.options.clock() - started,
      text: text.slice(0, 120),
      usage: result.usage,
      model: result.model,
    };
  }

  /** 刷新磁盘上的待写入数据。 */
  flush() {
    this.memory.flush();
    this.sessions.flush();
  }

  close() {
    if (this._closed) return;
    this.flush();
    this._closed = true;
  }
}

export function createKernel(options = {}) {
  return new AnimusKernel(options);
}
