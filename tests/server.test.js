import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function startMockProvider() {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'mock-model' }, { id: 'mock-model-2', name: 'Mock Two' }] }));
      return;
    }

    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let payload = {};
      try {
        payload = JSON.parse(raw);
      } catch {
        /* ignore */
      }

      if (!payload.stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'mock-model',
            choices: [{ message: { role: 'assistant', content: '{"summary":"mock","keywords":[],"salience":0.5}' } }],
            usage: { total_tokens: 10 },
          }),
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': hello\n\n');
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '先想一想。' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '你好，' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '我是 Animus。' } }] })}\n\n`);
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { total_tokens: 12 },
          model: 'mock-model',
        })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function waitFor(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`服务未在 ${timeoutMs}ms 内就绪：${url}`);
}

test('端到端：真实 HTTP 服务 + OpenAI 兼容流式接口', async (t) => {
  const mock = await startMockProvider();
  const mockPort = mock.address().port;
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'animus-e2e-'));

  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: rootDir,
    env: {
      ...process.env,
      ANIMUS_HOST: '127.0.0.1',
      ANIMUS_PORT: String(port),
      ANIMUS_DATA_DIR: dataDir,
      ANIMUS_REFLECTION: 'off',
      LLM_BASE_URL: `http://127.0.0.1:${mockPort}/v1`,
      LLM_API_KEY: 'test-key',
      LLM_MODEL: 'mock-model',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const logs = [];
  child.stdout.on('data', (d) => logs.push(d.toString()));
  child.stderr.on('data', (d) => logs.push(d.toString()));

  t.after(() => {
    child.kill();
    mock.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const healthRes = await waitFor(`${base}/api/health`);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.model, 'mock-model');
  assert.equal(health.hasKey, true);

  const chatRes = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '你好' }),
  });
  assert.equal(chatRes.status, 200);
  assert.match(chatRes.headers.get('content-type'), /text\/event-stream/);

  const body = await chatRes.text();
  assert.match(body, /event: meta/);
  assert.match(body, /先想一想/);
  assert.match(body, /你好，/);
  assert.match(body, /我是 Animus。/);
  assert.match(body, /event: state/);
  assert.match(body, /event: done/);

  const stats = await (await fetch(`${base}/api/stats`)).json();
  assert.equal(stats.totals.turns, 1);
  assert.equal(stats.sessions, 1);
  assert.ok(stats.context.ratio > 0);
  assert.equal(stats.context.window, 1_000_000);
  assert.equal(stats.context.source, 'fallback');
  assert.equal(stats.recent.length, 1);
  assert.ok(stats.recent[0].latencyMs >= 0);

  const providerList = await (await fetch(`${base}/api/providers`)).json();
  assert.equal(providerList.providers.length, 1);
  assert.equal(providerList.default.providerId, 'default');
  assert.equal(providerList.providers[0].hasKey, true);
  assert.ok(!JSON.stringify(providerList).includes('test-key'));

  const createRes = await fetch(`${base}/api/providers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'mock-two',
      name: 'Mock Two',
      baseURL: `http://127.0.0.1:${mockPort}/v1`,
      apiKey: 'second-secret-key',
      models: [{ id: 'mock-model-2' }],
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.provider.id, 'mock-two');
  assert.equal(created.provider.hasKey, true);
  assert.ok(!JSON.stringify(created).includes('second-secret-key'));

  const discovered = await (
    await fetch(`${base}/api/providers/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'mock-two' }),
    })
  ).json();
  assert.equal(discovered.models.length, 2);

  const tested = await (
    await fetch(`${base}/api/providers/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'mock-two' }),
    })
  ).json();
  assert.equal(tested.ok, true);

  const switched = await (
    await fetch(`${base}/api/providers/default`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'mock-two', modelId: 'mock-model-2' }),
    })
  ).json();
  assert.equal(switched.health.provider, 'mock-two');
  assert.equal(switched.health.model, 'mock-model-2');

  const patched = await (
    await fetch(`${base}/api/providers`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'mock-two', name: 'Renamed', apiKey: '', api: 'openai-responses' }),
    })
  ).json();
  assert.equal(patched.provider.name, 'Renamed');
  assert.equal(patched.provider.api, 'openai-responses');
  assert.equal(patched.provider.hasKey, true);

  const personaBefore = await (await fetch(`${base}/api/persona`)).json();
  assert.equal(personaBefore.persona.name, 'Animus');

  const personaSaved = await (
    await fetch(`${base}/api/persona`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'MockMind',
        tagline: '测试人格',
        description: '你是一个用于测试的人格。',
        principles: ['保持简短'],
        style: ['只回答一句话'],
      }),
    })
  ).json();
  assert.equal(personaSaved.persona.name, 'MockMind');
  assert.equal(personaSaved.health.name, 'MockMind');
  assert.equal(personaSaved.health.tagline, '测试人格');

  const personaAfterSave = await (await fetch(`${base}/api/persona`)).json();
  assert.deepEqual(personaAfterSave.persona.principles, ['保持简短']);

  const personaReset = await (await fetch(`${base}/api/persona/reset`, { method: 'POST' })).json();
  assert.equal(personaReset.persona.name, 'Animus');

  const presetsBefore = await (await fetch(`${base}/api/personas`)).json();
  assert.equal(presetsBefore.presets.length, 1);
  assert.equal(presetsBefore.active, 'default');

  const personaCreated = await (
    await fetch(`${base}/api/personas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Echo', description: '另一个测试人格' }),
    })
  ).json();
  assert.equal(personaCreated.active, 'echo');
  assert.equal(personaCreated.presets.length, 2);
  assert.equal(personaCreated.health.name, 'Echo');
  assert.equal(personaCreated.memoryCount, 0);

  const personaSwitched = await (
    await fetch(`${base}/api/personas/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'default' }),
    })
  ).json();
  assert.equal(personaSwitched.active, 'default');
  assert.equal(personaSwitched.health.name, 'Animus');

  const personaDeleted = await (
    await fetch(`${base}/api/personas?id=echo`, { method: 'DELETE' })
  ).json();
  assert.equal(personaDeleted.presets.length, 1);

  const importedPersonas = await (
    await fetch(`${base}/api/personas/import`, { method: 'POST' })
  ).json();
  assert.deepEqual(importedPersonas.installed.sort(), ['dafeiyu', 'naitang']);
  assert.equal(importedPersonas.active, 'default');

  const presetsAfterImport = await (await fetch(`${base}/api/personas`)).json();
  assert.equal(presetsAfterImport.presets.length, 3);

  const sleepResult = await (await fetch(`${base}/api/sleep`, { method: 'POST' })).json();
  assert.equal(sleepResult.ok, true);
  assert.equal(sleepResult.retained, 0);
  assert.equal(sleepResult.archived, 0);
  assert.equal(sleepResult.archiveFile, null);
  assert.equal(sleepResult.state.energy, 1);
  assert.equal(sleepResult.state.sleeps, 1);

  const archiveDir = path.join(dataDir, 'personas', 'default', 'memory');
  fs.mkdirSync(archiveDir, { recursive: true });
  fs.writeFileSync(path.join(archiveDir, 'test-archive.md'), '# 测试记忆文件\n', 'utf8');
  const archives = await (await fetch(`${base}/api/archives`)).json();
  assert.equal(archives.files.length, 1);
  const archiveContent = await (await fetch(`${base}/api/archive?name=test-archive.md`)).text();
  assert.match(archiveContent, /测试记忆文件/);

  const state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(state.state.turns, 1);
  assert.equal(state.state.energy, 1);
  assert.equal(state.state.sleeps, 1);

  const refusedRestore = await fetch(`${base}/api/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: 'yes' }),
  });
  assert.equal(refusedRestore.status, 400);

  const restored = await (
    await fetch(`${base}/api/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'CLEAR' }),
    })
  ).json();
  assert.equal(restored.ok, true);
  assert.equal(restored.cleared.sessions, 1);
  assert.equal(restored.cleared.archives, 1);
  assert.equal(restored.state.turns, 0);
  assert.equal(restored.health.name, 'Animus');

  const archivesAfterRestore = await (await fetch(`${base}/api/archives`)).json();
  assert.equal(archivesAfterRestore.files.length, 0);

  const stateAfterRestore = await (await fetch(`${base}/api/state`)).json();
  assert.equal(stateAfterRestore.state.turns, 0);
  assert.equal(stateAfterRestore.state.energy, 0.7);
  assert.equal(stateAfterRestore.memoryCount, 0);
});
