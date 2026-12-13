import fs from 'node:fs';
import path from 'node:path';

export const MOODS = ['平静', '好奇', '专注', '温柔', '沉思', '雀跃', '疲惫'];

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
  bornAt: null,
  turns: 0,
  curiosity: 0.62,
  energy: 0.7,
  warmth: 0.55,
  mood: '平静',
  lastThought: '',
  sleeps: 0,
  lastSleepAt: null,
  lastSleepNote: '',
  updatedAt: null,
};

/**
 * 内在状态：一个刻意保持简单的「驱力」模型。
 * 它不是科学意义上的意识，只是让对话拥有可观察的连续性与倾向。
 */
export class SelfState {
  constructor(options = {}) {
    this.dir = options.dir || 'data';
    this.file = path.join(this.dir, 'state.json');
    this.clock = options.clock || Date.now;
    this.value = { ...DEFAULT_STATE, bornAt: this.clock(), updatedAt: this.clock() };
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
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.value, null, 2), 'utf8');
    } catch (err) {
      console.error('[animus:state] 持久化失败:', err.message);
    }
  }

  snapshot() {
    return { ...this.value };
  }

  /** 每轮对话后做一次启发式更新；不是心理学，只是让状态有惯性。 */
  observe(userText, assistantText) {
    const state = this.value;
    const text = String(userText || '');
    const asks = /[?？]|吗|为什么|怎么|如何|是否|what|why|how/i.test(text);
    const emotional = /(难过|开心|焦虑|孤独|害怕|喜欢|讨厌|愤怒|温柔|想念)/.test(text);
    const long = text.length > 120;

    state.turns += 1;
    state.curiosity = clamp(state.curiosity + (asks ? 0.05 : 0.012) + (long ? 0.02 : 0));
    state.energy = clamp(state.energy - 0.018 + (long ? 0.012 : 0));
    state.warmth = clamp(state.warmth + (emotional ? 0.05 : 0.008));
    state.mood = moodFrom(state);
    state.lastThought = String(assistantText || '').slice(0, 140);
    state.updatedAt = this.clock();
    this.save();
    return this.snapshot();
  }

  /**
   * 睡一觉：能量回满、情绪归零，并记录睡眠次数与笔记。
   * 记忆整理由内核的 sleep() 负责，这里只处理状态。
   */
  rest({ note = '' } = {}) {
    const state = this.value;
    state.energy = 1;
    state.mood = '平静';
    state.sleeps = (state.sleeps || 0) + 1;
    state.lastSleepAt = this.clock();
    if (note) state.lastSleepNote = String(note).slice(0, 200);
    state.updatedAt = state.lastSleepAt;
    this.save();
    return this.snapshot();
  }

  /** 还原：清空状态，像刚诞生一样。 */
  reset() {
    const now = this.clock();
    this.value = { ...DEFAULT_STATE, bornAt: now, updatedAt: now };
    this.save();
    return this.snapshot();
  }
}
