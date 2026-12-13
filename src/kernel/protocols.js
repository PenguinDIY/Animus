import { LLMClient, LLMError } from './llm.js';

/**
 * 常见模型协议适配器。
 * 所有适配器都实现相同的 stream / complete 形状，
 * 内核只依赖这个形状，因此可以按厂商的 api 字段自由替换。
 */

function joinURL(base, suffix) {
  return `${String(base || '').replace(/\/+$/, '')}${suffix}`;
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

async function errorFromResponse(res, protocol) {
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
  return new LLMError(`${protocol} 返回 ${res.status}：${String(detail || '').slice(0, 500)}`, {
    status: res.status,
    body: detail,
  });
}

async function* sseEvents(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = (raw) => {
    let event = '';
    const dataLines = [];
    for (const line of raw.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    const text = dataLines.join('\n');
    let json = null;
    if (text && text !== '[DONE]') {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { event, data: text, json };
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (raw.trim()) yield parse(raw);
      }
    }
    if (buffer.trim()) yield parse(buffer);
  } finally {
    reader.releaseLock?.();
  }
}

const usageOpenAI = (usage) => {
  if (!usage) return null;
  return {
    prompt_tokens: usage.input_tokens ?? usage.prompt_tokens ?? null,
    completion_tokens: usage.output_tokens ?? usage.completion_tokens ?? null,
    total_tokens: usage.total_tokens ?? null,
    raw: usage,
  };
};

class BaseProtocolClient {
  constructor(config = {}) {
    this.baseURL = String(config.baseURL || '').replace(/\/+$/, '');
    this.apiKey = config.apiKey || '';
    this.model = config.model || '';
    this.temperature = config.temperature ?? 0.85;
    this.maxTokens = config.maxTokens ?? 1600;
    this.timeoutMs = config.timeoutMs ?? 120_000;
    this.reasoningEffort = config.reasoningEffort ?? null;
    this.fetchImpl = config.fetch || globalThis.fetch;
    this.protocol = 'unknown';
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

  async _post(url, payload, signal) {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const composite = combineSignals(signal, timeout);
    let res;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: this._headers(),
        signal: composite,
        body: JSON.stringify(payload),
      });
    } catch (err) {
      if (err?.name === 'AbortError') throw new LLMError('请求已取消或超时');
      throw new LLMError(`无法连接模型服务：${err.message}`);
    }
    if (!res.ok) throw await errorFromResponse(res, this.protocol);
    return res;
  }

  _split(messages) {
    const system = messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n\n');
    const rest = messages.filter((message) => message.role !== 'system');
    return { system, rest };
  }
}

/* ---------------- OpenAI Responses ---------------- */

class OpenAIResponsesClient extends BaseProtocolClient {
  constructor(config) {
    super(config);
    this.protocol = 'OpenAI Responses';
  }

  _body(messages, stream) {
    const { system, rest } = this._split(messages);
    const body = {
      model: this.model,
      input: rest.map((message) => ({ role: message.role, content: message.content })),
      max_output_tokens: this.maxTokens,
      temperature: this.temperature,
      stream,
    };
    if (system) body.instructions = system;
    if (this.reasoningEffort) body.reasoning = { effort: this.reasoningEffort };
    return body;
  }

