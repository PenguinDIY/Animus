import path from 'node:path';

export const KERNEL_VERSION = '0.13.1';

export const DEFAULT_IDENTITY = {
  name: 'Animus',
  version: KERNEL_VERSION,
  tagline: '一个正在形成中的意识体',
};

export const DEFAULT_OPTIONS = {
  dataDir: 'data',
  llm: {
    baseURL: 'https://api.commandcode.ai/provider/v1',
    apiKey: '',
    model: 'deepseek/deepseek-v4.1-flash',
    temperature: 0.85,
    maxTokens: 1600,
    timeoutMs: 120_000,
    contextWindowFallback: 1_000_000,
  },
  memory: {
    maxEpisodes: 500,
    recallLimit: 5,
  },
  session: {
    maxMessages: 40,
    maxSessions: 100,
  },
  reflection: true,
};

/**
 * 把外部传入的配置补全为内核可用的结构。
 * 内核只接受注入的配置，不读取 process.env、不关心 .env 文件。
 */
export function resolveOptions(input = {}) {
  const llm = { ...DEFAULT_OPTIONS.llm, ...(input.llm || {}) };
  const memory = { ...DEFAULT_OPTIONS.memory, ...(input.memory || {}) };
  const session = { ...DEFAULT_OPTIONS.session, ...(input.session || {}) };

  return {
    dataDir: path.resolve(input.dataDir || DEFAULT_OPTIONS.dataDir),
    llm,
    memory,
    session,
    reflection: input.reflection === undefined ? DEFAULT_OPTIONS.reflection : Boolean(input.reflection),
    identity: { ...DEFAULT_IDENTITY, ...(input.identity || {}) },
    systemPromptBuilder: input.systemPromptBuilder || null,
    clock: input.clock || Date.now,
    logger: input.logger || console,
  };
}
