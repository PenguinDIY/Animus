import fs from 'node:fs';
import path from 'node:path';

export const PROVIDER_PROTOCOLS = ['openai-completions'];
const ID_PATTERN = /^[a-z0-9][a-z0-9-_]{0,39}$/;

export class ProviderError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
  }
}

/** 只返回可展示的密钥预览，绝不返回完整密钥。 */
export function maskKey(key) {
  const value = String(key || '');
  if (!value) return '';
  if (value.length < 20) return '•'.repeat(Math.min(value.length, 8));
  const head = value.slice(0, 5);
  const tail = value.slice(-4);
  return `${head}…${tail}`;
}

function normalizeModel(input) {
  const id = String(input?.id || '').trim();
  if (!id) throw new ProviderError('模型 ID 不能为空');
  const contextWindow = Number(input?.contextWindow);
  const maxTokens = Number(input?.maxTokens);
  return {
    id: id.slice(0, 200),
    name: String(input?.name || id).trim().slice(0, 120) || id,
    contextWindow: Number.isFinite(contextWindow) && contextWindow > 0 ? Math.floor(contextWindow) : null,
    maxTokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.floor(maxTokens) : null,
  };
}

function normalizeModels(models) {
  if (!Array.isArray(models) || !models.length) throw new ProviderError('至少需要一个模型');
  if (models.length > 100) throw new ProviderError('模型数量过多（上限 100）');
  const seen = new Set();
  return models.map((model) => {
    const normalized = normalizeModel(model);
    if (seen.has(normalized.id)) throw new ProviderError(`模型 ID 重复：${normalized.id}`);
    seen.add(normalized.id);
    return normalized;
  });
}

function normalizeBaseURL(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ProviderError('Base URL 不是合法地址');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new ProviderError('Base URL 只支持 http/https');
  return raw;
}

function providerIdFrom(name, existing) {
  const base =
    String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'provider';
  let id = /^[a-z]/.test(base) ? base : `p-${base}`;
  id = id.slice(0, 40);
  let suffix = 1;
  while (existing.has(id)) {
    suffix += 1;
    id = `${base.slice(0, 36)}-${suffix}`;
  }
  return id;
}

/**
 * 厂商注册表：本地 JSON（默认 data/providers.json），保存厂商、模型与默认选择。
 * 密钥只写入这个本地文件，上层 API 只暴露 hasKey / 掩码预览。
 */
export class ProviderStore {
  constructor(options = {}) {
    this.dir = options.dir || 'data';
    this.file = path.join(this.dir, 'providers.json');
    this.clock = options.clock || Date.now;
    this.data = { version: 1, providers: [], default: null };
    this._load();
    if (!this.data.providers.length && options.seed) this._seed(options.seed);
  }

