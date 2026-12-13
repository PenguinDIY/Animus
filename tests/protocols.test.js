import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createProtocolClient } from '../src/kernel/protocols.js';

function sse(events) {
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

function startMockServer() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      const payload = raw ? JSON.parse(raw) : {};
      const sendJson = (obj) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      const sendSse = (body) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(body);
      };

      if (req.url === '/responses') {
        if (req.headers.authorization !== 'Bearer resp-key') {
          res.writeHead(401).end('{}');
          return;
        }
        if (payload.stream) {
          sendSse(
            sse([
              ['response.reasoning_summary_text.delta', { type: 'response.reasoning_summary_text.delta', delta: '想一想' }],
              ['response.output_text.delta', { type: 'response.output_text.delta', delta: '你' }],
              ['response.output_text.delta', { type: 'response.output_text.delta', delta: '好' }],
              [
                'response.completed',
                {
                  type: 'response.completed',
                  response: {
                    model: 'resp-model',
                    status: 'completed',
                    usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
                  },
                },
              ],
            ]),
          );
        } else {
          sendJson({
            model: 'resp-model',
            output: [
              {
                type: 'message',
                content: [
                  { type: 'output_text', text: '非流式回复' },
                ],
              },
            ],
            usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
          });
        }
        return;
      }

      if (req.url === '/messages') {
        if (req.headers['x-api-key'] !== 'anthropic-key') {
          res.writeHead(401).end('{}');
          return;
        }
        if (payload.stream) {
          sendSse(
            sse([
              ['message_start', { type: 'message_start', message: { model: 'claude-x', usage: { input_tokens: 3 } } }],
              ['content_block_delta', { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '沉思' } }],
              ['content_block_delta', { type: 'content_block_delta', delta: { type: 'text_delta', text: '你' } }],
              ['content_block_delta', { type: 'content_block_delta', delta: { type: 'text_delta', text: '好' } }],
              ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }],
            ]),
          );
        } else {
          sendJson({
            model: 'claude-x',
            content: [
              { type: 'thinking', thinking: '沉思' },
              { type: 'text', text: '非流式回复' },
            ],
            usage: { input_tokens: 3, output_tokens: 2 },
            stop_reason: 'end_turn',
          });
        }
        return;
      }

      if (req.url.startsWith('/models/gemini-x:streamGenerateContent')) {
        if (req.headers['x-goog-api-key'] !== 'gemini-key') {
          res.writeHead(401).end('{}');
          return;
        }
        sendSse(
          [
            {
              candidates: [{ content: { parts: [{ text: '你' }, { text: '好' }] }, finishReason: 'STOP' }],
              usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
              modelVersion: 'gemini-x',
            },
          ]
            .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
            .join(''),
        );
        return;
      }

      if (req.url.startsWith('/models/gemini-x:generateContent')) {
        if (req.headers['x-goog-api-key'] !== 'gemini-key') {
          res.writeHead(401).end('{}');
          return;
        }
        sendJson({
          candidates: [{ content: { parts: [{ text: '非流式回复' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 },
          modelVersion: 'gemini-x',
        });
        return;
      }

      res.writeHead(404).end('{}');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('协议适配器：OpenAI Responses', async (t) => {
  const server = await startMockServer();
  t.after(() => server.close());
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  const client = createProtocolClient({ api: 'openai-responses', baseURL, apiKey: 'resp-key', model: 'resp-model' });

  const chunks = [];
  const result = await client.stream(
    [
      { role: 'system', content: '人格' },
      { role: 'user', content: '你好' },
    ],
    { onContent: (text) => chunks.push(text) },
  );
  assert.equal(result.content, '你好');
  assert.equal(result.reasoning, '想一想');
  assert.equal(result.usage.total_tokens, 7);
  assert.deepEqual(chunks, ['你', '好']);

  const complete = await client.complete([{ role: 'user', content: '你好' }]);
  assert.equal(complete.content, '非流式回复');
});

test('协议适配器：Anthropic Messages', async (t) => {
  const server = await startMockServer();
  t.after(() => server.close());
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  const client = createProtocolClient({ api: 'anthropic-messages', baseURL, apiKey: 'anthropic-key', model: 'claude-x' });

  const result = await client.stream([{ role: 'user', content: '你好' }]);
  assert.equal(result.content, '你好');
  assert.equal(result.reasoning, '沉思');
  assert.equal(result.finishReason, 'end_turn');
  assert.equal(result.usage.total_tokens, 5);

  const complete = await client.complete([{ role: 'user', content: '你好' }]);
  assert.equal(complete.content, '非流式回复');
  assert.equal(complete.reasoning, '沉思');
});

test('协议适配器：Google Gemini', async (t) => {
  const server = await startMockServer();
  t.after(() => server.close());
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  const client = createProtocolClient({
    api: 'google-generative-ai',
    baseURL,
    apiKey: 'gemini-key',
    model: 'models/gemini-x',
  });

  const result = await client.stream(
    [
      { role: 'system', content: '人格' },
      { role: 'user', content: '你好' },
    ],
    {},
  );
  assert.equal(result.content, '你好');
  assert.equal(result.usage.total_tokens, 6);

  const complete = await client.complete([{ role: 'user', content: '你好' }]);
  assert.equal(complete.content, '非流式回复');
});

test('未知协议回退到 OpenAI Chat Completions 客户端', () => {
  const client = createProtocolClient({ api: 'something-else', baseURL: 'https://x.example/v1', model: 'm' });
  assert.equal(client.endpoint, 'https://x.example/v1/chat/completions');
});
