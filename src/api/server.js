import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { publicProvider, PROVIDER_PROTOCOLS, listArchives, readArchive } from '../kernel/index.js';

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

      if (req.method === 'GET' && pathname === '/api/providers') {
        json(res, 200, {
          providers: kernel.providers.list().map(publicProvider),
          default: kernel.providers.rawDefault,
          protocols: PROVIDER_PROTOCOLS,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/providers') {
        const body = await readJson(req);
        const provider = kernel.providers.create(body);
        json(res, 201, {
          provider: publicProvider(provider),
          default: kernel.providers.rawDefault,
        });
        return;
      }

      if (req.method === 'PATCH' && pathname === '/api/providers') {
        const body = await readJson(req);
        const { id, ...patch } = body;
        const provider = kernel.updateProvider(String(id || ''), patch);
        json(res, 200, {
          provider: publicProvider(provider),
          default: kernel.providers.rawDefault,
        });
        return;
      }

      if (req.method === 'DELETE' && pathname === '/api/providers') {
        const id = url.searchParams.get('id') || '';
        kernel.providers.remove(id);
        json(res, 200, { ok: true, default: kernel.providers.rawDefault });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/providers/default') {
        const body = await readJson(req);
        const def = kernel.setDefaultModel(
          String(body.providerId || ''),
          String(body.modelId || ''),
          body.reasoningEffort ? String(body.reasoningEffort) : undefined,
        );
        json(res, 200, { default: def, health: kernel.health() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/providers/test') {
        const body = await readJson(req);
        const result = await kernel.testModel({
          providerId: body.providerId ? String(body.providerId) : undefined,
          baseURL: body.baseURL ? String(body.baseURL) : undefined,
          apiKey: body.apiKey ? String(body.apiKey) : undefined,
          api: body.api ? String(body.api) : undefined,
          modelId: body.modelId ? String(body.modelId) : undefined,
        });
        json(res, 200, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/providers/models') {
        const body = await readJson(req);
        const models = await kernel.discoverModels({
          providerId: body.providerId ? String(body.providerId) : undefined,
          baseURL: body.baseURL ? String(body.baseURL) : undefined,
          apiKey: body.apiKey ? String(body.apiKey) : undefined,
        });
        json(res, 200, { models });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/persona') {
        json(res, 200, {
          persona: kernel.persona.get(),
          active: kernel.activePersonaId,
          presets: kernel.listPersonas().presets,
        });
        return;
      }

      if (req.method === 'PUT' && pathname === '/api/persona') {
        const body = await readJson(req);
        const persona = kernel.updatePersona(body);
        json(res, 200, { persona, health: kernel.health() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/persona/reset') {
        const persona = kernel.resetPersona();
        json(res, 200, { persona, health: kernel.health() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/personas') {
        json(res, 200, kernel.listPersonas());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/personas') {
        const body = await readJson(req);
        const snapshot = kernel.createPersona(body);
        json(res, 201, { ...snapshot, health: kernel.health() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/personas/import') {
        const result = kernel.importBuiltinPersonas();
        json(res, 200, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/personas/switch') {
        const body = await readJson(req);
        const snapshot = kernel.switchPersona(String(body.id || ''));
        json(res, 200, { ...snapshot, health: kernel.health() });
        return;
      }

      if (req.method === 'DELETE' && pathname === '/api/personas') {
        const snapshot = kernel.deletePersona(url.searchParams.get('id') || '');
        json(res, 200, { ...snapshot, health: kernel.health() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/sleep') {
        const result = await kernel.sleep();
        json(res, 200, result);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/archives') {
        json(res, 200, { files: listArchives(kernel.archiveDir) });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/archive') {
        const name = url.searchParams.get('name') || '';
        const content = readArchive(kernel.archiveDir, name);
        if (content === null) {
          json(res, 404, { error: '记忆文件不存在' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Length': Buffer.byteLength(content),
          'Cache-Control': 'no-store',
        });
        res.end(content);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/restore') {
        const body = await readJson(req);
        if (body.confirm !== 'CLEAR') {
          json(res, 400, { error: '还原需要显式确认（confirm: "CLEAR"）' });
          return;
        }
        const result = kernel.restore();
        json(res, 200, { ...result, health: kernel.health() });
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

      if (req.method === 'GET' && pathname === '/api/stats') {
        json(res, 200, kernel.stats());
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
            messages: session.messages.map((message) => {
              const info = kernel.contextInfo(message);
              return {
                role: message.role,
                content: message.content,
                ts: message.ts,
                reasoning: message.reasoning || '',
                providerId: message.providerId || null,
                modelId: message.modelId || null,
                reasoningEffort: message.reasoningEffort || null,
                latencyMs: message.latencyMs ?? null,
                tokens: message.usage?.total_tokens ?? null,
                promptTokens: message.promptTokens ?? null,
                contextWindow: info.contextWindow,
                contextWindowSource: info.contextWindowSource,
                contextEstimated: Boolean(message.contextEstimated),
                contextRatio: info.contextRatio,
                cachedTokens: message.cachedTokens ?? null,
                cacheHitRate: message.cacheHitRate ?? null,
                completionTokens: message.completionTokens ?? null,
                tps: message.tps ?? null,
                contextBreakdown: message.contextBreakdown || null,
                avatar: message.avatar || null,
              };
            }),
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
            avatar: body.avatar,
            signal: abort.signal,
            onEvent: (event) => {
              switch (event.type) {
                case 'meta':
                  sseSend(res, 'meta', {
                    sessionId: event.sessionId,
                    providerId: event.providerId,
                    providerName: event.providerName,
                    modelId: event.modelId,
                    model: event.model,
                    reasoningEffort: event.reasoningEffort,
                    recalled: event.recalled,
                  });
                  break;
                case 'reasoning':
                  sseSend(res, 'reasoning', { text: event.text });
                  break;
                case 'delta':
                  sseSend(res, 'delta', { text: event.text });
                  break;
                case 'avatar':
                  sseSend(res, 'avatar', {
                    ...(event.speech ? { speech: event.speech } : {}),
                    ...(event.actions ? { actions: event.actions } : {}),
                    ...(event.segments ? { segments: event.segments } : {}),
                  });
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
                    avatar: event.avatar,
                    startedAt: event.startedAt,
                    finishedAt: event.finishedAt,
                    latencyMs: event.latencyMs,
                    promptTokens: event.promptTokens,
                    contextWindow: event.contextWindow,
                    contextWindowSource: event.contextWindowSource,
                    contextEstimated: event.contextEstimated,
                    contextRatio: event.contextRatio,
                    cachedTokens: event.cachedTokens,
                    cacheHitRate: event.cacheHitRate,
                    completionTokens: event.completionTokens,
                    tps: event.tps,
                    contextBreakdown: event.contextBreakdown,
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
