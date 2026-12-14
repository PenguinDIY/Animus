import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PersonaPresetStore, PersonaPresetError } from '../src/kernel/personas.js';
import { createKernel, PersonaStore } from '../src/kernel/index.js';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'animus-presets-'));

class SilentLLM {
  constructor() {
    this.model = 'fake-model';
    this.baseURL = 'http://fake.local/v1';
    this.hasKey = true;
  }

  async stream() {
    return { content: '好', reasoning: '', usage: null, finishReason: 'stop', model: this.model };
  }

  async complete() {
    return { content: '{"summary":"ok","keywords":[],"salience":0.5}', usage: null, model: this.model };
  }
}

test('内置人设库可导入且幂等，不切换当前人格', () => {
  const kernel = createKernel({ dataDir: tempDir(), llmClient: new SilentLLM(), reflection: false });
  kernel.remember({ summary: '导入前的记忆' });

  const first = kernel.importBuiltinPersonas();
  assert.deepEqual(first.installed.sort(), ['dafeiyu', 'naitang']);
  assert.equal(first.skipped.length, 0);
  assert.equal(first.active, 'default');
  assert.equal(kernel.memory.size, 1);

  const naitang = new PersonaStore({ dir: kernel.presets.dirFor('naitang') }).get();
  assert.equal(naitang.name, '奶糖');
  assert.ok(naitang.principles.some((item) => item.includes('本喵')));
  assert.ok(naitang.boundaries.some((item) => item.includes('工具')));
  assert.ok(naitang.style.some((item) => item.includes('喵～')));

  const dafeiyu = new PersonaStore({ dir: kernel.presets.dirFor('dafeiyu') }).get();
  assert.equal(dafeiyu.name, '大肥鱼');
  assert.ok(dafeiyu.principles.some((item) => item.includes('本鱼')));

  const second = kernel.importBuiltinPersonas();
  assert.equal(second.installed.length, 0);
  assert.deepEqual(second.skipped.sort(), ['dafeiyu', 'naitang']);
  assert.equal(second.presets.length, 3);
  kernel.close();
});

test('首次启动把旧版单人格数据迁移到 personas/default', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'persona.json'), JSON.stringify({ name: '旧人格', tagline: '旧的' }), 'utf8');
  fs.writeFileSync(path.join(dir, 'memories.json'), JSON.stringify({ version: 1, episodes: [] }), 'utf8');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ turns: 5 }), 'utf8');
  fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify({ version: 1, sessions: [] }), 'utf8');
  fs.mkdirSync(path.join(dir, 'memory'));
  fs.writeFileSync(path.join(dir, 'memory', 'old.md'), '# old', 'utf8');

  const store = new PersonaPresetStore({ dataDir: dir, seed: { name: 'Seed' } });
  assert.equal(store.activeId(), 'default');
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].name, '旧人格');

  const presetDir = store.activeDir();
  assert.ok(fs.existsSync(path.join(presetDir, 'persona.json')));
  assert.ok(fs.existsSync(path.join(presetDir, 'memories.json')));
  assert.ok(fs.existsSync(path.join(presetDir, 'state.json')));
  assert.ok(fs.existsSync(path.join(presetDir, 'sessions.json')));
  assert.ok(fs.existsSync(path.join(presetDir, 'memory', 'old.md')));
  assert.equal(fs.existsSync(path.join(dir, 'persona.json')), false);
  assert.equal(fs.existsSync(path.join(dir, 'memories.json')), false);
});

test('人格预设的创建、ID 分配、重命名与删除', () => {
  const store = new PersonaPresetStore({ dataDir: tempDir() });
  assert.equal(store.list().length, 1);

  const mira = store.create({ name: 'Mira' });
  assert.equal(mira.id, 'mira');
  assert.equal(store.list().length, 2);
  store.create({ name: 'Mira' });
  assert.ok(store.get('mira-2'));

  store.updateMeta('mira', { name: 'Mira Renamed', tagline: '守夜' });
  assert.equal(store.get('mira').name, 'Mira Renamed');

  store.switch('mira');
  assert.equal(store.activeId(), 'mira');
  const next = store.remove('mira');
  assert.equal(next.id, 'default');
  assert.equal(store.activeId(), 'default');

  store.remove('mira-2');
  assert.equal(store.list().length, 1);
  assert.throws(() => store.remove('default'), PersonaPresetError);
});

test('切换人格会同时切换记忆、状态与会话', () => {
  const dir = tempDir();
  const kernel = createKernel({ dataDir: dir, llmClient: new SilentLLM(), reflection: false });

  kernel.remember({ summary: '默认人格的记忆' });
  const session = kernel.sessions.ensure();
  kernel.sessions.append(session, 'user', '默认人格的会话');

  const created = kernel.createPersona({ name: 'Mira', description: 'Mira 的人格' });
  assert.equal(created.active, 'mira');
  assert.equal(created.memoryCount, 0);
  assert.equal(kernel.memory.size, 0);
  assert.equal(kernel.sessions.list().length, 0);
  assert.equal(kernel.state.snapshot().turns, 0);

  kernel.remember({ summary: 'Mira 的记忆' });
  kernel.updatePersona({ name: 'Mira Renamed' });
  assert.equal(kernel.listPersonas().presets.find((p) => p.id === 'mira').name, 'Mira Renamed');

  const back = kernel.switchPersona('default');
  assert.equal(back.active, 'default');
  assert.equal(back.memoryCount, 1);
  assert.equal(kernel.memory.all()[0].summary, '默认人格的记忆');
  assert.equal(kernel.sessions.list().length, 1);

  const mira = kernel.switchPersona('mira');
  assert.equal(mira.memoryCount, 1);
  assert.equal(kernel.memory.all()[0].summary, 'Mira 的记忆');
  assert.equal(kernel.sessions.list().length, 0);

  const afterDelete = kernel.deletePersona('mira');
  assert.equal(afterDelete.active, 'default');
  assert.equal(afterDelete.presets.length, 1);
  assert.equal(kernel.memory.size, 1);
  assert.throws(() => kernel.deletePersona('default'), PersonaPresetError);

  kernel.close();
  const reloaded = createKernel({ dataDir: dir, llmClient: new SilentLLM(), reflection: false });
  assert.equal(reloaded.activePersonaId, 'default');
  assert.equal(reloaded.memory.size, 1);
  reloaded.close();
});
