import { createProtocolClient } from './protocols.js';
import { MemoryStore } from './memory.js';
import { SelfState } from './state.js';
import { SessionStore } from './session.js';
import { ProviderStore } from './providers.js';
import { PersonaStore } from './persona-store.js';
import { PersonaPresetStore } from './personas.js';
import { BUILTIN_PERSONAS } from './preset-library.js';
import { buildStableSystemPrompt, buildRuntimeContext, DEFAULT_PERSONA } from './persona.js';
import { summarizeExchange } from './reflection.js';
import { summarizeMemoriesForArchive, fallbackArchiveBody } from './sleep.js';
import { writeSleepArchive, clearArchives } from './archive.js';
import { resolveOptions } from './options.js';
import {
  AvatarStreamFilter,
  buildAvatarPrompt,
  mergeAvatarControls,
  resolveAvatarPolicy,
} from './avatar.js';

export class KernelError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.name = 'KernelError';
    this.status = status;
  }
}

/** 粗略 token 估算：中文按字、其他字符按 4 字符/token，用于缺少 usage 时。 */
export function estimateTokens(text) {
  const source = String(text || '');
  let cjk = 0;
  let other = 0;
  for (const char of source) {
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(char)) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk + other / 4);
}

export function estimateMessagesTokens(messages = []) {
  let total = 0;
  for (const message of messages) total += 4 + estimateTokens(message?.content);
  return Math.max(1, total);
}

/** 从不同协议的 usage 结构里提取缓存命中 token 数。 */
export function extractCachedTokens(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const candidates = [
    usage.prompt_tokens_details?.cached_tokens,
    usage.cached_tokens,
    usage.prompt_cache_hit_tokens,
    usage.raw?.prompt_tokens_details?.cached_tokens,
    usage.raw?.prompt_cache_hit_tokens,
    usage.raw?.cache_read_input_tokens,
    usage.raw?.cached_tokens,
  ];
  for (const value of candidates) {
    if (Number.isFinite(Number(value))) return Number(value);
  }
  return null;
}

/**
 * Animus 内核。
 *
 * 只负责三件事：调用大模型、维护长期记忆、维护会话与内在状态。
 * 它不依赖 HTTP、不读取环境变量、不引用任何 UI；所有配置由调用方注入。
 * 厂商与模型来自本地 ProviderStore，可在运行时切换，无需重启。
 */
export class AnimusKernel {
  /**
   * @param {object} [options]
   * @param {string} [options.dataDir] 记忆、会话、厂商配置的存储目录
   * @param {object} [options.llm] 首次运行时的种子厂商 { baseURL, apiKey, model, ... }
   * @param {object} [options.memory] { maxEpisodes, recallLimit }
   * @param {object} [options.session] { maxMessages, maxSessions }
   * @param {boolean} [options.reflection] 是否在每轮后沉淀记忆
   * @param {object} [options.identity] { name, version, tagline }
   * @param {Function} [options.systemPromptBuilder] 自定义人格提示词构建器
   * @param {object} [options.llmClient] 注入单一模型客户端（所有厂商共用，主要用于测试）
   * @param {Function} [options.clientFactory] 按厂商创建客户端的工厂
   * @param {Function} [options.clock]
   */
  constructor(options = {}) {
    this.options = resolveOptions(options);
    this.presets = new PersonaPresetStore({
      dataDir: this.options.dataDir,
      seed: this.options.identity,
      clock: this.options.clock,
    });
    this.providers = new ProviderStore({
      dir: this.options.dataDir,
      seed: this.options.llm,
      clock: this.options.clock,
    });
    this.clientFactory = options.clientFactory || ((config) => createProtocolClient(config));
    this._injectedClient = options.llmClient || null;
    this._openPersonaStores();
    this.createdAt = this.options.clock();
    this._closed = false;
    this._sleeping = false;
  }

  /** 打开当前人格自己的记忆、状态、会话与人格文件。 */
  _openPersonaStores() {
    const dir = this.presets.activeDir();
    this.persona = new PersonaStore({ dir, seed: this.options.identity });
    this.memory = new MemoryStore({
      dir,
      ...this.options.memory,
      clock: this.options.clock,
    });
    this.state = new SelfState({ dir, clock: this.options.clock });
    this.sessions = new SessionStore({
      dir,
      ...this.options.session,
      clock: this.options.clock,
    });
  }