  _load() {
    try {
      const text = fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '');
      const raw = JSON.parse(text);
      if (Array.isArray(raw?.providers)) {
        this.data = {
          version: 1,
          providers: raw.providers,
          default: raw.default || null,
        };
      }
    } catch {
      /* first run */
    }
  }

  _seed(llm) {
    const model = String(llm?.model || '').trim();
    if (!model) return;
    const now = this.clock();
    this.data.providers = [
      {
        id: 'default',
        name: '默认厂商',
        baseURL: normalizeBaseURL(llm.baseURL || 'http://127.0.0.1/v1'),
        apiKey: String(llm.apiKey || ''),
        api: 'openai-completions',
        models: [
          {
            id: model,
            name: model,
            contextWindow: llm.contextWindow || null,
            maxTokens: null,
          },
        ],
        createdAt: now,
        updatedAt: now,
      },
    ];
    this.data.default = { providerId: 'default', modelId: model };
    this.flush();
  }

  flush() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[animus:providers] 持久化失败:', err.message);
    }
  }

  list() {
    return this.data.providers;
  }

  get(id) {
    return this.data.providers.find((provider) => provider.id === id);
  }

  get rawDefault() {
    return this.data.default;
  }

  create(input = {}) {
    const name = String(input.name || '').trim();
    if (!name) throw new ProviderError('厂商名称不能为空');
    const existing = new Set(this.data.providers.map((provider) => provider.id));
    let id = String(input.id || '').trim().toLowerCase();
    if (id) {
      if (!ID_PATTERN.test(id)) throw new ProviderError('Provider ID 只能包含小写字母、数字、- 和 _，且以字母或数字开头');
      if (existing.has(id)) throw new ProviderError(`Provider ID 已存在：${id}`);
    } else {
      id = providerIdFrom(name, existing);
    }

    const api = String(input.api || 'openai-completions');
    if (!PROVIDER_PROTOCOLS.includes(api)) throw new ProviderError(`暂不支持的协议：${api}`);

    const now = this.clock();
    const provider = {
      id,
      name: name.slice(0, 80),
      baseURL: normalizeBaseURL(input.baseURL),
      apiKey: typeof input.apiKey === 'string' ? input.apiKey.trim() : '',
      api,
      models: normalizeModels(input.models),
      createdAt: now,
      updatedAt: now,
    };
    this.data.providers.push(provider);
    if (!this.data.default || !this.resolve()) {
      this.data.default = { providerId: id, modelId: provider.models[0].id };
    }
    this.flush();
    return provider;
  }

  update(id, patch = {}) {
    const provider = this.get(id);
    if (!provider) throw new ProviderError('厂商不存在', 404);

    if (patch.name !== undefined) {
      const name = String(patch.name).trim();
      if (!name) throw new ProviderError('厂商名称不能为空');
      provider.name = name.slice(0, 80);
    }
    if (patch.baseURL !== undefined) provider.baseURL = normalizeBaseURL(patch.baseURL);
    if (patch.api !== undefined && patch.api !== provider.api) {
      throw new ProviderError('Provider 协议不可更改，请新建厂商');
    }
    if (patch.models !== undefined) provider.models = normalizeModels(patch.models);

    if (patch.clearApiKey) {
      provider.apiKey = '';
    } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      provider.apiKey = patch.apiKey.trim();
    }

    provider.updatedAt = this.clock();

    const current = this.data.default;
    if (!current || current.providerId === id) {
      if (!provider.models.some((model) => model.id === current?.modelId)) {
        this.data.default = { providerId: id, modelId: provider.models[0].id };
      }
    }
    this.flush();
    return provider;
  }

  remove(id) {
    const index = this.data.providers.findIndex((provider) => provider.id === id);
    if (index === -1) throw new ProviderError('厂商不存在', 404);
    this.data.providers.splice(index, 1);
    if (this.data.default?.providerId === id) {
      const next = this.data.providers[0];
      this.data.default = next ? { providerId: next.id, modelId: next.models[0]?.id || null } : null;
    }
    this.flush();
  }

  setDefault(providerId, modelId) {
    const provider = this.get(providerId);
    if (!provider) throw new ProviderError('厂商不存在', 404);
    if (!provider.models.some((model) => model.id === modelId)) {
      throw new ProviderError('该厂商下没有这个模型', 404);
    }
    this.data.default = { providerId, modelId };
    this.flush();
    return this.data.default;
  }

  /**
   * 解析本轮使用的厂商与模型。未指定时使用默认；默认失效时回退到第一个可用模型。
   */
  resolve({ providerId, modelId } = {}) {
    let provider = providerId ? this.get(providerId) : null;
    if (providerId && !provider) throw new ProviderError('厂商不存在', 404);

    if (!provider && this.data.default) provider = this.get(this.data.default.providerId);
    if (!provider) provider = this.data.providers[0];
    if (!provider || !provider.models.length) return null;

    let model = null;
    if (modelId) {
      model = provider.models.find((item) => item.id === modelId);
      if (!model) throw new ProviderError('该厂商下没有这个模型', 404);
    } else if (this.data.default && provider.id === this.data.default.providerId) {
      model = provider.models.find((item) => item.id === this.data.default.modelId);
    }
    if (!model) model = provider.models[0];
    return { provider, model };
  }

  /** 用 OpenAI 兼容的 GET /models 拉取可用模型列表。 */
  async discoverModels({ baseURL, apiKey } = {}) {
    const url = `${normalizeBaseURL(baseURL)}/models`;
    let res;
    try {
      res = await fetch(url, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new ProviderError(`无法连接模型列表接口：${err.message}`, 502);
    }
    if (!res.ok) throw new ProviderError(`模型列表接口返回 ${res.status}`, 502);

    let payload;
    try {
      payload = await res.json();
    } catch {
      throw new ProviderError('模型列表不是合法 JSON', 502);
    }
    const entries = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : [];
    if (!entries.length) throw new ProviderError('接口没有返回可用模型', 502);

    return entries
      .map((item) => {
        const id = typeof item === 'string' ? item : item?.id || item?.name || item?.model;
        if (!id) return null;
        return {
          id: String(id).slice(0, 200),
          name: String(item?.name || id).slice(0, 120),
        };
      })
      .filter(Boolean)
      .slice(0, 200);
  }
}

export function publicProvider(provider) {
  return {
    id: provider.id,
    name: provider.name,
    baseURL: provider.baseURL,
    api: provider.api,
    models: provider.models,
    hasKey: Boolean(provider.apiKey),
    keyPreview: maskKey(provider.apiKey),
    createdAt: provider.createdAt,
    updatedAt: provider.updatedAt,
  };
}
