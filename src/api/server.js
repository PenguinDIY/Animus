import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';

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

/**
 * HTTP/SSE 适配层。
 *
 * 这里只做协议转换：解析请求 → 调用内核 → 把内核事件写成 SSE。
 * 不含任何人格、记忆或模型逻辑，面板只是它的一个普通客户端。
 */
export function createApiServer({ kernel, publicDir = null, logger = console, maxMessageLength = 8000 } = {}) {
  if (!kernel) throw new Error('createApiServer 需要传入 kernel');

  async function serveStatic(res, pathname) {
    if (!publicDir) {
      json(res, 404, { error: '未找到' });
      return;
    }
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const root = path.resolve(publicDir);
    const filePath = path.resolve(root, `.${rel}`);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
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
        json(res, 200, kernel.health());
        return;
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        json(res, 200, {
          state: kernel.state.snapshot(),
          memories: kernel.memory.recent(6),
          memoryCount: kernel.memory.size,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/memories') {
        const q = url.searchParams.get('q') || '';
        const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 10));
        json(res, 200, {
          count: kernel.memory.size,
          episodes: q ? kernel.memory.recall(q, limit) : kernel.memory.recent(limit),
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/sessions') {
        json(res, 200, { sessions: kernel.sessions.list() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/session') {
        const session = kernel.sessions.get(url.searchParams.get('id') || '');
        if (!session) {
          json(res, 404, { error: '会话不存在' });
          return;
        }
        json(res, 200, {
          session: {
            id: session.id,
            title: session.title,
            updatedAt: session.updatedAt,
            messages: session.messages.map((message) => ({
              role: message.role,
              content: message.content,
              ts: message.ts,
              reasoning: message.reasoning || '',
            })),
          },
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/reset') {
        const body = await readJson(req);
        const session = kernel.sessions.reset(String(body.sessionId || ''));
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
        if (message.length > maxMessageLength) {
          json(res, 400, { error: `消息过长（上限 ${maxMessageLength} 字）` });
          return;
        }

        sseStart(res);
        const abort = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) abort.abort();
        });
        const heartbeat = setInterval(() => {
          if (!res.writableEnded) res.write(': ping\n\n');
        }, 15_000);
        heartbeat.unref?.();

        try {
          await kernel.chat({
            sessionId: body.sessionId ? String(body.sessionId) : undefined,
            message,
            signal: abort.signal,
            onEvent: (event) => {
              switch (event.type) {
                case 'meta':
                  sseSend(res, 'meta', {
                    sessionId: event.sessionId,
                    model: event.model,
                    recalled: event.recalled,
                  });
                  break;
                case 'reasoning':
                  sseSend(res, 'reasoning', { text: event.text });
                  break;
                case 'delta':
                  sseSend(res, 'delta', { text: event.text });
                  break;
                case 'state':
                  sseSend(res, 'state', event.state);
                  break;
                case 'done':
                  sseSend(res, 'done', {
                    usage: event.usage,
                    finishReason: event.finishReason,
                    model: event.model,
                    content: event.content,
                  });
                  break;
                case 'memory':
                  sseSend(res, 'memory', {
                    episode: {
                      summary: event.memory.summary,
                      keywords: event.memory.keywords,
                      salience: event.memory.salience,
                      ts: event.memory.ts,
                    },
                    memoryCount: event.memoryCount,
                  });
                  break;
                default:
                  sseSend(res, event.type, event);
              }
            },
          });
        } catch (err) {
          logger.error?.('[animus:api] 对话失败:', err.message);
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
        await serveStatic(res, pathname);
        return;
      }

      json(res, 405, { error: '方法不允许' });
    } catch (err) {
      if (!res.headersSent) {
        json(res, err.status || 500, { error: err.message || '服务器内部错误' });
      } else if (!res.writableEnded) {
        res.end();
      }
      if (!err.status) logger.error?.('[animus:api] 未处理异常:', err.stack || err.message);
    }
  });

  return server;
}
