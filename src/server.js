import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { config, safeSummary } from './config.js';
import { chatStream } from './llm/client.js';
import { MemoryStore } from './animus/memory.js';
import { SelfState } from './animus/state.js';
import { SessionStore } from './animus/session.js';
import { Animus } from './animus/agent.js';
import { persona } from './animus/persona.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const startedAt = Date.now();

function log(...args) {
  const t = new Date().toISOString().slice(11, 19);
  console.log(`[${t}]`, ...args);
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJson(req, limit = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const err = new Error('请求体过大');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const err = new Error('请求体不是合法的 JSON');
    err.status = 400;
    throw err;
  }
}

function sseStart(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
}

function sseSend(res, event, data) {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function createApp() {
  const memory = new MemoryStore();
  const state = new SelfState();
  const sessions = new SessionStore();
  const animus = new Animus({ memory, state, sessions });

  async function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const filePath = path.resolve(config.publicDir, `.${rel}`);
    if (filePath !== config.publicDir && !filePath.startsWith(config.publicDir + path.sep)) {
      json(res, 403, { error: '禁止访问' });
      return;
    }
    try {
      const data = await fsp.readFile(filePath);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Content-Length': data.length,
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    } catch {
      json(res, 404, { error: '未找到' });
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    try {
      if (req.method === 'GET' && pathname === '/api/health') {
        json(res, 200, {
          ok: true,
          name: persona.name,
          version: persona.version,
          tagline: persona.tagline,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          ...safeSummary(),
          memories: memory.size,
          turns: state.snapshot().turns,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        json(res, 200, {
          state: state.snapshot(),
          memories: memory.recent(6),
          memoryCount: memory.size,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/memories') {
        const q = url.searchParams.get('q') || '';
        const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 10));
        json(res, 200, {
          count: memory.size,
          episodes: q ? memory.recall(q, limit) : memory.recent(limit),
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/sessions') {
        json(res, 200, { sessions: sessions.list() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/session') {
        const session = sessions.get(url.searchParams.get('id') || '');
        if (!session) {
          json(res, 404, { error: '会话不存在' });
          return;
        }
        json(res, 200, {
          session: {
            id: session.id,
            title: session.title,
            updatedAt: session.updatedAt,
            messages: session.messages.map((m) => ({
              role: m.role,
              content: m.content,
              ts: m.ts,
              reasoning: m.reasoning || '',
            })),
          },
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/reset') {
        const body = await readJson(req);
        const session = sessions.reset(String(body.sessionId || ''));
        json(res, 200, { ok: true, sessionId: session?.id || null });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/chat') {
        const body = await readJson(req);
        const message = String(body.message || '').trim();
        if (!message) {
          json(res, 400, { error: '消息不能为空' });
          return;
        }
        if (message.length > 8000) {
          json(res, 400, { error: '消息过长（上限 8000 字）' });
          return;
        }

        const { session, recalled, messages } = animus.prepare({
          sessionId: body.sessionId ? String(body.sessionId) : undefined,
          userText: message,
        });

        sseStart(res);
        sseSend(res, 'meta', {
          sessionId: session.id,
          model: config.llm.model,
          recalled: recalled.map((m) => ({ summary: m.summary, ts: m.ts, score: m.score })),
        });

        const abort = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) abort.abort();
        });

        const heartbeat = setInterval(() => {
          if (!res.writableEnded) res.write(': ping\n\n');
        }, 15_000);
        heartbeat.unref?.();

        try {
          const result = await chatStream({
            messages,
            signal: abort.signal,
            onReasoning: (text) => sseSend(res, 'reasoning', { text }),
            onContent: (text) => sseSend(res, 'delta', { text }),
          });

          sessions.append(session, 'assistant', result.content, {
            reasoning: result.reasoning ? result.reasoning.slice(0, 8000) : undefined,
          });
          const nextState = animus.observe(message, result.content);
          sseSend(res, 'state', nextState);
          sseSend(res, 'done', {
            usage: result.usage,
            finishReason: result.finishReason,
            model: result.model,
            content: result.content,
          });

          if (config.reflection) {
            try {
              const episode = await animus.reflect({
                session,
                userText: message,
                assistantText: result.content,
              });
              sseSend(res, 'memory', {
                episode: { summary: episode.summary, keywords: episode.keywords, salience: episode.salience },
                memoryCount: memory.size,
              });
            } catch (err) {
              log('记忆沉淀失败:', err.message);
            }
          }
        } catch (err) {
          log('对话失败:', err.message);
          sseSend(res, 'error', { message: err.message || '生成失败' });
        } finally {
          clearInterval(heartbeat);
          sseSend(res, 'end', {});
          if (!res.writableEnded) res.end();
        }
        return;
      }

      if (pathname.startsWith('/api/')) {
        json(res, 404, { error: '接口不存在' });
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        await serveStatic(req, res, pathname);
        return;
      }

      json(res, 405, { error: '方法不允许' });
    } catch (err) {
      if (!res.headersSent) {
        json(res, err.status || 500, { error: err.message || '服务器内部错误' });
      } else if (!res.writableEnded) {
        res.end();
      }
      if (!err.status) log('未处理异常:', err.stack || err.message);
    }
  });

  return { server, memory, state, sessions, animus };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const { server } = createApp();

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`端口 ${config.port} 已被占用，可在 .env 中修改 ANIMUS_PORT`);
      process.exit(1);
    }
    throw err;
  });

  server.listen(config.port, config.host, () => {
    const shown = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;
    log(`Animus 已苏醒 → http://${shown}:${config.port}`);
    log(`模型：${config.llm.model} @ ${safeSummary().providerHost}`);
    log(`记忆：${config.memory.maxEpisodes} 条上限 · 反思：${config.reflection ? '开启' : '关闭'}`);
    if (!config.llm.apiKey) log('⚠ 未检测到 LLM_API_KEY，对话会返回配置提示');
  });

  const shutdown = (signal) => {
    log(`收到 ${signal}，正在保存记忆并休眠…`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
