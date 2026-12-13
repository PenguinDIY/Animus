import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

export const MOODS = ['平静', '好奇', '专注', '温柔', '沉思', '雀跃'];

const clamp = (n, min = 0, max = 1) => Math.min(max, Math.max(min, n));

export function moodFrom({ curiosity, energy, warmth }) {
  if (energy < 0.3) return '疲惫';
  if (curiosity > 0.78) return '好奇';
  if (warmth > 0.72) return '温柔';
  if (curiosity > 0.62 && energy > 0.55) return '专注';
  return '平静';
}

const DEFAULT_STATE = {
  version: 1,
  bornAt: Date.now(),
  turns: 0,
  curiosity: 0.62,
  energy: 0.7,
  warmth: 0.55,
  mood: '平静',
  lastThought: '',
  updatedAt: Date.now(),
};

/**
 * 内在状态：一个刻意保持简单的「驱力」模型。
 * 它不是科学意义上的意识，只是让对话拥有可观察的连续性与倾向。
 */
export class SelfState {
  constructor(dir = config.dataDir) {
    this.file = path.join(dir, 'state.json');
    this.value = { ...DEFAULT_STATE };
    this._load();
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') this.value = { ...DEFAULT_STATE, ...raw };
    } catch {
      /* first run */
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.value, null, 2), 'utf8');
    } catch (err) {
      console.error('[state] 持久化失败:', err.message);
    }
  }

  snapshot() {
    return { ...this.value };
  }

  /** 每轮对话后做一次启发式更新；不是心理学，只是让状态有惯性。 */
  observe(userText, assistantText) {
    const s = this.value;
    const text = String(userText || '');
    const asks = /[?？]|吗|为什么|怎么|如何|是否|what|why|how/i.test(text);
    const emotional = /(难过|开心|焦虑|孤独|害怕|喜欢|讨厌|愤怒|温柔|想念)/.test(text);
    const long = text.length > 120;

    s.turns += 1;
    s.curiosity = clamp(s.curiosity + (asks ? 0.05 : 0.012) + (long ? 0.02 : 0));
    s.energy = clamp(s.energy - 0.018 + (long ? 0.012 : 0));
    s.warmth = clamp(s.warmth + (emotional ? 0.05 : 0.008));
    s.mood = moodFrom(s);
    s.lastThought = String(assistantText || '').slice(0, 140);
    s.updatedAt = Date.now();
    this.save();
    return this.snapshot();
  }
}
