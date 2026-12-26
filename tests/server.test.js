import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createKernel } from '../src/kernel/index.js';
import { createApiServer } from '../src/api/server.js';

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

function parseSse(body) {
  const events = [];
  for (const rawChunk of String(body).split(/\r?\n\r?\n/)) {
    if (!rawChunk.trim()) continue;
    let event = null;
    const dataLines = [];
    for (const line of rawChunk.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (!event) continue;
    const rawData = dataLines.join('\n');
    let data = rawData;
    try {
      data = rawData ? JSON.parse(rawData) : null;
    } catch {
      /* keep raw */
    }
    events.push({ event, data });
  }
  return events;
}

class AvatarSseLLM {
  constructor(raw) {
    this.model = 'sse-avatar-model';
    this.baseURL = 'http://fake.local/v1';
    this.hasKey = true;
    this.raw = raw;
    this.seenMessages = [];
  }

  async stream(messages, options = {}) {
    this.seenMessages.push(messages);
    for (let index = 0; index < this.raw.length; index += 4) {
      options.onContent?.(this.raw.slice(index, index + 4));
    }
    return {
      content: this.raw,
      reasoning: '',
      usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 },
      finishReason: 'stop',
      model: this.model,
    };
  }

  async complete() {
    return {
      content: '{"summary":"http","keywords":[],"salience":0.5}',
      reasoning: '',
      usage: { total_tokens: 3 },
      model: this.model,
    };
  }
}

test('HTTP SSE：/api/chat 转发 avatar 事件，done 包含干净正文与合并指令', async (t) => {
  const raw =
    '你好<avatar>{"speech":{"text":"朗读","voice":"test_voice","speed":1},"actions":[{"type":"expression","name":"smile"}]}</avatar>' +
    '，世界<avatar>{"actions":[{"type":"motion","name":"wave"}]}</avatar>！';
  const llm = new AvatarSseLLM(raw);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'animus-avatar-sse-'));
  const kernel = createKernel({ dataDir, llmClient: llm, reflection: false });
  const errors = [];
  const server = createApiServer({
    kernel,
    publicDir: null,
    logger: { error: (...args) => errors.push(args.map(String).join(' ')) },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    kernel.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const port = server.address().port;
  const res = await fetch(`http://127.0.0.1:${port}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: '和我打个招呼',
      avatar: {
        actions: [
          { name: 'smile', type: 'expression', description: '开心微笑' },
          { name: 'wave', type: 'motion', description: '挥手' },
        ],
        voices: ['test_voice'],
      },
    }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);

  const body = await res.text();
  assert.ok(!body.includes('<avatar>'));
  assert.ok(!body.includes('</avatar>'));

  const events = parseSse(body);
  const types = events.map((event) => event.event);
  assert.equal(types[0], 'meta');
  assert.equal(types.at(-1), 'end');

  const deltaText = events
    .filter((event) => event.event === 'delta')
    .map((event) => event.data.text)
    .join('');
  assert.equal(deltaText, '你好，世界！');
  assert.ok(
    events
      .filter((event) => event.event === 'delta')
      .every((event) => !event.data.text.includes('avatar')),
  );

  const avatarEvents = events.filter((event) => event.event === 'avatar');
  assert.deepEqual(
    avatarEvents.map((event) => event.data),
    [
      {
        speech: { text: '朗读', voice: 'test_voice', speed: 1 },
        actions: [{ type: 'expression', name: 'smile' }],
      },
      { actions: [{ type: 'motion', name: 'wave' }] },
    ],
  );

  const done = events.find((event) => event.event === 'done');
  assert.equal(done.data.content, '你好，世界！');
  assert.deepEqual(done.data.avatar, {
    speech: { text: '朗读', voice: 'test_voice', speed: 1 },
    actions: [
      { type: 'expression', name: 'smile' },
      { type: 'motion', name: 'wave' },
    ],
  });

  // 原有事件顺序保持不变：meta → (delta / avatar)* → state → done → end
  assert.ok(types.indexOf('avatar') < types.indexOf('state'));
  assert.ok(types.indexOf('state') < types.indexOf('done'));
  assert.ok(types.indexOf('done') < types.indexOf('end'));

  // body.avatar 确实传给了 kernel.chat，并进入了运行时提示词。
  const sent = llm.seenMessages.at(-1);
  assert.doesNotMatch(sent.find((message) => message.role === 'system').content, /<avatar>/);
  assert.match(sent.at(-1).content, /开心微笑/);
  assert.match(sent.at(-1).content, /test_voice/);
  assert.equal(errors.length, 0, errors.join('\n'));
});

test('HTTP SSE：时间线逐块透传，恢复正文并保留跨段相同动作', async (t) => {
  const wave = { type: 'motion', name: 'wave' };
  const segments = [{ text: '你好！', actions: [wave] }, { text: '再见。', actions: [wave] }];
  const raw = segments.map((item) => `<avatar>${JSON.stringify({ segments: [item] })}</avatar>`).join('\n');
  const llm = new AvatarSseLLM(`  ${raw}\n`);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'animus-timeline-'));
  const kernel = createKernel({ dataDir, llmClient: llm, reflection: false });
  const server = createApiServer({ kernel, publicDir: null });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    kernel.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '打招呼', avatar: { timeline: true, actions: [wave] } }),
  });
  const events = parseSse(await res.text());
  const data = (name) => events.filter((e) => e.event === name).map((e) => e.data);
  assert.match(llm.seenMessages[0].at(-1).content, /segments/);
  assert.deepEqual(data('delta'), [{ text: '你好！再见。' }]);
  assert.deepEqual(data('avatar'), segments.map((item) => ({ segments: [item] })));
  assert.deepEqual(data('done')[0].avatar, { actions: [], segments });
  assert.equal(data('done')[0].content, '你好！再见。');
});