  get dataDir() {
    return this.options.dataDir;
  }

  /** 当前人格的记忆文件目录（睡眠归档也在这个目录下）。 */
  get archiveDir() {
    return this.memory.dir;
  }

  get activePersonaId() {
    return this.presets.activeId();
  }

  listPersonas() {
    return { presets: this.presets.list(), active: this.presets.activeId() };
  }

  _personaSnapshot() {
    return {
      active: this.presets.activeId(),
      presets: this.presets.list(),
      persona: this.persona.get(),
      state: this.state.snapshot(),
      memoryCount: this.memory.size,
      sessionCount: this.sessions.list().length,
    };
  }

  /**
   * 切换人格：记忆、内在状态与会话一起切换，互不混合。
   */
  switchPersona(id) {
    this._assertOpen();
    if (this._sleeping) throw new KernelError('正在睡觉，无法切换人格', 409);
    if (!this.presets.get(id)) throw new KernelError('人格不存在', 404);
    if (id === this.presets.activeId()) return this._personaSnapshot();
    this.memory.flush();
    this.sessions.flush();
    this.presets.switch(id);
    this._openPersonaStores();
    return this._personaSnapshot();
  }

  /**
   * 新建人格预设。默认以当前人格为模板（不复制记忆），创建后立即切换。
   */
  createPersona(input = {}) {
    this._assertOpen();
    if (this._sleeping) throw new KernelError('正在睡觉，无法新建人格', 409);
    const base = input.cloneCurrent === false ? DEFAULT_PERSONA : this.persona.get();
    const name = String(input.name || '').trim() || `${base.name} 副本`;
    const tagline = input.tagline !== undefined ? String(input.tagline) : base.tagline;
    const preset = this.presets.create({ name, tagline });
    const persona = new PersonaStore({ dir: this.presets.dirFor(preset.id) });
    persona.update({
      name,
      tagline,
      description: input.description !== undefined ? input.description : base.description,
      principles: input.principles !== undefined ? input.principles : base.principles,
      style: input.style !== undefined ? input.style : base.style,
    });
    this.presets.updateMeta(preset.id, { name, tagline });
    return this.switchPersona(preset.id);
  }

  deletePersona(id) {
    this._assertOpen();
    if (this._sleeping) throw new KernelError('正在睡觉，无法删除人格', 409);
    const wasActive = this.presets.activeId() === id;
    this.presets.remove(id);
    if (wasActive) this._openPersonaStores();
    return this._personaSnapshot();
  }

  /**
   * 导入内置人设库（猫娘「奶糖」、大肥鱼女仆）。已存在的同 ID 预设会跳过。
   * 不会切换当前人格。
   */
  importBuiltinPersonas() {
    this._assertOpen();
    if (this._sleeping) throw new KernelError('正在睡觉，无法导入人格', 409);
    const installed = [];
    const skipped = [];
    for (const definition of BUILTIN_PERSONAS) {
      if (this.presets.get(definition.id)) {
        skipped.push(definition.id);
        continue;
      }
      this.presets.create({
        id: definition.id,
        name: definition.name,
        tagline: definition.tagline,
      });
      const persona = new PersonaStore({ dir: this.presets.dirFor(definition.id) });
      persona.update({
        name: definition.name,
        tagline: definition.tagline,
        description: definition.description,
        principles: definition.principles,
        boundaries: definition.boundaries,
        style: definition.style,
      });
      this.presets.updateMeta(definition.id, {
        name: definition.name,
        tagline: definition.tagline,
      });
      installed.push(definition.id);
    }
    return {
      installed,
      skipped,
      presets: this.presets.list(),
      active: this.presets.activeId(),
    };
  }

  /** 当前人格的身份摘要；名称与标语随人格设置实时变化。 */
  get identity() {
    const persona = this.persona.get();
    return {
      name: persona.name,
      tagline: persona.tagline,
      version: this.options.identity.version,
    };
  }

