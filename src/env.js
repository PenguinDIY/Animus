import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 极简 .env 读取器：不覆盖已存在的进程环境变量，
 * 免得容器/CI 注入的配置被本地文件盖掉。
 */
export function loadEnv(file = path.join(rootDir, '.env')) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const num = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const bool = (value, fallback = true) => {
  if (value === undefined || value === '') return fallback;
  return !['off', 'false', '0', 'no'].includes(String(value).toLowerCase());
};

/**
 * 把环境变量翻译成「内核配置 + 服务配置」。
 * 这是本项目唯一读取 process.env 的地方；内核本身保持纯净。
 */
export function configFromEnv(env = process.env) {
  return {
    kernel: {
      dataDir: path.resolve(rootDir, env.ANIMUS_DATA_DIR || 'data'),
      llm: {
        baseURL: env.LLM_BASE_URL || 'https://api.commandcode.ai/provider/v1',
        apiKey: env.LLM_API_KEY || '',
        model: env.LLM_MODEL || 'deepseek/deepseek-v4.1-flash',
        temperature: num(env.LLM_TEMPERATURE, 0.85),
        maxTokens: num(env.LLM_MAX_TOKENS, 1600),
        timeoutMs: num(env.LLM_TIMEOUT_MS, 120_000),
        contextWindowFallback: num(env.ANIMUS_CONTEXT_WINDOW_FALLBACK, 1_000_000),
      },
      memory: {
        maxEpisodes: num(env.ANIMUS_MAX_EPISODES, 500),
        recallLimit: num(env.ANIMUS_RECALL_LIMIT, 5),
      },
      session: {
        maxMessages: num(env.ANIMUS_SESSION_MESSAGES, 40),
        maxSessions: num(env.ANIMUS_MAX_SESSIONS, 100),
      },
      reflection: bool(env.ANIMUS_REFLECTION, true),
    },
    server: {
      host: env.ANIMUS_HOST || '127.0.0.1',
      port: num(env.ANIMUS_PORT, 50040),
    },
    publicDir: path.join(rootDir, 'public'),
    rootDir,
  };
}
