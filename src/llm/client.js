import { config } from '../config.js';

export class LLMError extends Error {
  constructor(message, { status = 0, body = '' } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.body = body;
  }
}

function endpoint() {
  const base = config.llm.baseURL;
  // 允许用户直接填到 /chat/completions
  if (/\/chat\/completions$/.test(base)) return base;
  return `${base}/chat/completions`;
}

function headers() {
  const h = { 'Content-Type': 'application/json' };
  if (config.llm.apiKey) h.Authorization = `Bearer ${config.llm.apiKey}`;
  return h;
}

async function readErrorMessage(res) {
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
  return String(detail || '').slice(0, 500);
}

/**
 * 调用 OpenAI 兼容的 /chat/completions（流式）。
 * 通过回调把「思考」与「正文」分开抛给上层，便于 UI 呈现内心独白。
 *
 * @param {object} opts
 * @param {Array<{role:string,content:string}>} opts.messages
 * @param {(text:string)=>void} [opts.onReasoning]
 * @param {(text:string)=>void} [opts.onContent]
 * @param {AbortSignal} [opts.signal]
 */
export async function chatStream({
  messages,
  onReasoning,
  onContent,
  signal,
  temperature = config.llm.temperature,
  maxTokens = config.llm.maxTokens,
}) {
  if (!config.llm.apiKey) {
    throw new LLMError('尚未配置 LLM_API_KEY，请复制 .env.example 为 .env 并填入密钥');
  }

  const timeout = AbortSignal.timeout(config.llm.timeoutMs);
  const composite = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res;
  try {
    res = await fetch(endpoint(), {
      method: 'POST',
      headers: headers(),
      signal: composite,
      body: JSON.stringify({
        model: config.llm.model,
        messages,
        temperature,
        max_tokens: maxTokens,
        stream: true,
      }),
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw new LLMError('请求已取消或超时');
    throw new LLMError(`无法连接模型服务：${err.message}`);
  }

  if (!res.ok) {
    const detail = await readErrorMessage(res);
    throw new LLMError(`模型服务返回 ${res.status}：${detail}`, { status: res.status, body: detail });
  }
  if (!res.body) throw new LLMError('模型服务未返回流式响应体');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let finishReason = null;
  let usage = null;
  let model = config.llm.model;

  const handleData = (data) => {
    if (!data || data === '[DONE]') return true;
    let payload;
    try {
      payload = JSON.parse(data);
    } catch {
      return false;
    }
    if (payload?.model) model = payload.model;
    if (payload?.usage) usage = payload.usage;
    const choice = payload?.choices?.[0];
    if (!choice) return false;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta || {};
    // DeepSeek / CommandCode 等把思维链放在 reasoning_content
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      reasoning += delta.reasoning_content;
      onReasoning?.(delta.reasoning_content);
    }
    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content;
      onContent?.(delta.content);
    }
    return false;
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
        handleData(data);
      }
    }
    if (buffer.trim().startsWith('data:')) {
      handleData(buffer.trim().slice(5).trim());
    }
  } catch (err) {
    if (err?.name === 'AbortError') throw new LLMError('生成被中断');
    throw new LLMError(`读取模型响应失败：${err.message}`);
  } finally {
    reader.releaseLock?.();
  }

  return { content, reasoning, finishReason, usage, model };
}

/**
 * 非流式补全，用于记忆反思等后台小任务。
 */
export async function chatComplete({ messages, temperature = 0.3, maxTokens = 300, signal }) {
  if (!config.llm.apiKey) throw new LLMError('尚未配置 LLM_API_KEY');
  const timeout = AbortSignal.timeout(config.llm.timeoutMs);
  const composite = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res;
  try {
    res = await fetch(endpoint(), {
      method: 'POST',
      headers: headers(),
      signal: composite,
      body: JSON.stringify({
        model: config.llm.model,
        messages,
        temperature,
        max_tokens: maxTokens,
        stream: false,
      }),
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw new LLMError('请求已取消或超时');
    throw new LLMError(`无法连接模型服务：${err.message}`);
  }
  if (!res.ok) {
    const detail = await readErrorMessage(res);
    throw new LLMError(`模型服务返回 ${res.status}：${detail}`, { status: res.status, body: detail });
  }
  const payload = await res.json();
  const message = payload?.choices?.[0]?.message || {};
  return {
    content: message.content || '',
    reasoning: message.reasoning_content || '',
    usage: payload?.usage || null,
    model: payload?.model || config.llm.model,
  };
}
