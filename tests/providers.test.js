import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  ProviderStore,
  ProviderError,
  publicProvider,
  maskKey,
} from '../src/kernel/providers.js';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'animus-provider-'));

const seed = {
  baseURL: 'https://api.commandcode.ai/provider/v1',
  apiKey: 'test-env-key-1234567890',
  model: 'deepseek/deepseek-v4.1-flash',
};

test('首次运行会从环境种子创建默认厂商，并且不泄露密钥', () => {
  const dir = tempDir();
  const store = new ProviderStore({ dir, seed });
  const providers = store.list();
  assert.equal(providers.length, 1);
  assert.equal(providers[0].id, 'default');
  assert.equal(providers[0].models[0].id, seed.model);
  assert.deepEqual(store.rawDefault, { providerId: 'default', modelId: seed.model });

  const exposed = publicProvider(providers[0]);
  assert.equal(exposed.hasKey, true);
  assert.equal(exposed.apiKey, undefined);
  assert.ok(!JSON.stringify(exposed).includes(seed.apiKey));
  assert.ok(exposed.keyPreview.includes('…'));
});

test('创建厂商时校验 ID、协议、模型，并可更新密钥', () => {
  const dir = tempDir();
  const store = new ProviderStore({ dir, seed });

  const provider = store.create({
    id: 'my-gateway',
    name: '我的网关',
    baseURL: 'https://gateway.example/v1/',
    apiKey: 'test-gateway-key-abcdefghijklmn',
    models: [{ id: 'model-a' }, { id: 'model-b', name: '模型 B', contextWindow: 128000 }],
  });
  assert.equal(provider.baseURL, 'https://gateway.example/v1');
  assert.equal(provider.models[1].name, '模型 B');

  // 留空 apiKey 表示保持原密钥
  store.update('my-gateway', { name: '改名后', apiKey: '' });
  assert.equal(store.get('my-gateway').apiKey, 'test-gateway-key-abcdefghijklmn');
  assert.equal(store.get('my-gateway').name, '改名后');

  store.update('my-gateway', { apiKey: 'test-replaced-key-1234567890ab' });
  assert.equal(store.get('my-gateway').apiKey, 'test-replaced-key-1234567890ab');

  store.update('my-gateway', { clearApiKey: true });
  assert.equal(store.get('my-gateway').apiKey, '');

  assert.throws(() => store.create({ id: 'BAD ID', name: 'x', baseURL: 'https://x.example', models: [{ id: 'm' }] }), ProviderError);
  assert.throws(() => store.create({ name: 'x', baseURL: 'not-a-url', models: [{ id: 'm' }] }), ProviderError);
  assert.throws(() => store.create({ name: 'x', baseURL: 'https://x.example', models: [] }), ProviderError);

  store.update('my-gateway', { api: 'anthropic-messages' });
  assert.equal(store.get('my-gateway').api, 'anthropic-messages');
  assert.throws(() => store.update('my-gateway', { api: 'not-a-protocol' }), ProviderError);
});

test('切换默认模型、解析回退与删除厂商', () => {
  const dir = tempDir();
  const store = new ProviderStore({ dir, seed });
  store.create({
    id: 'second',
    name: '第二厂商',
    baseURL: 'https://second.example/v1',
    models: [{ id: 's-1' }, { id: 's-2' }],
  });

  store.setDefault('second', 's-2');
  const resolved = store.resolve();
  assert.equal(resolved.provider.id, 'second');
  assert.equal(resolved.model.id, 's-2');
  assert.equal(resolved.reasoningEffort, null);

  // 指定厂商但未指定模型时使用该厂商的第一个模型
  assert.equal(store.resolve({ providerId: 'default' }).model.id, seed.model);
  assert.throws(() => store.resolve({ providerId: 'second', modelId: 'missing' }), ProviderError);

  store.remove('second');
  assert.equal(store.rawDefault.providerId, 'default');
  assert.equal(store.resolve().provider.id, 'default');
});

test('密码掩码只保留少量字符', () => {
  assert.equal(maskKey(''), '');
  assert.equal(maskKey('short'), '•••••');
  const masked = maskKey('key-abcdefghijklmnopqrstuvwxyz');
  assert.ok(masked.startsWith('key-a'));
  assert.ok(masked.endsWith('wxyz'));
  assert.ok(!masked.includes('ghijklmnop'));
});

test('推理强度与 Provider ID 重命名', () => {
  const dir = tempDir();
  const store = new ProviderStore({ dir, seed });
  store.create({
    id: 'reasoner',
    name: '推理厂商',
    baseURL: 'https://reasoner.example/v1',
    models: [
      {
        id: 'm1',
        reasoningEfforts: { off: null, low: 'low', high: 'high' },
      },
    ],
  });

  store.setDefault('reasoner', 'm1', 'high');
  assert.equal(store.resolve().reasoningEffort, 'high');
  assert.equal(store.rawDefault.reasoningEffort, 'high');
  assert.throws(() => store.setDefault('reasoner', 'm1', 'minimal'), ProviderError);

  store.update('reasoner', { newId: 'renamed-provider' });
  assert.equal(store.get('renamed-provider')?.id, 'renamed-provider');
  assert.equal(store.get('reasoner'), undefined);
  assert.equal(store.rawDefault.providerId, 'renamed-provider');
  assert.equal(store.resolve().provider.id, 'renamed-provider');

  assert.throws(() => store.update('default', { newId: 'renamed-provider' }), ProviderError);
  assert.throws(() => store.update('default', { newId: 'BAD ID' }), ProviderError);
});

test('discoverModels 读取 OpenAI 兼容的 /models', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models' && req.headers.authorization === 'Bearer test-key') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'alpha' }, { id: 'beta', name: 'Beta' }] }));
      return;
    }
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'unauthorized' } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/v1`;

  const store = new ProviderStore({ dir: tempDir(), seed });
  const models = await store.discoverModels({ baseURL: base, apiKey: 'test-key' });
  assert.deepEqual(models, [
    { id: 'alpha', name: 'alpha' },
    { id: 'beta', name: 'Beta' },
  ]);

  await assert.rejects(
    store.discoverModels({ baseURL: base, apiKey: 'wrong' }),
    (err) => err instanceof ProviderError && err.status === 502,
  );
});