  /** 当前默认模型对应的客户端；未配置时返回 null。 */
  get llm() {
    if (this._injectedClient) return this._injectedClient;
    let target = null;
    try {
      target = this.providers.resolve();
    } catch {
      target = null;
    }
    return target ? this._clientFor(target.provider, target.model.id, target.reasoningEffort) : null;
  }

  _assertOpen() {
    if (this._closed) throw new KernelError('内核已关闭', 409);
  }

  _clientFor(provider, modelId, reasoningEffort = null) {
    if (this._injectedClient) return this._injectedClient;
    const model = provider.models.find((item) => item.id === modelId);
    const wireEffort = model?.reasoningEfforts?.[reasoningEffort] ?? null;
    return this.clientFactory({
      baseURL: provider.baseURL,
      apiKey: provider.apiKey,
      api: provider.api,
      model: modelId,
      reasoningEffort: wireEffort,
      temperature: this.options.llm.temperature,
      maxTokens: this.options.llm.maxTokens,
      timeoutMs: this.options.llm.timeoutMs,
    });
  }

  _targetFor({ providerId, modelId, reasoningEffort } = {}) {
    const target = this.providers.resolve({ providerId, modelId, reasoningEffort });
    if (!target) throw new KernelError('尚未配置可用模型，请先在设置中添加厂商', 409);
    return target;
  }

  /**
   * 读取历史消息时使用的上下文窗口。
   * 旧消息可能记录了旧的 fallback 窗口，这里统一按当前配置重新计算。
   */
  contextInfo(message = {}) {
    const configured = Number(message.contextWindow);
    let source = message.contextWindowSource;
    let window = configured || null;

    if (source === 'model') {
      window = configured || null;
    } else if (configured || source === 'fallback') {
      window = Number(this.options.llm.contextWindowFallback) || configured || null;
      source = 'fallback';
    } else {
      window = Number(this.options.llm.contextWindowFallback) || null;
      source = window ? 'fallback' : null;
    }

    const promptTokens = Number(message.promptTokens);
    const ratio =
      window && promptTokens > 0
        ? Math.min(1, promptTokens / window)
        : Number.isFinite(Number(message.contextRatio))
          ? Number(message.contextRatio)
          : null;

    return {
      contextWindow: window,
      contextWindowSource: source,
      contextRatio: ratio,
    };
  }

  /** 不包含密钥的运行摘要，可直接暴露给健康检查。 */
  health() {    const client = this._injectedClient;
    let target = null;
    if (!client) {
      try {
        target = this.providers.resolve();
      } catch {
        target = null;
      }
    }
    const provider = target?.provider;
    const model = target?.model;

    let providerHost = 'unknown';
    const baseURL = client?.baseURL || provider?.baseURL || '';
    try {
      providerHost = new URL(baseURL).host;
    } catch {
      /* ignore */
    }

    return {
      ok: true,
      name: this.identity.name,
      version: this.identity.version,
      tagline: this.identity.tagline,
      uptimeSec: Math.round((this.options.clock() - this.createdAt) / 1000),
      provider: provider?.id || (client ? 'injected' : null),
      providerName: provider?.name || (client ? '注入客户端' : ''),
      personaId: this.activePersonaId,
      model: client?.model || model?.id || '',
      reasoningEffort: target?.reasoningEffort || null,
      baseURL,
      providerHost,
      hasKey: client ? Boolean(client.hasKey) : Boolean(provider?.apiKey),
      providers: this.providers.list().length,
      reflection: this.options.reflection,
      memories: this.memory.size,
      turns: this.state.snapshot().turns,
    };
  }

