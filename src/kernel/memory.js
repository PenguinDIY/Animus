import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DAY_MS = 86_400_000;

/** 中英文粗分词：英文按词，中文按二元组。用于无嵌入模型时的轻量回忆。 */
export function tokenize(text) {
  const source = String(text || '').toLowerCase();
  const tokens = new Set();
  for (const word of source.match(/[a-z0-9_]{2,}/g) || []) tokens.add(word);
  const cjkRuns = source.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) tokens.add(run);
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2));
  }
  return [...tokens];
}

export function overlapScore(queryTokens, text) {
  if (!queryTokens.length) return 0;
  const docTokens = new Set(tokenize(text));
  let hit = 0;
  for (const token of queryTokens) if (docTokens.has(token)) hit += 1;
  return hit / Math.sqrt(queryTokens.length * Math.max(docTokens.size, 1));
}

/** 记忆的稳定性（天）：越重要、越常被唤起的记忆衰减越慢。 */
function defaultStrength(salience, kind) {
  const value = Number(salience) || 0.5;
  return kind === 'core' ? Math.max(30, 60 + value * 120) : Math.max(2, 4 + value * 10);
}

/**
 * 艾宾浩斯式留存率：R = exp(-Δ天数 / 稳定性)。
 * 刚形成时为 1，随着时间衰减；被回忆或睡眠整固后稳定性提高，曲线变平。
 */
export function retentionOf(episode, now = Date.now()) {
  const strength = Number(episode?.strength) > 0 ? episode.strength : defaultStrength(episode?.salience, episode?.kind);
  const last = Number(episode?.lastAccessAt) || Number(episode?.ts) || now;
  const days = Math.max(0, now - last) / DAY_MS;
  return Math.min(1, Math.max(0, Math.exp(-days / strength)));
}

/**
 * 长期记忆：JSON 存储 + 遗忘曲线。
 * 召回分数 = 关键词重合 × 0.6 + 留存率 × 0.3 + 显著度 × 0.1。
 */
export class MemoryStore {
  constructor(options = {}) {
    this.dir = options.dir || 'data';
    this.file = path.join(this.dir, 'memories.json');
    this.maxEpisodes = options.maxEpisodes ?? 500;
    this.recallLimit = options.recallLimit ?? 5;
    this.clock = options.clock || Date.now;
    this.episodes = [];
    this._saveTimer = null;
    this._load();
  }

