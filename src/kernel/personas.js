import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_PERSONA } from './persona.js';

function moveIfExists(source, target) {
  if (!fs.existsSync(source) || fs.existsSync(target)) return false;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    fs.renameSync(source, target);
  } catch {
    fs.cpSync(source, target, { recursive: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
  return true;
}

function slug(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

export class PersonaPresetError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'PersonaPresetError';
    this.status = status;
  }
}

/**
 * 多人格预设索引：data/personas/index.json。
 * 每个人格拥有独立目录，存放自己的 persona.json、记忆、状态、会话与记忆文件。
 */
export class PersonaPresetStore {
  constructor(options = {}) {
    this.dataDir = options.dataDir || 'data';
    this.root = path.join(this.dataDir, 'personas');
    this.indexFile = path.join(this.root, 'index.json');
    this.clock = options.clock || Date.now;
    this.index = { version: 1, activeId: null, presets: [] };
    this._load(options.seed);
  }

  _load(seed) {
    try {
      const text = fs.readFileSync(this.indexFile, 'utf8').replace(/^\uFEFF/, '');
      const raw = JSON.parse(text);
      if (Array.isArray(raw?.presets) && raw.presets.length) {
        this.index = {
          version: 1,
          activeId: raw.activeId,
          presets: raw.presets.filter((preset) => fs.existsSync(this.dirFor(preset.id))),
        };
      }
    } catch {
      /* first run or legacy layout */
    }
    if (!this.index.presets.length) {
      this._migrate(seed);
    }
    if (!this.get(this.index.activeId)) {
      this.index.activeId = this.index.presets[0]?.id || null;
      this._write();
    }
  }

  _migrate(seed) {
    fs.mkdirSync(this.root, { recursive: true });
    const id = 'default';
    const dir = this.dirFor(id);
    fs.mkdirSync(dir, { recursive: true });

    const legacyPersona = path.join(this.dataDir, 'persona.json');
    const targetPersona = path.join(dir, 'persona.json');
    if (fs.existsSync(legacyPersona) && !fs.existsSync(targetPersona)) {
      moveIfExists(legacyPersona, targetPersona);
    }
    if (!fs.existsSync(targetPersona)) {
      fs.writeFileSync(
        targetPersona,
        JSON.stringify(
          {
            ...DEFAULT_PERSONA,
            ...(seed?.name ? { name: seed.name } : {}),
            ...(seed?.tagline ? { tagline: seed.tagline } : {}),
          },
          null,
          2,
        ),
        { encoding: 'utf8', mode: 0o600 },
      );
    }

    for (const file of ['memories.json', 'state.json', 'sessions.json']) {
      moveIfExists(path.join(this.dataDir, file), path.join(dir, file));
    }
    moveIfExists(path.join(this.dataDir, 'memory'), path.join(dir, 'memory'));

    let persona = DEFAULT_PERSONA;
    try {
      persona = { ...DEFAULT_PERSONA, ...JSON.parse(fs.readFileSync(targetPersona, 'utf8')) };
    } catch {
      /* keep defaults */
    }

    const now = this.clock();
    this.index = {
      version: 1,
      activeId: id,
      presets: [
        {
          id,
          name: persona.name,
          tagline: persona.tagline,
          createdAt: now,
          updatedAt: now,
        },
      ],
    };
    this._write();
  }

  _write() {
    fs.mkdirSync(this.root, { recursive: true });
    const tmp = `${this.indexFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.index, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.indexFile);
  }

  dirFor(id) {
    return path.join(this.root, String(id));
  }

  activeId() {
    return this.index.activeId;
  }

  activeDir() {
    return this.dirFor(this.index.activeId);
  }

  list() {
    return this.index.presets.map((preset) => ({ ...preset }));
  }

  get(id) {
    return this.index.presets.find((preset) => preset.id === id);
  }

  allocateId(name) {
    const base = slug(name) || 'persona';
    const taken = new Set(this.index.presets.map((preset) => preset.id));
    if (!taken.has(base)) return base;
    let suffix = 2;
    while (taken.has(`${base}-${suffix}`)) suffix += 1;
    return `${base}-${suffix}`;
  }

  create({ id, name, tagline = '' }) {
    const presetId = id || this.allocateId(name);
    if (!/^[a-z0-9][a-z0-9-_]{0,39}$/.test(presetId)) {
      throw new PersonaPresetError('人格 ID 只能包含小写字母、数字、- 和 _');
    }
    if (this.get(presetId)) throw new PersonaPresetError('人格 ID 已存在');
    const dir = this.dirFor(presetId);
    fs.mkdirSync(dir, { recursive: true });
    const now = this.clock();
    const preset = { id: presetId, name: String(name).slice(0, 40), tagline: String(tagline).slice(0, 120), createdAt: now, updatedAt: now };
    this.index.presets.push(preset);
    this._write();
    return preset;
  }

  updateMeta(id, { name, tagline }) {
    const preset = this.get(id);
    if (!preset) return;
    if (name !== undefined) preset.name = String(name).slice(0, 40);
    if (tagline !== undefined) preset.tagline = String(tagline).slice(0, 120);
    preset.updatedAt = this.clock();
    this._write();
  }

  switch(id) {
    if (!this.get(id)) throw new PersonaPresetError('人格不存在', 404);
    this.index.activeId = id;
    this._write();
    return this.get(id);
  }

  remove(id) {
    if (this.index.presets.length <= 1) throw new PersonaPresetError('至少保留一个人格预设');
    const preset = this.get(id);
    if (!preset) throw new PersonaPresetError('人格不存在', 404);
    this.index.presets = this.index.presets.filter((item) => item.id !== id);
    if (this.index.activeId === id) this.index.activeId = this.index.presets[0].id;
    fs.rmSync(this.dirFor(id), { recursive: true, force: true });
    this._write();
    return this.get(this.index.activeId);
  }
}