  _buildMessages({ session, userText, recalled, avatarPrompt = '' }) {
    const history = session.messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .map((message) => ({ role: message.role, content: message.content }));

    if (this.options.systemPromptBuilder) {
      const builder = this.options.systemPromptBuilder;
      const system = builder({
        identity: this.identity,
        persona: this.persona.get(),
        state: this.state.snapshot(),
        memories: recalled,
        session,
      });
      const runtime = avatarPrompt;
      const userContent = runtime ? `${runtime}\n\n---\n\n${userText}` : userText;
      return {
        messages: [{ role: 'system', content: system }, ...history, { role: 'user', content: userContent }],
        system,
        runtime,
        memoryInRuntime: false,
        history,
        userText,
      };
    }

    const system = buildStableSystemPrompt({
      identity: this.identity,
      persona: this.persona.get(),
    });
    const baseRuntime = buildRuntimeContext({
      state: this.state.snapshot(),
      memories: recalled,
      session,
    });
    const runtime = avatarPrompt ? [baseRuntime, avatarPrompt].filter(Boolean).join('\n\n') : baseRuntime;
    const userContent = runtime ? `${runtime}\n\n---\n\n${userText}` : userText;
    return {
      messages: [{ role: 'system', content: system }, ...history, { role: 'user', content: userContent }],
      system,
      runtime,
      memoryInRuntime: true,
      history,
      userText,
    };
  }

