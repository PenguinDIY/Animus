import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 极简 .env 读取器：不覆盖已存在的进程环境变量，
 * 免得容器/CI 注入的配置被本地文件盖掉。
 */
function loadEnvFile(file) {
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

loadEnvFile(path.join(rootDir, '.env'));

const num = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const baseURL = (process.env.LLM_BASE_URL || 'https://api.commandcode.ai/provider/v1').replace(/\/+$/, '');

export const config = {
  rootDir,
  host: process.env.ANIMUS_HOST || '127.0.0.1',
  port: num(process.env.ANIMUS_PORT, 7788),
  dataDir: path.resolve(rootDir, process.env.ANIMUS_DATA_DIR || 'data'),
  publicDir: path.join(rootDir, 'public'),
  llm: {
    baseURL,
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || 'deepseek/deepseek-v4.1-flash',
    temperature: num(process.env.LLM_TEMPERATURE, 0.85),
    maxTokens: num(process.env.LLM_MAX_TOKENS, 1600),
    timeoutMs: num(process.env.LLM_TIMEOUT_MS, 120_000),
  },
  memory: {
    maxEpisodes: num(process.env.ANIMUS_MAX_EPISODES, 500),
    recallLimit: num(process.env.ANIMUS_RECALL_LIMIT, 5),
  },
  reflection: (process.env.ANIMUS_REFLECTION || 'on').toLowerCase() !== 'off',
  session: {
    maxMessages: num(process.env.ANIMUS_SESSION_MESSAGES, 40),
    maxSessions: num(process.env.ANIMUS_MAX_SESSIONS, 100),
  },
};

/** 供 UI / health 使用的安全摘要，绝不包含密钥。 */
export function safeSummary() {
  let host = 'invalid';
  try {
    host = new URL(config.llm.baseURL).host;
  } catch {
    /* ignore */
  }
  return {
    providerHost: host,
    baseURL: config.llm.baseURL,
    model: config.llm.model,
    hasKey: Boolean(config.llm.apiKey),
    reflection: config.reflection,
    host: config.host,
    port: config.port,
  };
}
