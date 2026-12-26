// Animus Kernel 公共类型
// 这是嵌入方唯一需要了解的契约：只依赖这些类型，不依赖 src/ 下的结构。

export interface LLMOptions {
  baseURL?: string;
  apiKey?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  /** 模型未配置上下文窗口时，用于统计的默认窗口 */
  contextWindowFallback?: number;
}

export interface MemoryOptions {
  maxEpisodes?: number;
  recallLimit?: number;
}

export interface SessionOptions {
  maxMessages?: number;
  maxSessions?: number;
}

export interface Identity {
  name?: string;
  version?: string;
  tagline?: string;
}

export interface Persona {
  version?: number;
  name: string;
  tagline: string;
  description: string;
  principles: string[];
  boundaries: string[];
  style: string[];
}

export interface PersonaPreset {
  id: string;
  name: string;
  tagline: string;
  createdAt: number;
  updatedAt: number;
}

export interface BuiltinPersona extends Persona {
  id: string;
}

export interface PersonasSnapshot {
  active: string;
  presets: PersonaPreset[];
  persona: Persona;
  state: StateSnapshot;
  memoryCount: number;
  sessionCount: number;
}

export interface MemoryEpisode {
  id: string;
  ts: number;
  sessionId: string | null;
  user: string;
  assistant: string;
  summary: string;
  keywords: string[];
  salience: number;
  /** episode = 普通对话记忆，core = 睡眠整理出的核心记忆 */
  kind?: 'episode' | 'core';
  consolidatedAt?: number | null;
  sourceIds?: string[];
  /** 稳定性（天），越大衰减越慢 */
  strength?: number;
  lastAccessAt?: number;
  accessCount?: number;
  /** 艾宾浩斯式留存率，0–1；由读取时计算 */
  retention?: number;
  /** 仅 recall() 结果会带相关性分数 */
  score?: number;
}

export interface StateSnapshot {
  version: number;
  bornAt: number;
  turns: number;
  curiosity: number;
  energy: number;
  warmth: number;
  mood: string;
  lastThought: string;
  sleeps: number;
  lastSleepAt: number | null;
  lastSleepNote: string;
  updatedAt: number;
}

export interface ContextBreakdown {
  system: number;
  memory: number;
  runtime: number;
  tools: number;
  conversation: number;
  other: number;
}

export type AvatarActionType = 'expression' | 'motion';

/** 能力对象里的动作声明；为了健壮性也允许直接传动作名字符串。 */
export interface AvatarActionCapability {
  name: string;
  type?: AvatarActionType;
  description?: string;
}

/** 调用方通过 kernel.chat({ avatar }) / POST /api/chat 的 avatar 字段传入。 */
export interface AvatarCapabilities {
  /** 仅 true 开启语义时间线。 */
  timeline?: boolean;
  /** 提供该数组时只允许其中的动作；不提供则不限制动作名。可含 { name, type, description } 或纯字符串。 */
  actions?: Array<AvatarActionCapability | string>;
  /** 提供该数组时只允许其中的音色；不提供则不限制音色名。 */
  voices?: string[];
}

export interface AvatarSpeech {
  /** 非空朗读文本；空字符串会被丢弃 */
  text?: string;
  /** 清理后的音色名；不在 voices 中（若提供）时会被丢弃 */
  voice?: string;
  /** 0.5–2.0，越界会被夹紧 */
  speed?: number;
}

export interface AvatarAction {
  type: AvatarActionType;
  name: string;
}

export interface AvatarSegment extends AvatarSpeech {
  text: string;
  actions?: AvatarAction[];
}

/** 单个 <avatar> 块归一化后的控制指令。 */
export interface AvatarControl {
  segments?: AvatarSegment[];
  speech?: AvatarSpeech;
  actions?: AvatarAction[];
}

/** 多个控制块合并后的最终指令；actions 始终存在（最多 4 个，已去重）。 */
export interface AvatarDirective {
  segments?: AvatarSegment[];
  speech?: AvatarSpeech;
  actions: AvatarAction[];
}

