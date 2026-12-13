// Animus Kernel 公共类型
// 这是嵌入方唯一需要了解的契约：只依赖这些类型，不依赖 src/ 下的结构。

export interface LLMOptions {
  baseURL?: string;
  apiKey?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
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

export interface MemoryEpisode {
  id: string;
  ts: number;
  sessionId: string | null;
  user: string;
  assistant: string;
  summary: string;
  keywords: string[];
  salience: number;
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
  updatedAt: number;
}

export interface SessionMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  ts: number;
  reasoning?: string;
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
      model: string;
      recalled: Array<Pick<MemoryEpisode, 'id' | 'summary' | 'ts'> & { score?: number }>;
    }
  | { type: 'reasoning'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'state'; state: StateSnapshot }
  | {
      type: 'done';
      usage: Record<string, unknown> | null;
      finishReason: string | null;
      model: string;
      content: string;
    }
  | { type: 'memory'; memory: MemoryEpisode; memoryCount: number };

export interface ChatParams {
  sessionId?: string;
  message: string;
  signal?: AbortSignal;
  onEvent?: (event: KernelEvent) => void;
  reflect?: boolean;
}

export interface ChatResult {
  sessionId: string;
  content: string;
  reasoning: string;
  usage: Record<string, unknown> | null;
  finishReason: string | null;
  model: string;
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
  model: string;
  baseURL: string;
  providerHost: string;
  hasKey: boolean;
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

export interface SystemPromptContext {
  identity: Required<Identity>;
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
  llmClient?: LLMClientLike;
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
  recall(query: string, limit?: number): MemoryEpisode[];
  remove(id: string): boolean;
  clear(): void;
  flush(): void;
}

export declare class SelfState {
  constructor(options?: { dir?: string; clock?: () => number });
  snapshot(): StateSnapshot;
  observe(userText: string, assistantText: string): StateSnapshot;
  save(): void;
}

export declare class SessionStore {
  constructor(options?: SessionOptions & { dir?: string; clock?: () => number });
  get(id: string): Session | undefined;
  ensure(id?: string): Session;
  append(session: Session, role: SessionMessage['role'], content: string, extra?: Partial<SessionMessage>): void;
  reset(id: string): Session | null;
  delete(id: string): boolean;
  list(): SessionSummary[];
  flush(): void;
}

export declare class AnimusKernel {
  constructor(options?: KernelOptions);
  readonly identity: Required<Identity>;
  readonly llm: LLMClientLike;
  readonly memory: MemoryStore;
  readonly state: SelfState;
  readonly sessions: SessionStore;
  readonly dataDir: string;
  health(): KernelHealth;
  chat(params: ChatParams): Promise<ChatResult>;
  remember(episode?: Partial<MemoryEpisode> & { summary: string }): MemoryEpisode;
  recall(query: string, limit?: number): MemoryEpisode[];
  verify(): Promise<VerifyResult>;
  flush(): void;
  close(): void;
}

export declare function createKernel(options?: KernelOptions): AnimusKernel;
export declare function buildSystemPrompt(context: SystemPromptContext): string;
export declare function tokenize(text: string): string[];
export declare function overlapScore(queryTokens: string[], text: string): number;
export declare function moodFrom(state: Pick<StateSnapshot, 'curiosity' | 'energy' | 'warmth'>): string;
export declare const MOODS: string[];
export declare const KERNEL_VERSION: string;
export declare const DEFAULT_OPTIONS: {
  dataDir: string;
  llm: Required<LLMOptions>;
  memory: Required<MemoryOptions>;
  session: Required<SessionOptions>;
  reflection: boolean;
};
export declare const DEFAULT_IDENTITY: Required<Identity>;
export declare function resolveOptions(options?: KernelOptions): KernelOptions & { dataDir: string };
