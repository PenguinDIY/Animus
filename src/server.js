import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadEnv, configFromEnv } from './env.js';
import { createKernel } from './kernel/index.js';
import { createApiServer } from './api/server.js';

/**
 * 组装内核与 HTTP 适配层。供本地启动与集成测试复用。
 */
export function boot({ logger = console } = {}) {
  loadEnv();
  const config = configFromEnv();
  const kernel = createKernel({ ...config.kernel, logger });
  const server = createApiServer({ kernel, publicDir: config.publicDir, logger });
  return { kernel, server, config };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const logger = console;
  const { kernel, server, config } = boot({ logger });
  const health = kernel.health();

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      logger.error(`端口 ${config.server.port} 已被占用，可在 .env 中修改 ANIMUS_PORT`);
      process.exit(1);
    }
    throw err;
  });

  server.listen(config.server.port, config.server.host, () => {
    const shown = config.server.host === '0.0.0.0' ? '127.0.0.1' : config.server.host;
    logger.log(`[animus] 内核已启动 → http://${shown}:${config.server.port}`);
    logger.log(`[animus] 模型：${health.model} @ ${health.providerHost}`);
    logger.log(`[animus] 数据：${kernel.dataDir} · 反思：${health.reflection ? '开启' : '关闭'}`);
    if (!health.hasKey) logger.log('[animus] ⚠ 未检测到 LLM_API_KEY，对话会返回配置提示');
  });

  const shutdown = (signal) => {
    logger.log(`[animus] 收到 ${signal}，保存状态并关闭…`);
    server.close(() => {
      kernel.close();
      process.exit(0);
    });
    setTimeout(() => {
      kernel.close();
      process.exit(0);
    }, 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