  /**
   * 进行一轮对话。
   *
   * 通过 onEvent 实时推送：meta / reasoning / delta / avatar / state / done / memory。
   * 传入 providerId / modelId 可临时覆盖默认模型，不改变全局设置。
   * 传入 avatar 能力对象后，会启用虚拟形象控制块；控制块永远不会出现在 delta 与最终正文里。
   */
  async chat({
    sessionId,
    message,
    signal,
    onEvent,
    reflect = this.options.reflection,
    providerId,
    modelId,
    reasoningEffort,
    avatar,
  } = {}) {
    this._assertOpen();
    const userText = String(message ?? '').trim();
    if (!userText) throw new KernelError('消息不能为空', 400);

    const target = this._targetFor({ providerId, modelId, reasoningEffort });
    const client = this._clientFor(target.provider, target.model.id, target.reasoningEffort);
    const session = this.sessions.ensure(sessionId ? String(sessionId) : undefined);
    const recalled = this.memory.recall(userText);
    // 被回忆的记忆得到强化，留存曲线变平（间隔重复）
    this.memory.rehearse(recalled.map((memory) => memory.id));
    const avatarPolicy = resolveAvatarPolicy(avatar);
    const avatarPrompt = avatarPolicy.active ? buildAvatarPrompt(avatar, avatarPolicy) : '';
    const built = this._buildMessages({ session, userText, recalled, avatarPrompt });
    const { messages } = built;
    const systemTokens = estimateTokens(built.system);
    const runtimeTokens = estimateTokens(built.runtime);
    const memoryTokens = built.memoryInRuntime
      ? recalled.reduce((sum, memory) => sum + estimateTokens(memory.summary), 0)
      : 0;
    const conversationTokens = estimateMessagesTokens([
      ...built.history,
      { role: 'user', content: built.userText },
    ]);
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
      providerId: target.provider.id,
      providerName: target.provider.name,
      modelId: target.model.id,
      model: client.model || target.model.id,
      reasoningEffort: target.reasoningEffort,
      recalled: recalled.map((memory) => ({
        id: memory.id,
        summary: memory.summary,
        ts: memory.ts,
        score: memory.score,
      })),
    });

    const startedAt = this.options.clock();
    const avatarFilter = new AvatarStreamFilter(avatar);
    let directives = [];
    let streamedAny = false;
    let streamedClean = '';

    const emitFiltered = (filterResult, streamText = true) => {
      for (const segment of filterResult.events) {
        if (segment.type === 'text') {
          if (!segment.text) continue;
          const holdWhitespace = avatarPolicy.timeline && !streamedClean.trim();
          streamedClean += segment.text;
          const text = holdWhitespace ? streamedClean : segment.text;
          if (streamText && (!holdWhitespace || text.trim())) emit({ type: 'delta', text });
        } else if (segment.type === 'avatar') {
          const { type, ...directive } = segment;
          directives.push(directive);
          if (!avatarPolicy.timeline) emit({ type: 'avatar', ...directive });
        }
      }
    };

    const result = await client.stream(messages, {
      signal,
      onReasoning: (text) => emit({ type: 'reasoning', text }),
      onContent: (text) => {
        const chunk = String(text ?? '');
        if (chunk) streamedAny = true;
        emitFiltered(avatarFilter.push(chunk));
      },
    });
    if (!streamedAny) {
      // 未触发 onContent 的客户端也经过同一个过滤器，保留完整的校验状态。
      emitFiltered(avatarFilter.push(String(result.content ?? '')), false);
    }
    emitFiltered(avatarFilter.end());

    let content = streamedClean;
    if (avatarPolicy.timeline) {
      ({ content, directives } = avatarFilter.finalizeTimeline(content, directives));
      if (!content.trim()) throw new KernelError('语义时间线未提供可用正文或台词', 502);
      if (!streamedAny || !streamedClean.trim()) emit({ type: 'delta', text: content });
      for (const directive of directives) emit({ type: 'avatar', ...directive });
    }
    const avatarControl = mergeAvatarControls(directives);

    const finishedAt = this.options.clock();
    const latencyMs = Math.max(0, finishedAt - startedAt);
    const usage = result.usage || null;
    const configuredWindow = Number(target.model.contextWindow) > 0 ? Number(target.model.contextWindow) : null;
    const contextWindow = configuredWindow || Number(this.options.llm.contextWindowFallback) || null;
    const contextWindowSource = configuredWindow ? 'model' : 'fallback';
    const usagePromptTokens = Number(usage?.prompt_tokens);
    const promptTokens = usagePromptTokens > 0 ? usagePromptTokens : estimateMessagesTokens(messages);
    const contextEstimated = !(usagePromptTokens > 0);
    const contextRatio = contextWindow ? Math.min(1, promptTokens / contextWindow) : null;

    const cachedTokens = extractCachedTokens(usage);
    const cacheHitRate =
      cachedTokens === null || !(promptTokens > 0) ? null : Math.min(1, cachedTokens / promptTokens);
    const completionTokens =
      Number(usage?.completion_tokens) > 0
        ? Number(usage.completion_tokens)
        : estimateTokens(result.content || result.reasoning);
    const tps = latencyMs > 0 ? Number(((completionTokens / latencyMs) * 1000).toFixed(1)) : null;

    let systemPart = systemTokens;
    let memoryPart = memoryTokens;
    let runtimePart = Math.max(0, runtimeTokens - memoryTokens);
    let conversationPart = conversationTokens;
    let toolsPart = 0;
    let estimatedSum = systemPart + memoryPart + runtimePart + conversationPart + toolsPart;
    if (estimatedSum > promptTokens && estimatedSum > 0) {
      const scale = promptTokens / estimatedSum;
      systemPart *= scale;
      memoryPart *= scale;
      runtimePart *= scale;
      conversationPart *= scale;
      toolsPart *= scale;
      estimatedSum = promptTokens;
    }
    const contextBreakdown = {
      system: Math.round(systemPart),
      memory: Math.round(memoryPart),
      runtime: Math.round(runtimePart),
      tools: Math.round(toolsPart),
      conversation: Math.round(conversationPart),
      other: Math.max(0, Math.round(promptTokens - estimatedSum)),
    };

    this.sessions.append(session, 'assistant', content, {
      ...(avatarControl ? { avatar: avatarControl } : {}),
      reasoning: result.reasoning ? result.reasoning.slice(0, 8000) : undefined,
      providerId: target.provider.id,
      modelId: target.model.id,
      reasoningEffort: target.reasoningEffort || undefined,
      ts: finishedAt,
      startedAt,
      finishedAt,
      latencyMs,
      usage,
      promptTokens,
      contextWindow,
      contextWindowSource,
      contextEstimated,
      contextRatio,
      cachedTokens,
      cacheHitRate,
      completionTokens,
      tps,
      contextBreakdown,
    });
    const nextState = this.state.observe(userText, content);
    emit({ type: 'state', state: nextState });
    emit({
      type: 'done',
      usage,
      finishReason: result.finishReason,
      model: result.model,
      content,
      avatar: avatarControl,
      startedAt,
      finishedAt,
      latencyMs,
      promptTokens,
      contextWindow,
      contextWindowSource,
      contextEstimated,
      contextRatio,
      cachedTokens,
      cacheHitRate,
      completionTokens,
      tps,
      contextBreakdown,
    });

    let memory = null;
    if (reflect && content) {
      try {
        const summarized = await summarizeExchange({
          llm: client,
          userText,
          assistantText: content,
        });
        memory = this.memory.add({
          sessionId: session.id,
          user: userText,
          assistant: content,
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
      providerId: target.provider.id,
      modelId: target.model.id,
      reasoningEffort: target.reasoningEffort,
      content,
      avatar: avatarControl,
      reasoning: result.reasoning,
      usage: result.usage,
      finishReason: result.finishReason,
      model: result.model,
      startedAt,
      finishedAt,
      latencyMs,
      promptTokens,
      contextWindow,
      contextWindowSource,
      contextEstimated,
      contextRatio,
      cachedTokens,
      cacheHitRate,
      completionTokens,
      tps,
      contextBreakdown,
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

  /**
   * 当前人格的对话统计：每轮耗时、token、上下文窗口使用比例。
   */
  stats() {
    this._assertOpen();
    const sessionList = this.sessions.list();
    const recent = [];
    const perSession = [];
    let messages = 0;
    let turns = 0;
    let totalTokens = 0;
    let latencySum = 0;
    let latencyCount = 0;

    for (const summary of sessionList) {
      const session = this.sessions.get(summary.id);
      if (!session) continue;
      let sessionTurns = 0;
      let sessionLatencySum = 0;
      let sessionLatencyCount = 0;
      let sessionTokens = 0;
      let last = null;

      for (const message of session.messages) {
        messages += 1;
        if (message.role !== 'assistant') continue;
        turns += 1;
        sessionTurns += 1;
        if (Number.isFinite(message.latencyMs)) {
          latencySum += message.latencyMs;
          latencyCount += 1;
          sessionLatencySum += message.latencyMs;
          sessionLatencyCount += 1;
        }
        const tokens = Number(message.usage?.total_tokens);
        if (tokens > 0) {
          totalTokens += tokens;
          sessionTokens += tokens;
        }
        last = message;
        const info = this.contextInfo(message);
        recent.push({
          sessionId: session.id,
          title: session.title,
          ts: message.ts,
          startedAt: message.startedAt || null,
          latencyMs: Number.isFinite(message.latencyMs) ? message.latencyMs : null,
          tokens: Number.isFinite(tokens) ? tokens : null,
          promptTokens: Number.isFinite(Number(message.promptTokens)) ? Number(message.promptTokens) : null,
          contextWindow: info.contextWindow,
          contextWindowSource: info.contextWindowSource,
          contextEstimated: Boolean(message.contextEstimated),
          contextRatio: info.contextRatio,
          cachedTokens: Number.isFinite(Number(message.cachedTokens)) ? Number(message.cachedTokens) : null,
          cacheHitRate: Number.isFinite(Number(message.cacheHitRate)) ? Number(message.cacheHitRate) : null,
          completionTokens: Number.isFinite(Number(message.completionTokens))
            ? Number(message.completionTokens)
            : null,
          tps: Number.isFinite(Number(message.tps)) ? Number(message.tps) : null,
          contextBreakdown: message.contextBreakdown || null,
        });
      }

      perSession.push({
        id: session.id,
        title: session.title,
        updatedAt: session.updatedAt,
        messages: session.messages.length,
        turns: sessionTurns,
        totalTokens: sessionTokens,
        avgLatencyMs: sessionLatencyCount ? Math.round(sessionLatencySum / sessionLatencyCount) : null,
        lastLatencyMs: last && Number.isFinite(last.latencyMs) ? last.latencyMs : null,
        lastPromptTokens: last && Number.isFinite(Number(last.promptTokens)) ? Number(last.promptTokens) : null,
        contextWindow: last ? this.contextInfo(last).contextWindow : null,
        contextWindowSource: last ? this.contextInfo(last).contextWindowSource : null,
        contextEstimated: Boolean(last?.contextEstimated),
        contextRatio: last ? this.contextInfo(last).contextRatio : null,
        lastCacheHitRate: last && Number.isFinite(Number(last.cacheHitRate)) ? Number(last.cacheHitRate) : null,
        lastTps: last && Number.isFinite(Number(last.tps)) ? Number(last.tps) : null,
        lastAt: last?.ts || null,
      });
    }

    recent.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const latest = recent[0] || null;

    return {
      personaId: this.activePersonaId,
      sessions: sessionList.length,
      totals: {
        messages,
        turns,
        totalTokens,
        avgLatencyMs: latencyCount ? Math.round(latencySum / latencyCount) : null,
        lastLatencyMs: latest?.latencyMs ?? null,
      },
      context: {
        promptTokens: latest?.promptTokens ?? null,
        window: latest?.contextWindow ?? null,
        source: latest?.contextWindowSource || null,
        estimated: latest?.contextEstimated || false,
        ratio: latest?.contextRatio ?? null,
      },
      perSession,
      recent: recent.slice(0, 12),
    };
  }

  setDefaultModel(providerId, modelId, reasoningEffort) {
    this._assertOpen();
    return this.providers.setDefault(providerId, modelId, reasoningEffort);
  }

  /** 更新人格档案，下一轮对话生效。 */
  updatePersona(patch = {}) {
    this._assertOpen();
    const persona = this.persona.update(patch);
    this.presets.updateMeta(this.presets.activeId(), {
      name: persona.name,
      tagline: persona.tagline,
    });
    return persona;
  }

  resetPersona() {
    this._assertOpen();
    const persona = this.persona.reset();
    this.presets.updateMeta(this.presets.activeId(), {
      name: persona.name,
      tagline: persona.tagline,
    });
    return persona;
  }

  /**
   * 睡一觉：只保留最近的 10 条记忆，把更早的记忆整理成一份 Markdown 记忆文件，
   * 然后恢复能量。模型不可用时用摘要列表生成文件，并返回 warning。
   */
  async sleep() {
    this._assertOpen();
    if (this._sleeping) throw new KernelError('已经在睡觉了', 409);
    this._sleeping = true;
    const started = this.options.clock();

    try {
      const now = this.options.clock();
      const ordered = this.memory.newestFirst();
      const keep = ordered.slice(0, 10);
      const older = ordered.slice(10);

      let note = '';
      let warning = null;
      let archive = null;

      if (older.length) {
        let body = null;
        const client = this.llm;
        if (client) {
          try {
            body = await summarizeMemoriesForArchive({
              llm: client,
              name: this.identity.name,
              memories: older,
            });
            note = '较早的记忆已整理成记忆文件。';
          } catch (err) {
            warning = `模型整理失败，已用摘要生成记忆文件：${err.message}`;
            this.options.logger?.error?.('[animus:sleep] 记忆文件整理失败:', err.message);
          }
        } else {
          warning = '尚未配置模型，记忆文件由摘要列表生成';
        }
        if (!body) body = fallbackArchiveBody(older);

        try {
          archive = writeSleepArchive({
            dir: this.memory.dir,
            at: now,
            memories: older,
            retainedCount: keep.length,
            body,
            note,
          });
        } catch (err) {
          warning = `记忆文件写入失败，较早记忆已保留：${err.message}`;
          this.options.logger?.error?.('[animus:sleep] 记忆文件写入失败:', err.message);
        }

        // 只有成功写入文件后才从活跃记忆中移除，避免丢失
        if (archive) {
          this.memory.removeMany(older.map((memory) => memory.id));
          this.memory.flush();
        }
      }

      const keptIds = this.memory.newestFirst().slice(0, 10).map((memory) => memory.id);
      this.memory.strengthen(keptIds);

      const state = this.state.rest({ note });
      const memories = this.memory.recent(10).map((memory) => ({
        summary: memory.summary,
        ts: memory.ts,
        retention: memory.retention,
      }));

      return {
        ok: true,
        sleptAt: state.lastSleepAt,
        durationMs: this.options.clock() - started,
        retained: memories.length,
        archived: archive ? older.length : 0,
        archiveFile: archive?.relative || null,
        archiveName: archive?.name || null,
        note,
        state,
        memoryCount: this.memory.size,
        memories,
        warning,
      };
    } finally {
      this._sleeping = false;
    }
  }

  /**
   * 还原：清空全部长期记忆、会话与内在状态，保留人格与模型配置。
   * 这是不可撤销操作，HTTP 层要求显式确认。
   */
  restore() {
    this._assertOpen();
    if (this._sleeping) throw new KernelError('正在睡觉，无法还原', 409);
    const memories = this.memory.size;
    const sessions = this.sessions.clear();
    const archives = clearArchives(this.memory.dir);
    this.memory.clear();
    const state = this.state.reset();
    return {
      ok: true,
      cleared: { memories, sessions, archives },
      state,
      memoryCount: 0,
    };
  }

  /** 更新厂商；若改了 Provider ID，同时迁移历史会话里的引用。 */
  updateProvider(id, patch = {}) {
    this._assertOpen();
    const oldId = id;
    const provider = this.providers.update(id, patch);
    if (provider.id !== oldId) this.sessions.renameProvider(oldId, provider.id);
    return provider;
  }

  /** 测试某个厂商/模型，可使用表单里的草稿配置。 */
  async testModel({ providerId, baseURL, apiKey, modelId, api } = {}) {
    this._assertOpen();
    let url;
    let key;
    let model;
    let protocol = api;

    if (providerId) {
      const stored = this.providers.get(providerId);
      if (!stored) throw new KernelError('厂商不存在', 404);
      url = baseURL || stored.baseURL;
      key = apiKey || stored.apiKey;
      model = modelId || stored.models[0]?.id;
      protocol = protocol || stored.api;
    } else if (baseURL) {
      // 新建厂商的草稿：不回退到当前默认厂商的密钥
      url = baseURL;
      key = apiKey || '';
      model = modelId || this.providers.resolve()?.model.id;
      protocol = protocol || 'openai-completions';
    } else {
      const active = this.providers.resolve();
      if (!active) throw new KernelError('尚未配置可用模型', 409);
      url = active.provider.baseURL;
      key = apiKey || active.provider.apiKey;
      model = modelId || active.model.id;
      protocol = protocol || active.provider.api;
    }

    if (!url) throw new KernelError('缺少 Base URL', 400);
    if (!model) throw new KernelError('缺少模型 ID', 400);

    const client = this._injectedClient || this.clientFactory({
      baseURL: url,
      apiKey: key,
      api: protocol,
      model,
      temperature: 0,
      maxTokens: 16,
      timeoutMs: this.options.llm.timeoutMs,
    });
    const started = this.options.clock();
    const result = await client.complete(
      [
        { role: 'system', content: '你是连接测试助手，只回复“在线”。' },
        { role: 'user', content: '请回复：在线' },
      ],
      { temperature: 0, maxTokens: 16 },
    );
    const text = (result.content || result.reasoning).trim();
    if (!text) throw new KernelError('模型返回了空内容', 502);
    return {
      ok: true,
      latencyMs: this.options.clock() - started,
      text: text.slice(0, 120),
      model: result.model || model,
      usage: result.usage,
    };
  }

  /** 拉取某个厂商的模型列表；apiKey 为空时使用已保存的密钥。 */
  async discoverModels({ providerId, baseURL, apiKey } = {}) {
    this._assertOpen();
    let url;
    let key = '';

    if (providerId) {
      const stored = this.providers.get(providerId);
      if (!stored) throw new KernelError('厂商不存在', 404);
      url = baseURL || stored.baseURL;
      key = apiKey || stored.apiKey;
    } else if (baseURL) {
      url = baseURL;
      key = apiKey || '';
    } else {
      const active = this.providers.resolve();
      if (!active) throw new KernelError('尚未配置可用模型', 409);
      url = active.provider.baseURL;
      key = apiKey || active.provider.apiKey;
    }
    return this.providers.discoverModels({ baseURL: url, apiKey: key });
  }

  /** 用一次真实调用自检默认模型链路。 */
  async verify() {
    this._assertOpen();
    const client = this.llm;
    if (!client) throw new KernelError('尚未配置可用模型', 409);
    const started = this.options.clock();
    const result = await client.complete(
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
    this.providers.flush();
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