/** avatar 能力解析后的内部策略（供 buildAvatarPrompt / 过滤器使用）。 */
export interface AvatarPolicy {
  timeline?: boolean;
  active: boolean;
  /** null 表示未限制；空数组表示一个都不允许 */
  actions: Array<{ name: string; type: string | null; description: string }> | null;
  voices: string[] | null;
}

export type AvatarFilterEvent =
  | { type: 'text'; text: string }
  | ({ type: 'avatar' } & AvatarControl);

export interface AvatarFilterResult {
  /** 本次过滤后可以显示的正文 */
  text: string;
  /** 本次解析出的控制指令 */
  directives: AvatarControl[];
  /** 按出现顺序混合的文本与控制事件 */
  events: AvatarFilterEvent[];
}

export interface SessionMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  ts: number;
  reasoning?: string;
  avatar?: AvatarDirective;
  providerId?: string | null;
  modelId?: string | null;
  reasoningEffort?: string | null;
  startedAt?: number;
  finishedAt?: number;
  latencyMs?: number;
  usage?: Record<string, unknown> | null;
  promptTokens?: number;
  contextWindow?: number | null;
  contextWindowSource?: 'model' | 'fallback' | null;
  contextEstimated?: boolean;
  contextRatio?: number | null;
  cachedTokens?: number | null;
  cacheHitRate?: number | null;
  completionTokens?: number | null;
  tps?: number | null;
  contextBreakdown?: ContextBreakdown | null;
}

export interface Session {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: SessionMessage[];
}

export interface SessionSummary {
  id: string;
  title: string;
  updatedAt: number;
  messages: number;
}

export interface ProviderModel {
  id: string;
  name: string;
  contextWindow: number | null;
  maxTokens: number | null;
  /** 例如 { off: null, low: "low", high: "high" }；null 表示未声明推理强度 */
  reasoningEfforts: Record<string, string | null> | null;
}

export interface Provider {
  id: string;
  name: string;
  baseURL: string;
  apiKey: string;
  api: string;
  models: ProviderModel[];
  createdAt: number;
  updatedAt: number;
}

/** 对外暴露的厂商描述：绝不包含 apiKey。 */
export interface PublicProvider extends Omit<Provider, 'apiKey'> {
  hasKey: boolean;
  keyPreview: string;
}

export interface ProviderDefault {
  providerId: string;
  modelId: string;
  reasoningEffort?: string;
}

