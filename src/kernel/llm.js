export class LLMError extends Error {
  constructor(message, { status = 0, body = '' } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.body = body;
  }
}

function combineSignals(signal, timeoutSignal) {
  if (!signal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeoutSignal]);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  timeoutSignal.addEventListener('abort', abort, { once: true });
  return controller.signal;
}

/**
 * OpenAI 兼容的模型客户端。
 * 单独成类，内核只依赖它的 stream/complete 两个方法，
 * 因此测试或其他提供方可以直接注入同形状的对象。
 */
export class LLMClient {
  constructor(options = {}) {
    this.baseURL = String(options.baseURL || '').replace(/\/+$/, '');
    this.apiKey = options.apiKey || '';
    this.model = options.model || '';
    this.temperature = options.temperature ?? 0.85;
    this.maxTokens = options.maxTokens ?? 1600;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    /** 厂商声明的推理强度对应的线上取值；null 表示不发送。 */
    this.reasoningEffort = options.reasoningEffort ?? null;
    this.fetchImpl = options.fetch || globalThis.fetch;
  }

  get endpoint() {
    if (/\/chat\/completions$/.test(this.baseURL)) return this.baseURL;
    return `${this.baseURL}/chat/completions`;
  }

  get hasKey() {
    return Boolean(this.apiKey);
  }

  get providerHost() {
    try {
      return new URL(this.baseURL).host;
    } catch {
      return 'invalid';
    }
  }

  _headers() {
    const headers = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    return headers;
  }

  async _errorFrom(res) {
    let text = '';
    try {
      text = await res.text();
    } catch {
      /* ignore */
    }
    let detail = text;
    try {
      const parsed = JSON.parse(text);
      detail = parsed?.error?.message || parsed?.message || text;
    } catch {
      /* keep raw */
    }
    return new LLMError(`模型服务返回 ${res.status}：${String(detail || '').slice(0, 500)}`, {
      status: res.status,
      body: detail,
    });
  }

  /**
   * 流式对话。思维链与正文分开回调，便于上层呈现“内心独白”。
   * @returns {Promise<{content:string, reasoning:string, finishReason:string|null, usage:object|null, model:string}>}
   */
  async stream(messages, options = {}) {
    if (!this.apiKey) {
      throw new LLMError('尚未配置 LLM_API_KEY，请复制 .env.example 为 .env 并填入密钥');
    }
    const timeout = AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs);
    const signal = combineSignals(options.signal, timeout);

    let res;
    try {
      res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: this._headers(),
        signal,
        body: JSON.stringify({
          model: this.model,
          messages,
          temperature: options.temperature ?? this.temperature,
          max_tokens: options.maxTokens ?? this.maxTokens,
          stream: true,
          ...(this.reasoningEffort ? { reasoning_effort: this.reasoningEffort } : {}),
        }),
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw new LLMError('请求已取消或超时');
      throw new LLMError(`无法连接模型服务：${err.message}`);
    }

    if (!res.ok) throw await this._errorFrom(res);
    if (!res.body) throw new LLMError('模型服务未返回流式响应体');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoning = '';
    let finishReason = null;
    let usage = null;
    let model = this.model;

    const handle = (data) => {
      if (!data || data === '[DONE]') return;
      let payload;
      try {
        payload = JSON.parse(data);
      } catch {
        return;
      }
      if (payload?.model) model = payload.model;
      if (payload?.usage) usage = payload.usage;
      const choice = payload?.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta || {};
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        reasoning += delta.reasoning_content;
        options.onReasoning?.(delta.reasoning_content);
      }
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content;
        options.onContent?.(delta.content);
      }
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).replace(/\r$/, '');
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') {
            buffer = '';
            break;
          }
          handle(data);
        }
      }
      if (buffer.trim().startsWith('data:')) handle(buffer.trim().slice(5).trim());
    } catch (err) {
      if (err?.name === 'AbortError') throw new LLMError('生成被中断');
      throw new LLMError(`读取模型响应失败：${err.message}`);
    } finally {
      reader.releaseLock?.();
    }

    return { content, reasoning, finishReason, usage, model };
  }

  /** 非流式补全，适合记忆整理等后台任务。 */
  async complete(messages, options = {}) {
    if (!this.apiKey) throw new LLMError('尚未配置 LLM_API_KEY');
    const timeout = AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs);
    const signal = combineSignals(options.signal, timeout);

    let res;
    try {
      res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: this._headers(),
        signal,
        body: JSON.stringify({
          model: this.model,
          messages,
          temperature: options.temperature ?? 0.3,
          max_tokens: options.maxTokens ?? 300,
          stream: false,
          ...(this.reasoningEffort ? { reasoning_effort: this.reasoningEffort } : {}),
        }),
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw new LLMError('请求已取消或超时');
      throw new LLMError(`无法连接模型服务：${err.message}`);
    }

    if (!res.ok) throw await this._errorFrom(res);
    const payload = await res.json();
    const message = payload?.choices?.[0]?.message || {};
    return {
      content: message.content || '',
      reasoning: message.reasoning_content || '',
      usage: payload?.usage || null,
      model: payload?.model || this.model,
    };
  }
}
