import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

const CJK = /[\u4e00-\u9fff]/;

/** 中英文粗分词：英文按词，中文按二元组。用于无嵌入模型的轻量回忆。 */
export function tokenize(text) {
  const source = String(text || '').toLowerCase();
  const tokens = new Set();
  for (const word of source.match(/[a-z0-9_]{2,}/g) || []) tokens.add(word);
  const cjkChars = source.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjkChars) {
    if (run.length === 1) tokens.add(run);
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2));
  }
  return [...tokens];
}

export function overlapScore(queryTokens, text) {
  if (!queryTokens.length) return 0;
  const docTokens = new Set(tokenize(text));
  let hit = 0;
  for (const t of queryTokens) if (docTokens.has(t)) hit += 1;
  // 对长查询做归一化，避免长句天然占优
  return hit / Math.sqrt(queryTokens.length * Math.max(docTokens.size, 1));
}

function recencyWeight(ts, now = Date.now()) {
  const days = Math.max(0, (now - ts) / 86_400_000);
  return 1 / (1 + days / 14);
}

export class MemoryStore {
  constructor(dir = config.dataDir) {
    this.dir = dir;
    this.file = path.join(dir, 'memories.json');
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
      console.error('[memory] 持久化失败:', err.message);
    }
  }

  add({ sessionId, user, assistant, summary, keywords = [], salience = 0.5 }) {
    const episode = {
      id: crypto.randomUUID(),
      ts: Date.now(),
      sessionId,
      user: String(user || '').slice(0, 4000),
      assistant: String(assistant || '').slice(0, 4000),
      summary: String(summary || user || '').slice(0, 500),
      keywords: Array.isArray(keywords) ? keywords.slice(0, 12) : [],
      salience: Math.min(1, Math.max(0, Number(salience) || 0.5)),
    };
    this.episodes.push(episode);
    if (this.episodes.length > config.memory.maxEpisodes) {
      this.episodes.sort((a, b) => b.ts - a.ts);
      this.episodes = this.episodes.slice(0, config.memory.maxEpisodes);
    }
    this._scheduleSave();
    return episode;
  }

  get size() {
    return this.episodes.length;
  }

  recent(limit = 5) {
    return [...this.episodes].sort((a, b) => b.ts - a.ts).slice(0, limit);
  }

  /** 关键词重合 + 时间衰减 + 显著度，返回最相关的若干段记忆。 */
  recall(query, limit = config.memory.recallLimit) {
    const queryTokens = tokenize(query);
    if (!queryTokens.length) return this.recent(limit);
    const now = Date.now();
    return this.episodes
      .map((ep) => {
        const text = [ep.summary, ep.user, ep.keywords?.join(' ')].join('\n');
        const base = overlapScore(queryTokens, text);
        const score = base * 0.7 + recencyWeight(ep.ts, now) * 0.2 + (ep.salience || 0) * 0.1;
        return { ep, score, base };
      })
      .filter((x) => x.base > 0.04)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => ({ ...x.ep, score: Number(x.score.toFixed(4)) }));
  }

  clear() {
    this.episodes = [];
    this.flush();
  }
}

export { CJK };