export interface ProviderInput {
  id?: string;
  name: string;
  baseURL: string;
  apiKey?: string;
  api?: string;
  models: Array<Partial<ProviderModel> & { id: string }>;
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface StreamHandlers {
  onReasoning?: (text: string) => void;
  onContent?: (text: string) => void;
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface StreamResult {
  content: string;
  reasoning: string;
  finishReason: string | null;
  usage: Record<string, unknown> | null;
  model: string;
}

export interface CompleteResult {
  content: string;
  reasoning: string;
  usage: Record<string, unknown> | null;
  model: string;
}

/** 内核只要求模型客户端具备这两个方法，方便替换提供方或注入测试替身。 */
export interface LLMClientLike {
  model: string;
  baseURL: string;
  hasKey?: boolean;
  providerHost?: string;
  stream(messages: ChatMessage[], options?: StreamHandlers): Promise<StreamResult>;
  complete(messages: ChatMessage[], options?: Omit<StreamHandlers, 'onReasoning' | 'onContent'>): Promise<CompleteResult>;
}

export type KernelEvent =
  | {
      type: 'meta';
      sessionId: string;
      providerId: string;
      providerName: string;
      modelId: string;
      model: string;
      reasoningEffort: string | null;
      recalled: Array<Pick<MemoryEpisode, 'id' | 'summary' | 'ts'> & { score?: number }>;
    }
  | { type: 'reasoning'; text: string }
  | { type: 'delta'; text: string }
  | ({ type: 'avatar' } & AvatarControl)
  | { type: 'state'; state: StateSnapshot }
  | {
      type: 'done';
      usage: Record<string, unknown> | null;
      finishReason: string | null;
      model: string;
      content: string;
      avatar: AvatarDirective | null;
      startedAt: number;
      finishedAt: number;
      latencyMs: number;
      promptTokens: number;
      contextWindow: number | null;
      contextWindowSource: 'model' | 'fallback' | null;
      contextEstimated: boolean;
      contextRatio: number | null;
      cachedTokens: number | null;
      cacheHitRate: number | null;
      completionTokens: number;
      tps: number | null;
      contextBreakdown: ContextBreakdown;
    }
  | { type: 'memory'; memory: MemoryEpisode; memoryCount: number };

export interface ChatParams {
  sessionId?: string;
  message: string;
  signal?: AbortSignal;
  onEvent?: (event: KernelEvent) => void;
  reflect?: boolean;
  /** 仅覆盖本轮使用的厂商，不改变全局默认 */
  providerId?: string;
  modelId?: string;
  reasoningEffort?: string;
  /** 传入能力对象启用虚拟形象控制块；true 等同空对象（不限制动作与音色） */
  avatar?: AvatarCapabilities | true;
}

export interface ChatResult {
  sessionId: string;
  providerId: string;
  modelId: string;
  reasoningEffort: string | null;
  content: string;
  avatar: AvatarDirective | null;
  reasoning: string;
  usage: Record<string, unknown> | null;
  finishReason: string | null;
  model: string;
  startedAt: number;
  finishedAt: number;
  latencyMs: number;
  promptTokens: number;
  contextWindow: number | null;
  contextWindowSource: 'model' | 'fallback' | null;
  contextEstimated: boolean;
  contextRatio: number | null;
  cachedTokens: number | null;
  cacheHitRate: number | null;
  completionTokens: number | null;
  tps: number | null;
  contextBreakdown: ContextBreakdown | null;
  state: StateSnapshot;
  memory: MemoryEpisode | null;
  recalled: MemoryEpisode[];
}

export interface KernelHealth {
  ok: true;
  name: string;
  version: string;
  tagline: string;
  uptimeSec: number;
  provider: string | null;
  providerName: string;
  personaId: string;
  model: string;
  reasoningEffort: string | null;
  baseURL: string;
  providerHost: string;
  hasKey: boolean;
  providers: number;
  reflection: boolean;
  memories: number;
  turns: number;
}

export interface VerifyResult {
  ok: true;
  latencyMs: number;
  text: string;
  usage: Record<string, unknown> | null;
  model: string;
}

export interface SleepResult {
  ok: true;
  sleptAt: number;
  durationMs: number;
  /** 睡眠后保留的活跃记忆数量（最多 10） */
  retained: number;
  /** 写入记忆文件的较早记忆数量 */
  archived: number;
  archiveFile: string | null;
  archiveName: string | null;
  note: string;
  state: StateSnapshot;
  memoryCount: number;
  memories: Array<{ summary: string; ts: number; retention: number }>;
  warning: string | null;
}

export interface RestoreResult {
  ok: true;
  cleared: { memories: number; sessions: number; archives: number };
  state: StateSnapshot;
  memoryCount: number;
}

export interface TurnStat {
  sessionId: string;
  title: string;
  ts: number;
  startedAt: number | null;
  latencyMs: number | null;
  tokens: number | null;
  promptTokens: number | null;
  contextWindow: number | null;
  contextWindowSource: 'model' | 'fallback' | null;
  contextEstimated: boolean;
  contextRatio: number | null;
  cachedTokens: number | null;
  cacheHitRate: number | null;
  completionTokens: number | null;
  tps: number | null;
  contextBreakdown: ContextBreakdown | null;
}

export interface SessionStat {
  id: string;
  title: string;
  updatedAt: number;
  messages: number;
  turns: number;
  totalTokens: number;
  avgLatencyMs: number | null;
  lastLatencyMs: number | null;
  lastPromptTokens: number | null;
  contextWindow: number | null;
  contextWindowSource: 'model' | 'fallback' | null;
  contextEstimated: boolean;
  contextRatio: number | null;
  lastCacheHitRate: number | null;
  lastTps: number | null;
  lastAt: number | null;
}

export interface StatsSnapshot {
  personaId: string;
  sessions: number;
  totals: {
    messages: number;
    turns: number;
    totalTokens: number;
    avgLatencyMs: number | null;
    lastLatencyMs: number | null;
  };
  context: {
    promptTokens: number | null;
    window: number | null;
    source: 'model' | 'fallback' | null;
    estimated: boolean;
    ratio: number | null;
  };
  perSession: SessionStat[];
  recent: TurnStat[];
}

export interface SystemPromptContext {
  identity: Required<Identity>;
  persona?: Persona;
  state: StateSnapshot;
  memories: MemoryEpisode[];
  session: Session;
}

export interface KernelOptions {
  dataDir?: string;
  llm?: LLMOptions;
  memory?: MemoryOptions;
  session?: SessionOptions;
  reflection?: boolean;
  identity?: Identity;
  systemPromptBuilder?: (context: SystemPromptContext) => string;
  /** 所有厂商共用一个客户端，主要用于测试 */
  llmClient?: LLMClientLike;
  /** 按厂商配置创建客户端 */
  clientFactory?: (config: LLMOptions & { model: string; api?: string; reasoningEffort?: string | null }) => LLMClientLike;
  clock?: () => number;
  logger?: Partial<Console>;
}

export declare class LLMError extends Error {
  status: number;
  body: string;
  constructor(message: string, options?: { status?: number; body?: string });
}

export declare class KernelError extends Error {
  status: number;
  constructor(message: string, status?: number);
}

export declare class LLMClient implements LLMClientLike {
  constructor(options?: LLMOptions & { fetch?: typeof fetch });
  baseURL: string;
  apiKey: string;
  model: string;
  readonly endpoint: string;
  readonly hasKey: boolean;
  readonly providerHost: string;
  stream(messages: ChatMessage[], options?: StreamHandlers): Promise<StreamResult>;
  complete(messages: ChatMessage[], options?: Omit<StreamHandlers, 'onReasoning' | 'onContent'>): Promise<CompleteResult>;
}

export declare class MemoryStore {
  constructor(options?: MemoryOptions & { dir?: string; clock?: () => number });
  readonly size: number;
  add(episode?: Partial<MemoryEpisode> & { summary: string }): MemoryEpisode;
  all(): MemoryEpisode[];
  recent(limit?: number): MemoryEpisode[];
  newestFirst(): MemoryEpisode[];
  recall(query: string, limit?: number): MemoryEpisode[];
  unconsolidated(limit?: number): MemoryEpisode[];
  markConsolidated(ids: string[], at?: number): number;
  rehearse(ids: string[], options?: { factor?: number; maxStrength?: number }): number;
  strengthen(ids: string[], options?: { factor?: number; maxStrength?: number }): number;
  remove(id: string): boolean;
  removeMany(ids: string[]): number;
  clear(): void;
  flush(): void;
}

export declare class SelfState {
  constructor(options?: { dir?: string; clock?: () => number });
  snapshot(): StateSnapshot;
  observe(userText: string, assistantText: string): StateSnapshot;
  rest(options?: { note?: string }): StateSnapshot;
  reset(): StateSnapshot;
  save(): void;
}

export declare class SessionStore {
  constructor(options?: SessionOptions & { dir?: string; clock?: () => number });
  get(id: string): Session | undefined;
  ensure(id?: string): Session;
  append(session: Session, role: SessionMessage['role'], content: string, extra?: Partial<SessionMessage>): void;
  reset(id: string): Session | null;
  delete(id: string): boolean;
  clear(): number;
  list(): SessionSummary[];
  flush(): void;
}

export declare class ProviderStore {
  constructor(options?: { dir?: string; seed?: LLMOptions; clock?: () => number });
  readonly rawDefault: ProviderDefault | null;
  list(): Provider[];
  get(id: string): Provider | undefined;
  create(input: ProviderInput): Provider;
  update(id: string, patch: Partial<ProviderInput> & { newId?: string; clearApiKey?: boolean }): Provider;
  remove(id: string): void;
  setDefault(providerId: string, modelId: string): ProviderDefault;
  resolve(options?: { providerId?: string; modelId?: string }): { provider: Provider; model: ProviderModel } | null;
  discoverModels(options: { baseURL?: string; apiKey?: string }): Promise<Array<{ id: string; name: string }>>;
  flush(): void;
}

export declare class ProviderError extends Error {
  status: number;
  constructor(message: string, status?: number);
}

export declare class PersonaError extends Error {
  status: number;
  constructor(message: string, status?: number);
}

export declare class PersonaStore {
  constructor(options?: { dir?: string; seed?: Identity });
  get(): Persona;
  update(patch?: Partial<Persona>): Persona;
  reset(): Persona;
}

export declare class PersonaPresetStore {
  constructor(options?: { dataDir?: string; seed?: Identity; clock?: () => number });
  activeId(): string | null;
  activeDir(): string;
  dirFor(id: string): string;
  list(): PersonaPreset[];
  get(id: string): PersonaPreset | undefined;
  allocateId(name: string): string;
  create(input: { id?: string; name: string; tagline?: string }): PersonaPreset;
  updateMeta(id: string, patch: { name?: string; tagline?: string }): void;
  switch(id: string): PersonaPreset;
  remove(id: string): PersonaPreset | undefined;
}

export declare class PersonaPresetError extends Error {
  status: number;
  constructor(message: string, status?: number);
}

export declare function normalizePersona(input?: Partial<Persona>): Persona;
export declare const DEFAULT_PERSONA: Persona;
export declare const BUILTIN_PERSONAS: BuiltinPersona[];

export declare function publicProvider(provider: Provider): PublicProvider;
export declare function maskKey(key: string): string;
export declare const PROVIDER_PROTOCOLS: string[];

export declare function createProtocolClient(
  config: LLMOptions & { api?: string; model: string; reasoningEffort?: string | null },
): LLMClientLike;

export declare function retentionOf(episode: MemoryEpisode, now?: number): number;

export declare function summarizeMemoriesForArchive(params: {
  llm: LLMClientLike;
  name: string;
  memories: MemoryEpisode[];
}): Promise<string>;

export declare function fallbackArchiveBody(memories: MemoryEpisode[]): string;

export declare function writeSleepArchive(params: {
  dir: string;
  at: number;
  memories: MemoryEpisode[];
  retainedCount: number;
  body: string;
  note: string;
}): { file: string; relative: string; name: string; size: number } | null;

export declare function listArchives(dataDir: string): Array<{ name: string; size: number; mtime: number }>;
export declare function readArchive(dataDir: string, name: string): string | null;
export declare function clearArchives(dataDir: string): number;
export declare function memoryDir(dataDir: string): string;

export declare class AnimusKernel {
  constructor(options?: KernelOptions);
  readonly identity: Required<Identity>;
  readonly persona: PersonaStore;
  readonly presets: PersonaPresetStore;
  readonly activePersonaId: string;
  readonly archiveDir: string;
  readonly llm: LLMClientLike | null;
  readonly memory: MemoryStore;
  readonly state: SelfState;
  readonly sessions: SessionStore;
  readonly providers: ProviderStore;
  readonly dataDir: string;
  health(): KernelHealth;
  contextInfo(message?: Partial<SessionMessage>): {
    contextWindow: number | null;
    contextWindowSource: 'model' | 'fallback' | null;
    contextRatio: number | null;
  };
  chat(params: ChatParams): Promise<ChatResult>;
  remember(episode?: Partial<MemoryEpisode> & { summary: string }): MemoryEpisode;
  recall(query: string, limit?: number): MemoryEpisode[];
  setDefaultModel(providerId: string, modelId: string, reasoningEffort?: string): ProviderDefault;
  updatePersona(patch?: Partial<Persona>): Persona;
  resetPersona(): Persona;
  listPersonas(): { presets: PersonaPreset[]; active: string };
  switchPersona(id: string): PersonasSnapshot;
  createPersona(input?: Partial<Persona> & { name?: string; cloneCurrent?: boolean }): PersonasSnapshot;
  deletePersona(id: string): PersonasSnapshot;
  importBuiltinPersonas(): {
    installed: string[];
    skipped: string[];
    presets: PersonaPreset[];
    active: string;
  };
  sleep(): Promise<SleepResult>;
  restore(): RestoreResult;
  stats(): StatsSnapshot;
  updateProvider(id: string, patch: Partial<ProviderInput> & { newId?: string; clearApiKey?: boolean }): Provider;
  testModel(params: {
    providerId?: string;
    baseURL?: string;
    apiKey?: string;
    api?: string;
    modelId?: string;
  }): Promise<VerifyResult>;
  discoverModels(params: {
    providerId?: string;
    baseURL?: string;
    apiKey?: string;
  }): Promise<Array<{ id: string; name: string }>>;
  verify(): Promise<VerifyResult>;
  flush(): void;
  close(): void;
}

export declare function createKernel(options?: KernelOptions): AnimusKernel;
export declare function buildSystemPrompt(context: SystemPromptContext): string;
export declare function buildStableSystemPrompt(context?: {
  identity?: Identity;
  persona?: Persona;
}): string;
export declare function buildRuntimeContext(context: {
  state: StateSnapshot;
  memories?: MemoryEpisode[];
  session?: Pick<Session, 'title'>;
}): string;
export declare function tokenize(text: string): string[];
export declare function estimateTokens(text: string): number;
export declare function estimateMessagesTokens(messages: ChatMessage[]): number;
export declare function overlapScore(queryTokens: string[], text: string): number;
export declare function moodFrom(state: Pick<StateSnapshot, 'curiosity' | 'energy' | 'warmth'>): string;
export declare const MOODS: string[];
export declare const KERNEL_VERSION: string;

export declare const AVATAR_OPEN_TAG: string;
export declare const AVATAR_CLOSE_TAG: string;
export declare const MAX_AVATAR_ACTIONS: number;
/** 归一化并校验单个控制块；格式非法或没有可用字段时返回 null。 */
export declare function normalizeAvatarControl(
  raw: unknown,
  options?: AvatarCapabilities | true,
): AvatarControl | null;
export declare function resolveAvatarPolicy(avatar?: AvatarCapabilities | true | null): AvatarPolicy;
/** 合并多个控制块：speech 字段后者覆盖前者，actions 去重并最多保留 4 个。 */
export declare function mergeAvatarControls(directives?: AvatarControl[]): AvatarDirective | null;
export declare function buildAvatarPrompt(
  capabilities?: AvatarCapabilities | true | null,
  policy?: AvatarPolicy,
): string;
export declare function stripCodeFences(text: string): string;
export declare function parseAvatarBlocks(
  text: string,
  capabilities?: AvatarCapabilities | true | null,
): { text: string; directives: AvatarControl[] };
export declare function stripAvatarBlocks(
  text: string,
  capabilities?: AvatarCapabilities | true | null,
): string;

export declare class AvatarStreamFilter {
  constructor(capabilities?: AvatarCapabilities | true | null);
  push(chunk: string): AvatarFilterResult;
  end(): AvatarFilterResult;
  finalizeTimeline(text: string, directives: AvatarControl[]): { content: string; directives: AvatarControl[] };
}

export declare function createAvatarStreamFilter(
  capabilities?: AvatarCapabilities | true | null,
): AvatarStreamFilter;
export declare const createAvatarFilter: typeof createAvatarStreamFilter;
export declare const DEFAULT_OPTIONS: {
  dataDir: string;
  llm: Required<LLMOptions>;
  memory: Required<MemoryOptions>;
  session: Required<SessionOptions>;
  reflection: boolean;
};
export declare const DEFAULT_IDENTITY: Required<Identity>;
export declare function resolveOptions(options?: KernelOptions): KernelOptions & { dataDir: string };
