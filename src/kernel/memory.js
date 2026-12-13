import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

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

function recencyWeight(ts, now) {
  const days = Math.max(0, (now - ts) / 86_400_000);
  return 1 / (1 + days / 14);
}

/**
 * 长期记忆：一个可独立使用的 JSON 存储。
 * 召回分数 = 关键词重合 × 0.7 + 时间衰减 × 0.2 + 显著度 × 0.1。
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
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(raw?.episodes)) this.episodes = raw.episodes;
    } catch {
      this.episodes = [];
    }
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
    const episode = {
      id: crypto.randomUUID(),
      ts: ts || this.clock(),
      sessionId,
      user: String(user || '').slice(0, 4000),
      assistant: String(assistant || '').slice(0, 4000),
      summary: String(summary || user || '').slice(0, 500),
      keywords: Array.isArray(keywords) ? keywords.slice(0, 12).map(String) : [],
      salience: Math.min(1, Math.max(0, Number(salience) || 0.5)),
      kind: kind === 'core' ? 'core' : 'episode',
      consolidatedAt: consolidatedAt || null,
      sourceIds: Array.isArray(sourceIds) ? sourceIds.slice(0, 100).map(String) : [],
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
    return [...this.episodes];
  }

  recent(limit = 5) {
    return [...this.episodes].sort((a, b) => b.ts - a.ts).slice(0, limit);
  }

  recall(query, limit = this.recallLimit) {
    const queryTokens = tokenize(query);
    if (!queryTokens.length) return this.recent(limit);
    const now = this.clock();
    return this.episodes
      .map((episode) => {
        const text = [episode.summary, episode.user, episode.keywords?.join(' ')].join('\n');
        const base = overlapScore(queryTokens, text);
        const score = base * 0.7 + recencyWeight(episode.ts, now) * 0.2 + (episode.salience || 0) * 0.1;
        return { episode, score, base };
      })
      .filter((item) => item.base > 0.04)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((item) => ({ ...item.episode, score: Number(item.score.toFixed(4)) }));
  }

  /** 尚未参与睡眠整固的普通记忆，按时间从旧到新。 */
  unconsolidated(limit = 40) {
    return this.episodes
      .filter((episode) => episode.kind !== 'core' && !episode.consolidatedAt && episode.summary)
      .sort((a, b) => a.ts - b.ts)
      .slice(0, limit);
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
    const before = this.episodes.length;
    this.episodes = this.episodes.filter((episode) => episode.id !== id);
    const removed = this.episodes.length !== before;
    if (removed) this._scheduleSave();
    return removed;
  }

  clear() {
    this.episodes = [];
    this.flush();
  }
}
