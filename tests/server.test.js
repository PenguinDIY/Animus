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

  const state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(state.state.turns, 1);
});