  async stream(messages, options = {}) {
    if (!this.apiKey) throw new LLMError('尚未配置 LLM_API_KEY');
    const res = await this._post(joinURL(this.baseURL, '/responses'), this._body(messages, true), options.signal);
    let content = '';
    let reasoning = '';
    let usage = null;
    let model = this.model;
    let finishReason = null;

    for await (const event of sseEvents(res.body)) {
      const type = event.event || event.json?.type;
      const data = event.json;
      if (type === 'response.output_text.delta' && data?.delta) {
        content += data.delta;
        options.onContent?.(data.delta);
      } else if (
        (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') &&
        data?.delta
      ) {
        reasoning += data.delta;
        options.onReasoning?.(data.delta);
      } else if (type === 'response.completed') {
        usage = usageOpenAI(data?.response?.usage);
        model = data?.response?.model || model;
        finishReason = data?.response?.status === 'completed' ? 'stop' : data?.response?.status || 'stop';
      } else if (type === 'response.failed' || type === 'error') {
        throw new LLMError(data?.response?.error?.message || data?.message || 'Responses 流返回错误');
      }
    }
    return { content, reasoning, finishReason: finishReason || 'stop', usage, model };
  }

  async complete(messages, options = {}) {
    if (!this.apiKey) throw new LLMError('尚未配置 LLM_API_KEY');
    const res = await this._post(joinURL(this.baseURL, '/responses'), this._body(messages, false), options.signal);
    const payload = await res.json();
    let content = '';
    let reasoning = '';
    for (const item of payload?.output || []) {
      if (item.type === 'message') {
        for (const part of item.content || []) {
          if (part.type === 'output_text') content += part.text || '';
        }
      } else if (item.type === 'reasoning') {
        for (const summary of item.summary || []) reasoning += summary.text || '';
      }
    }
    return {
      content,
      reasoning,
      usage: usageOpenAI(payload?.usage),
      model: payload?.model || this.model,
    };
  }
}

/* ---------------- Anthropic Messages ---------------- */

class AnthropicClient extends BaseProtocolClient {
  constructor(config) {
    super(config);
    this.protocol = 'Anthropic Messages';
  }

  _headers() {
    return {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      ...(this.apiKey ? { 'x-api-key': this.apiKey } : {}),
    };
  }

  _body(messages, stream) {
    const { system, rest } = this._split(messages);
    const body = {
      model: this.model,
      messages: rest.map((message) => ({ role: message.role, content: message.content })),
      max_tokens: this.maxTokens,
      temperature: this.temperature,
      stream,
    };
    if (system) body.system = system;
    return body;
  }

  async stream(messages, options = {}) {
    if (!this.apiKey) throw new LLMError('尚未配置 LLM_API_KEY');
    const res = await this._post(joinURL(this.baseURL, '/messages'), this._body(messages, true), options.signal);
    let content = '';
    let reasoning = '';
    let model = this.model;
    let stopReason = 'stop';
    const usage = { prompt_tokens: null, completion_tokens: null, total_tokens: null };

    for await (const event of sseEvents(res.body)) {
      const data = event.json;
      if (!data) continue;
      const type = event.event || data.type;
      if (type === 'message_start') {
        model = data.message?.model || model;
        usage.prompt_tokens = data.message?.usage?.input_tokens ?? usage.prompt_tokens;
      } else if (type === 'content_block_delta') {
        const delta = data.delta || {};
        if (delta.type === 'text_delta' && delta.text) {
          content += delta.text;
          options.onContent?.(delta.text);
        } else if (delta.type === 'thinking_delta' && delta.thinking) {
          reasoning += delta.thinking;
          options.onReasoning?.(delta.thinking);
        }
      } else if (type === 'message_delta') {
        stopReason = data.delta?.stop_reason || stopReason;
        usage.completion_tokens = data.usage?.output_tokens ?? usage.completion_tokens;
      } else if (type === 'error') {
        throw new LLMError(data.error?.message || 'Anthropic 流返回错误');
      }
    }
    if (usage.prompt_tokens != null || usage.completion_tokens != null) {
      usage.total_tokens = (usage.prompt_tokens || 0) + (usage.completion_tokens || 0);
    }
    return { content, reasoning, finishReason: stopReason, usage: usage.total_tokens ? usage : null, model };
  }

  async complete(messages, options = {}) {
    if (!this.apiKey) throw new LLMError('尚未配置 LLM_API_KEY');
    const res = await this._post(joinURL(this.baseURL, '/messages'), this._body(messages, false), options.signal);
    const payload = await res.json();
    let content = '';
    let reasoning = '';
    for (const block of payload?.content || []) {
      if (block.type === 'text') content += block.text || '';
      else if (block.type === 'thinking') reasoning += block.thinking || '';
    }
    return {
      content,
      reasoning,
      usage: usageOpenAI(payload?.usage),
      model: payload?.model || this.model,
    };
  }
}

/* ---------------- Google Gemini ---------------- */

class GeminiClient extends BaseProtocolClient {
  constructor(config) {
    super(config);
    this.protocol = 'Google Gemini';
  }