  _load() {
    try {
      const text = fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '');
      const raw = JSON.parse(text);
      if (Array.isArray(raw?.episodes)) {
        this.episodes = raw.episodes.map((episode) => this._normalize(episode));
      }
    } catch {
      this.episodes = [];
    }
  }

  _normalize(episode) {
    if (!episode || typeof episode !== 'object') return episode;
    if (!Number.isFinite(episode.strength) || episode.strength <= 0) {
      episode.strength = defaultStrength(episode.salience, episode.kind);
    }
    if (!Number.isFinite(episode.lastAccessAt)) episode.lastAccessAt = episode.ts || this.clock();
    if (!Number.isFinite(episode.accessCount)) episode.accessCount = 0;
    return episode;
  }

  _scheduleSave() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.flush(), 250);
    this._saveTimer.unref?.();
  }

  flush() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, episodes: this.episodes }, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[animus:memory] 持久化失败:', err.message);
    }
  }

  decorate(episode, now = this.clock()) {
    return { ...episode, retention: Number(retentionOf(episode, now).toFixed(3)) };
  }

  add({
    sessionId = null,
    user = '',
    assistant = '',
    summary,
    keywords = [],
    salience = 0.5,
    ts,
    kind = 'episode',
    consolidatedAt = null,
    sourceIds = [],
  } = {}) {
    const at = ts || this.clock();
    const normalizedKind = kind === 'core' ? 'core' : 'episode';
    const normalizedSalience = Math.min(1, Math.max(0, Number(salience) || 0.5));
    const episode = {
      id: crypto.randomUUID(),
      ts: at,
      sessionId,
      user: String(user || '').slice(0, 4000),
      assistant: String(assistant || '').slice(0, 4000),
      summary: String(summary || user || '').slice(0, 500),
      keywords: Array.isArray(keywords) ? keywords.slice(0, 12).map(String) : [],
      salience: normalizedSalience,
      kind: normalizedKind,
      consolidatedAt: consolidatedAt || null,
      sourceIds: Array.isArray(sourceIds) ? sourceIds.slice(0, 100).map(String) : [],
      strength: defaultStrength(normalizedSalience, normalizedKind),
      lastAccessAt: at,
      accessCount: 0,
    };
    this.episodes.push(episode);
    if (this.episodes.length > this.maxEpisodes) {
      this.episodes.sort((a, b) => b.ts - a.ts);
      this.episodes = this.episodes.slice(0, this.maxEpisodes);
    }
    this._scheduleSave();
    return episode;
  }

  get size() {
    return this.episodes.length;
  }

  all() {
    return [...this.episodes].map((episode) => this.decorate(episode));
  }

  recent(limit = 5) {
    return [...this.episodes]
      .sort((a, b) => b.ts - a.ts)
      .slice(0, limit)
      .map((episode) => this.decorate(episode));
  }

  /** 按时间从新到旧返回，不做数量限制。 */
  newestFirst() {
    return [...this.episodes]
      .sort((a, b) => b.ts - a.ts)
      .map((episode) => this.decorate(episode));
  }

  recall(query, limit = this.recallLimit) {
    const queryTokens = tokenize(query);
    if (!queryTokens.length) return this.recent(limit);
    const now = this.clock();
    return this.episodes
      .map((episode) => {
        const text = [episode.summary, episode.user, episode.keywords?.join(' ')].join('\n');
        const base = overlapScore(queryTokens, text);
        const retention = retentionOf(episode, now);
        const score = base * 0.6 + retention * 0.3 + (episode.salience || 0) * 0.1;
        return { episode, score, base };
      })
      .filter((item) => item.base > 0.04)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((item) => ({ ...this.decorate(item.episode, now), score: Number(item.score.toFixed(4)) }));
  }

  /** 被回忆时强化：稳定性提高、留存曲线变平（间隔重复效应）。 */
  rehearse(ids, { factor = 1.8, maxStrength = 120 } = {}) {
    const idSet = new Set(ids);
    const now = this.clock();
    let changed = 0;
    for (const episode of this.episodes) {
      if (!idSet.has(episode.id)) continue;
      this._normalize(episode);
      episode.accessCount += 1;
      episode.lastAccessAt = now;
      episode.strength = Math.min(maxStrength, episode.strength * factor);
      changed += 1;
    }
    if (changed) this._scheduleSave();
    return changed;
  }

  /** 睡眠整固：不重置最近访问时间，只提高稳定性。 */
  strengthen(ids, { factor = 1.35, maxStrength = 365 } = {}) {
    const idSet = new Set(ids);
    let changed = 0;
    for (const episode of this.episodes) {
      if (!idSet.has(episode.id)) continue;
      this._normalize(episode);
      episode.strength = Math.min(maxStrength, episode.strength * factor);
      changed += 1;
    }
    if (changed) this._scheduleSave();
    return changed;
  }

  /** 尚未参与睡眠整固的普通记忆，按时间从旧到新。 */
  unconsolidated(limit = 40) {
    return this.episodes
      .filter((episode) => episode.kind !== 'core' && !episode.consolidatedAt && episode.summary)
      .sort((a, b) => a.ts - b.ts)
      .slice(0, limit)
      .map((episode) => this.decorate(episode));
  }

  /** 标记这些记忆已被睡眠整理过，不再重复处理。 */
  markConsolidated(ids, at = this.clock()) {
    const idSet = new Set(ids);
    let changed = 0;
    for (const episode of this.episodes) {
      if (idSet.has(episode.id) && !episode.consolidatedAt) {
        episode.consolidatedAt = at;
        changed += 1;
      }
    }
    if (changed) this._scheduleSave();
    return changed;
  }

  remove(id) {
    return this.removeMany([id]) > 0;
  }

  removeMany(ids) {
    const idSet = new Set(ids);
    const before = this.episodes.length;
    this.episodes = this.episodes.filter((episode) => !idSet.has(episode.id));
    const removed = before - this.episodes.length;
    if (removed) this._scheduleSave();
    return removed;
  }

  clear() {
    this.episodes = [];
    this.flush();
  }
}
