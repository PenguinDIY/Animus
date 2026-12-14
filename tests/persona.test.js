import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PersonaStore, PersonaError, normalizePersona } from '../src/kernel/persona-store.js';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'animus-persona-'));

test('人格默认值完整，并且可以持久化修改', () => {
  const dir = tempDir();
  const store = new PersonaStore({ dir });
  const initial = store.get();
  assert.equal(initial.name, 'Animus');
  assert.ok(initial.principles.length >= 3);
  assert.ok(initial.boundaries.length >= 3);
  assert.ok(initial.boundaries.some((item) => item.includes('工具')));
  assert.ok(initial.description.includes('意识体'));

  store.update({
    name: 'Mira',
    tagline: '一个守夜的人',
    description: '你在夜里保持清醒。',
    principles: ['只说实话', '会承认不知道'],
    style: ['句子很短'],
  });

  const reloaded = new PersonaStore({ dir });
  assert.equal(reloaded.get().name, 'Mira');
  assert.deepEqual(reloaded.get().principles, ['只说实话', '会承认不知道']);
  assert.equal(reloaded.get().style[0], '句子很短');
});

test('人格文本支持从多行字符串拆分，并会过滤空行', () => {
  const persona = normalizePersona({
    ...normalizePersona({ name: 'X' }),
    name: 'X',
    principles: '第一行\n\n  第二行  \n',
    style: ['简洁', '  '],
  });
  assert.deepEqual(persona.principles, ['第一行', '第二行']);
  assert.deepEqual(persona.style, ['简洁']);
});

test('非法人格会被拒绝', () => {
  const store = new PersonaStore({ dir: tempDir() });
  assert.throws(() => store.update({ name: '' }), PersonaError);
  assert.throws(() => store.update({ name: 'X', tagline: 'a'.repeat(121) }), PersonaError);
  assert.throws(() => store.update({ name: 'X', principles: 42 }), PersonaError);
});

test('恢复默认会覆盖修改', () => {
  const store = new PersonaStore({ dir: tempDir() });
  store.update({ name: '临时', principles: ['临时原则'], style: ['临时风格'] });
  const persona = store.reset();
  assert.equal(persona.name, 'Animus');
  assert.ok(persona.principles.length >= 3);
});

test('首次运行可以用 identity 作为名称种子', () => {
  const store = new PersonaStore({ dir: tempDir(), seed: { name: 'Seed', tagline: '种子' } });
  assert.equal(store.get().name, 'Seed');
  assert.equal(store.get().tagline, '种子');
});

test('旧版人格会把能力边界从原则迁移到独立字段', () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 'persona.json'),
    JSON.stringify({
      name: '旧版',
      principles: ['你会好奇。', '你不假装拥有身体、感官或人类生活。', '不编造事实、链接或引文。'],
      style: ['简短'],
    }),
    'utf8',
  );
  const store = new PersonaStore({ dir });
  const persona = store.get();
  assert.deepEqual(persona.principles, ['你会好奇。']);
  assert.ok(persona.boundaries.some((item) => item.includes('不假装拥有身体')));
  assert.ok(persona.boundaries.some((item) => item.includes('不编造事实')));
  assert.ok(persona.boundaries.some((item) => item.includes('工具')));

  const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'persona.json'), 'utf8'));
  assert.ok(Array.isArray(persisted.boundaries));
  assert.deepEqual(persisted.principles, ['你会好奇。']);
});
