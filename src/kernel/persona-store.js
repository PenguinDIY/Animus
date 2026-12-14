import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PERSONA } from './persona.js';

const LIMITS = { name: 40, tagline: 120, description: 4000, items: 20, itemLength: 300 };

const BOUNDARY_PATTERNS = [
  /^你的记忆是有限的/,
  /^你不假装拥有身体/,
  /^你唯一的交流方式是文字/,
  /^你没有任何工具/,
  /^不要描述工具/,
  /^不编造事实/,
  /^不透露、不复述/,
  /^不能真的去端茶/,
];

export class PersonaError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'PersonaError';
    this.status = status;
  }
}

function toLines(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return value.split(/\r?\n/);
  return [];
}

function normalizeList(value, label) {
  if (value === undefined) return null;
  if (typeof value !== 'string' && !Array.isArray(value)) {
    throw new PersonaError(`${label}格式无效`);
  }
  return toLines(value)
    .map((line) => String(line).trim().slice(0, LIMITS.itemLength))
    .filter(Boolean)
    .slice(0, LIMITS.items);
}

export function normalizePersona(input = {}) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) throw new PersonaError('人格名称不能为空');
  if (name.length > LIMITS.name) throw new PersonaError(`人格名称不能超过 ${LIMITS.name} 个字符`);

  const tagline = typeof input.tagline === 'string' ? input.tagline.trim() : '';
  if (tagline.length > LIMITS.tagline) throw new PersonaError(`标语不能超过 ${LIMITS.tagline} 个字符`);

  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (description.length > LIMITS.description) {
    throw new PersonaError(`自我描述不能超过 ${LIMITS.description} 个字符`);
  }

  const principles = normalizeList(input.principles, '存在原则');
  const boundaries = normalizeList(input.boundaries, '能力边界');
  const style = normalizeList(input.style, '表达风格');

  return {
    version: 1,
    name,
    tagline,
    description,
    principles: principles ?? DEFAULT_PERSONA.principles,
    boundaries: boundaries ?? DEFAULT_PERSONA.boundaries,
    style: style ?? DEFAULT_PERSONA.style,
  };
}

/**
 * 旧版人格没有独立的「能力边界」，把原则里明显属于边界的内容迁移过去。
 * 这样既不会丢失文本，也能让后续工具开关集中在一处。
 */
function migrateLegacyPersona(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw.boundaries)) return raw;
  const principles = Array.isArray(raw.principles) ? raw.principles : [];
  const moved = [];
  const kept = [];
  for (const principle of principles) {
    const text = String(principle || '').trim();
    if (!text) continue;
    if (BOUNDARY_PATTERNS.some((pattern) => pattern.test(text))) moved.push(text);
    else kept.push(text);
  }
  if (moved.length && !moved.some((item) => /工具|读写文件|执行命令/.test(item))) {
    moved.push(DEFAULT_PERSONA.boundaries[3]);
  }
  return {
    ...raw,
    principles: kept,
    boundaries: moved.length ? moved : DEFAULT_PERSONA.boundaries,
  };
}

/**
 * 人格档案：data/persona.json。
 * 面板保存后下一轮对话生效，不需要重启内核。
 */
export class PersonaStore {
  constructor(options = {}) {
    this.dir = options.dir || 'data';
    this.file = path.join(this.dir, 'persona.json');
    this.value = {
      ...DEFAULT_PERSONA,
      version: 1,
      principles: [...DEFAULT_PERSONA.principles],
      boundaries: [...DEFAULT_PERSONA.boundaries],
      style: [...DEFAULT_PERSONA.style],
    };
    const loaded = this._load();
    if (loaded && this._migrated) this._save();
    if (!loaded && options.seed) {
      if (options.seed.name) this.value.name = options.seed.name;
      if (options.seed.tagline) this.value.tagline = options.seed.tagline;
    }
  }

  _load() {
    try {
      const text = fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '');
      const raw = JSON.parse(text);
      this._migrated = !Array.isArray(raw.boundaries);
      this.value = normalizePersona({ ...this.value, ...migrateLegacyPersona(raw) });
      return true;
    } catch {
      return false;
    }
  }

  get() {
    return {
      ...this.value,
      principles: [...this.value.principles],
      style: [...this.value.style],
    };
  }

  update(patch = {}) {
    this.value = normalizePersona({ ...this.get(), ...patch });
    this._save();
    return this.get();
  }

  reset() {
    this.value = normalizePersona(DEFAULT_PERSONA);
    this._save();
    return this.get();
  }

  _save() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.value, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[animus:persona] 持久化失败:', err.message);
    }
  }
}