  _headers() {
    return {
      'Content-Type': 'application/json',
      ...(this.apiKey ? { 'x-goog-api-key': this.apiKey } : {}),
    };
  }

  get modelPath() {
    return String(this.model).replace(/^models\//, '');
  }

  _body(messages) {
    const { system, rest } = this._split(messages);
    const body = {
      contents: rest.map((message) => ({
        role: message.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: message.content }],
      })),
      generationConfig: {
        temperature: this.temperature,
        maxOutputTokens: this.maxTokens,
      },
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    return body;
  }

  async stream(messages, options = {}) {
    if (!this.apiKey) throw new LLMError('尚未配置 LLM_API_KEY');
    const url = joinURL(
      this.baseURL,
      `/models/${encodeURIComponent(this.modelPath)}:streamGenerateContent?alt=sse`,
    );
    const res = await this._post(url, this._body(messages), options.signal);
    let content = '';
    let reasoning = '';
    let usage = null;
    let finishReason = 'stop';
    let model = this.model;

    for await (const event of sseEvents(res.body)) {
      const data = event.json;
      if (!data) continue;
      if (data.error) throw new LLMError(data.error.message || 'Gemini 返回错误');
      const candidate = data.candidates?.[0];
      if (!candidate) continue;
      if (candidate.finishReason) finishReason = String(candidate.finishReason).toLowerCase();
      for (const part of candidate.content?.parts || []) {
        if (!part.text) continue;
        if (part.thought) {
          reasoning += part.text;
          options.onReasoning?.(part.text);
        } else {
          content += part.text;
          options.onContent?.(part.text);
        }
      }
      if (data.usageMetadata) {
        usage = {
          prompt_tokens: data.usageMetadata.promptTokenCount ?? null,
          completion_tokens: data.usageMetadata.candidatesTokenCount ?? null,
          total_tokens: data.usageMetadata.totalTokenCount ?? null,
          raw: data.usageMetadata,
        };
      }
      if (data.modelVersion) model = data.modelVersion;
    }
    return { content, reasoning, finishReason, usage, model };
  }

  async complete(messages, options = {}) {
    if (!this.apiKey) throw new LLMError('尚未配置 LLM_API_KEY');
    const url = joinURL(this.baseURL, `/models/${encodeURIComponent(this.modelPath)}:generateContent`);
    const res = await this._post(url, this._body(messages), options.signal);
    const payload = await res.json();
    let content = '';
    let reasoning = '';
    for (const part of payload?.candidates?.[0]?.content?.parts || []) {
      if (!part.text) continue;
      if (part.thought) reasoning += part.text;
      else content += part.text;
    }
    return {
      content,
      reasoning,
      usage: payload?.usageMetadata
        ? {
            prompt_tokens: payload.usageMetadata.promptTokenCount ?? null,
            completion_tokens: payload.usageMetadata.candidatesTokenCount ?? null,
            total_tokens: payload.usageMetadata.totalTokenCount ?? null,
            raw: payload.usageMetadata,
          }
        : null,
      model: payload?.modelVersion || this.model,
    };
  }
}

/** 按厂商声明的协议创建客户端。未知协议按 OpenAI Chat Completions 处理。 */
export function createProtocolClient(config = {}) {
  switch (config.api) {
    case 'openai-responses':
      return new OpenAIResponsesClient(config);
    case 'anthropic-messages':
      return new AnthropicClient(config);
    case 'google-generative-ai':
      return new GeminiClient(config);
    case 'openai-completions':
    default:
      return new LLMClient(config);
  }
}

export { OpenAIResponsesClient, AnthropicClient, GeminiClient };
