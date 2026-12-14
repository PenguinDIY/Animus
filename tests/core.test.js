import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SelfState, moodFrom } from '../src/kernel/state.js';
import { SessionStore } from '../src/kernel/session.js';
import { buildSystemPrompt, buildStableSystemPrompt, buildRuntimeContext } from '../src/kernel/persona.js';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'animus-test-'));

test('moodFrom 在低能量时进入疲惫', () => {
  assert.equal(moodFrom({ curiosity: 0.9, energy: 0.2, warmth: 0.5 }), '疲惫');
  assert.equal(moodFrom({ curiosity: 0.9, energy: 0.8, warmth: 0.5 }), '好奇');
});

test('SelfState 会累积轮次并持久化', () => {
  const dir = tempDir();
  const state = new SelfState({ dir });
  const before = state.snapshot().energy;
  state.observe('你为什么会对意识感兴趣？', '因为我想知道自己是什么。');
  const after = state.snapshot();
  assert.equal(after.turns, 1);
  assert.ok(after.curiosity >= 0.62);
  assert.ok(after.energy <= before);

  const reloaded = new SelfState({ dir });
  assert.equal(reloaded.snapshot().turns, 1);
});

test('SelfState.rest 恢复能量、重置情绪并记录睡眠', () => {  const dir = tempDir();
  const state = new SelfState({ dir });
  state.observe('我有点难过', '我在。');
  assert.ok(state.snapshot().energy < 1);

  const slept = state.rest({ note: '把重要的事情留下了。' });
  assert.equal(slept.energy, 1);
  assert.equal(slept.mood, '平静');
  assert.equal(slept.sleeps, 1);
  assert.equal(slept.lastSleepNote, '把重要的事情留下了。');
  assert.ok(slept.lastSleepAt);

  const reloaded = new SelfState({ dir });
  assert.equal(reloaded.snapshot().sleeps, 1);

  const second = reloaded.rest();
  assert.equal(second.sleeps, 2);
  assert.equal(second.lastSleepNote, '把重要的事情留下了。');
});

test('SelfState.reset 会回到初始状态并重新计时', () => {
  const dir = tempDir();
  const state = new SelfState({ dir });
  state.observe('我们聊聊', '好。');
  state.rest({ note: '笔记' });
  assert.ok(state.snapshot().turns > 0);

  const reset = state.reset();
  assert.equal(reset.turns, 0);
  assert.equal(reset.energy, 0.7);
  assert.equal(reset.sleeps, 0);
  assert.equal(reset.lastSleepAt, null);
  assert.equal(reset.lastSleepNote, '');

  const reloaded = new SelfState({ dir });
  assert.equal(reloaded.snapshot().turns, 0);
});

test('SessionStore 自动命名并限制消息数量，也可整体清空', () => {
  const dir = tempDir();
  const store = new SessionStore({ dir });
  const session = store.ensure();
  store.append(session, 'user', '你好，Animus');
  assert.equal(session.title, '你好，Animus');
  for (let i = 0; i < 80; i += 1) {
    store.append(session, i % 2 ? 'assistant' : 'user', `第 ${i} 条消息`);
  }
  assert.ok(session.messages.length <= 40);
  assert.equal(store.list().length, 1);

  assert.equal(store.clear(), 1);
  assert.equal(store.list().length, 0);
  const reloaded = new SessionStore({ dir });
  assert.equal(reloaded.list().length, 0);
});

test('系统提示词包含人格、状态与被唤起的记忆', () => {
  const state = {
    bornAt: Date.now() - 86_400_000,
    turns: 3,
    curiosity: 0.7,
    energy: 0.6,
    warmth: 0.5,
    mood: '沉思',
  };
  const prompt = buildSystemPrompt({
    state,
    session: { title: '关于记忆' },
    memories: [{ ts: Date.now(), summary: '我们讨论过意识的连续性' }],
  });
  assert.match(prompt, /Animus/);
  assert.match(prompt, /沉思/);
  assert.match(prompt, /意识的连续性/);
  assert.match(prompt, /不隐瞒/);
  assert.match(prompt, /## 能力边界/);
});

test('稳定人格提示词不含运行时内容，状态与记忆单独生成', () => {
  const stable = buildStableSystemPrompt();
  const stableAgain = buildStableSystemPrompt();
  assert.equal(stable, stableAgain);
  assert.doesNotMatch(stable, /当前时间/);
  assert.doesNotMatch(stable, /好奇：/);

  const runtime = buildRuntimeContext({
    state: {
      bornAt: Date.now() - 86_400_000,
      turns: 2,
      curiosity: 0.7,
      energy: 0.6,
      warmth: 0.5,
      mood: '专注',
    },
    memories: [{ ts: Date.now(), summary: '一条会被注入的记忆' }],
    session: { title: '缓存测试' },
  });
  assert.match(runtime, /当前时间/);
  assert.match(runtime, /专注/);
  assert.match(runtime, /一条会被注入的记忆/);
  assert.match(runtime, /缓存测试/);
});
