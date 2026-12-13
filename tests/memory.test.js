import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tokenize, MemoryStore } from '../src/kernel/memory.js';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'animus-test-'));

test('tokenize 同时保留英文词与中文二元组', () => {
  const tokens = tokenize('Animus 正在理解意识');
  assert.ok(tokens.includes('animus'));
  assert.ok(tokens.includes('意识'));
  assert.ok(tokens.includes('理解'));
});

test('MemoryStore 能持久化并在重启后召回相关记忆', () => {
  const dir = tempDir();
  const store = new MemoryStore({ dir });
  store.add({
    sessionId: 's1',
    user: '我最近在研究意识是怎么出现的',
    assistant: '也许意识来自对自身状态的建模',
    summary: '讨论意识的起源与自我建模',
    keywords: ['意识', '自我'],
    salience: 0.9,
  });
  store.add({
    sessionId: 's1',
    user: '今天天气不错',
    assistant: '适合出门走走',
    summary: '聊到天气',
    keywords: ['天气'],
    salience: 0.1,
  });
  store.flush();

  const reloaded = new MemoryStore({ dir });
  assert.equal(reloaded.size, 2);
  const recalled = reloaded.recall('意识到底是什么');
  assert.ok(recalled.length >= 1);
  assert.match(recalled[0].summary, /意识/);
});

test('MemoryStore 会按 maxEpisodes 淘汰旧记忆', () => {
  const dir = tempDir();
  const store = new MemoryStore({ dir, maxEpisodes: 2 });
  for (let i = 0; i < 4; i += 1) {
    store.add({ sessionId: 's', user: `消息${i}`, assistant: '嗯', summary: `摘要${i}` });
  }
  assert.equal(store.size, 2);
  assert.equal(store.recent(5).length, 2);
});

test('睡眠整固只会处理未标记的普通记忆', () => {
  const dir = tempDir();
  const store = new MemoryStore({ dir });
  const first = store.add({ sessionId: 's', user: '一', assistant: '二', summary: '第一条' });
  store.add({ sessionId: 's', user: '三', assistant: '四', summary: '第二条' });

  assert.equal(store.unconsolidated().length, 2);
  assert.equal(store.markConsolidated([first.id]), 1);
  assert.equal(store.unconsolidated().length, 1);

  store.add({
    summary: '一条核心记忆',
    kind: 'core',
    consolidatedAt: Date.now(),
    sourceIds: [first.id],
  });
  assert.equal(store.unconsolidated().length, 1);
  assert.equal(store.all().filter((memory) => memory.kind === 'core').length, 1);
});

test('遗忘曲线：留存随时间下降，回忆与睡眠会强化稳定性', () => {
  let now = Date.UTC(2026, 0, 1);
  const store = new MemoryStore({ dir: tempDir(), clock: () => now });
  const episode = store.add({ summary: '一条会被遗忘的记忆', salience: 0.8 });

  const fresh = store.decorate(episode).retention;
  assert.equal(fresh, 1);

  now += 2 * 86_400_000;
  const decayed = store.decorate(episode).retention;
  assert.ok(decayed < fresh);
  assert.ok(decayed > 0);

  const strengthBefore = store.all()[0].strength;
  assert.equal(store.rehearse([episode.id]), 1);
  const rehearsed = store.decorate(episode).retention;
  assert.ok(rehearsed > decayed);
  assert.ok(store.all()[0].strength > strengthBefore);
  assert.equal(store.all()[0].accessCount, 1);

  const beforeSleep = store.all()[0].strength;
  assert.equal(store.strengthen([episode.id]), 1);
  assert.ok(store.all()[0].strength > beforeSleep);
});

test('记忆文件归档后可以从活跃记忆中批量移除', () => {
  const store = new MemoryStore({ dir: tempDir() });
  const a = store.add({ summary: 'A' });
  const b = store.add({ summary: 'B' });
  const c = store.add({ summary: 'C' });
  assert.equal(store.removeMany([a.id, b.id]), 2);
  assert.equal(store.size, 1);
  assert.equal(store.all()[0].id, c.id);
});

test('reset 后记忆为空', () => {
  const dir = tempDir();
  const store = new MemoryStore({ dir });
  store.add({ sessionId: 's', user: 'a', assistant: 'b', summary: 'c' });
  store.clear();
  assert.equal(store.size, 0);
  assert.deepEqual(store.recall('a'), []);
});
