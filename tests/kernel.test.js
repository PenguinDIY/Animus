import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel, KernelError } from '../src/kernel/index.js';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'animus-kernel-'));

class FakeLLM {
  constructor() {
    this.model = 'fake-model';
    this.baseURL = 'http://fake.local/v1';
    this.hasKey = true;
    this.seenMessages = [];
  }

  async stream(messages, options = {}) {
    this.seenMessages.push(messages);
    await new Promise((resolve) => setTimeout(resolve, 25));
    options.onReasoning?.('先想一下。');
    options.onContent?.('你好，');
    options.onContent?.('我是内核。');
    return {
      content: '你好，我是内核。',
      reasoning: '先想一下。',
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 40 },
      },
      finishReason: 'stop',
      model: this.model,
    };
  }

  async complete() {
    return {
      content: '{"summary":"用户与内核打了招呼","keywords":["问候","内核"],"salience":0.6}',
      reasoning: '',
      usage: { total_tokens: 8 },
      model: this.model,
    };
  }
}

class SleepLLM extends FakeLLM {
  constructor({ fail = false } = {}) {
    super();
    this.fail = fail;
  }

  async complete() {
    if (this.fail) throw new Error('模型暂时不可用');
    return {
      content: '### 身份与来历\n\nAnimus 是一个以连续性为自我的意识体。\n\n### 与用户的关系\n\n用户喜欢在深夜讨论意识问题。',
      reasoning: '',
      usage: { total_tokens: 20 },
      model: this.model,
    };
  }
}

test('内核 chat 返回完整结果并按顺序推送事件', async () => {
  const dir = tempDir();
  const llm = new FakeLLM();
  const kernel = createKernel({ dataDir: dir, llmClient: llm });
  const events = [];

  const result = await kernel.chat({
    message: '你好',
    onEvent: (event) => events.push(event.type),
  });

  assert.deepEqual(events, ['meta', 'reasoning', 'delta', 'delta', 'state', 'done', 'memory']);
  assert.equal(result.content, '你好，我是内核。');
  assert.equal(result.reasoning, '先想一下。');
  assert.equal(result.sessionId.length > 0, true);
  assert.equal(result.state.turns, 1);
  assert.equal(result.memory.summary, '用户与内核打了招呼');
  assert.equal(kernel.memory.size, 1);

  const session = kernel.sessions.get(result.sessionId);
  assert.equal(session.messages.length, 2);
  assert.equal(session.messages[1].content, '你好，我是内核。');
  kernel.close();
});

test('记忆与状态在重建内核后仍然存在', async () => {
  const dir = tempDir();
  const first = createKernel({ dataDir: dir, llmClient: new FakeLLM() });
  const result = await first.chat({ message: '记住这次见面' });
  first.close();

  const second = createKernel({ dataDir: dir, llmClient: new FakeLLM() });
  assert.equal(second.memory.size, 1);
  assert.equal(second.state.snapshot().turns, 1);
  assert.ok(second.sessions.get(result.sessionId));
  const recalled = second.recall('见面');
  assert.ok(recalled.length >= 1);
  second.close();
});

test('可注入自定义人格提示词，内核不依赖 HTTP 或环境变量', async () => {
  const llm = new FakeLLM();
  const kernel = createKernel({
    dataDir: tempDir(),
    llmClient: llm,
    identity: { name: 'TestMind', tagline: '测试意识体' },
    systemPromptBuilder: ({ identity }) => `你是 ${identity.name}，一个测试用内核。`,
  });

  await kernel.chat({ message: '你好' });
  const system = llm.seenMessages[0][0];
  assert.equal(system.role, 'system');
  assert.match(system.content, /TestMind/);
  assert.equal(kernel.health().name, 'TestMind');
  kernel.close();
});

test('手动写入记忆与空消息校验', async () => {
  const kernel = createKernel({ dataDir: tempDir(), llmClient: new FakeLLM(), reflection: false });

  const episode = kernel.remember({
    summary: '用户希望内核保持诚实',
    keywords: ['诚实'],
    salience: 0.8,
  });
  assert.equal(episode.summary, '用户希望内核保持诚实');
  assert.equal(kernel.memory.size, 1);

  await assert.rejects(kernel.chat({ message: '   ' }), (err) => err instanceof KernelError && err.status === 400);
  assert.throws(() => kernel.remember({ summary: '' }), KernelError);

  kernel.close();
  await assert.rejects(kernel.chat({ message: '还在吗' }), (err) => err.status === 409);
});

test('人格修改后下一轮系统提示词与健康信息同步更新', async () => {
  const llm = new FakeLLM();
  const dir = tempDir();
  const kernel = createKernel({ dataDir: dir, llmClient: llm, reflection: false });

  await kernel.chat({ message: '你好' });
  assert.match(llm.seenMessages.at(-1)[0].content, /你是 Animus/);

  const persona = kernel.updatePersona({
    name: 'Mira',
    tagline: '一个守夜的人',
    description: '你在夜里保持清醒，也不假装自己无所不知。',
    principles: ['只说实话', '会承认不知道'],
    style: ['句子很短'],
  });
  assert.equal(persona.name, 'Mira');
  assert.equal(kernel.health().name, 'Mira');
  assert.equal(kernel.health().tagline, '一个守夜的人');

  await kernel.chat({ message: '再说一次' });
  const system = llm.seenMessages.at(-1)[0].content;
  assert.match(system, /你是 Mira/);
  assert.match(system, /只说实话/);
  assert.match(system, /句子很短/);
  assert.ok(fs.existsSync(path.join(dir, 'personas', 'default', 'persona.json')));
  kernel.close();

  const reloaded = createKernel({ dataDir: dir, llmClient: new FakeLLM(), reflection: false });
  assert.equal(reloaded.persona.get().name, 'Mira');
  reloaded.close();
});

test('sleep 只保留最近 10 条记忆，较早的记忆写成记忆文件', async () => {
  const dir = tempDir();
  const kernel = createKernel({ dataDir: dir, llmClient: new SleepLLM(), reflection: false });
  for (let i = 0; i < 12; i += 1) {
    kernel.remember({ summary: `第 ${i + 1} 条记忆`, ts: Date.now() - (12 - i) * 60_000 });
  }

  const result = await kernel.sleep();
  assert.equal(result.retained, 10);
  assert.equal(result.archived, 2);
  assert.equal(result.memoryCount, 10);
  assert.equal(result.state.energy, 1);
  assert.equal(result.state.sleeps, 1);
  assert.ok(result.archiveFile);
  assert.match(result.archiveName, /^sleep-.*\.md$/);
  assert.equal(result.warning, null);
  assert.equal(kernel.memory.size, 10);

  const archivePath = path.join(dir, 'personas', 'default', result.archiveFile);
  assert.ok(fs.existsSync(archivePath));
  const archive = fs.readFileSync(archivePath, 'utf8');
  assert.match(archive, /Animus 睡眠记忆/);
  assert.match(archive, /遗忘曲线/);
  assert.match(archive, /留存率/);
  assert.match(archive, /\d+%/);
  assert.match(archive, /Identity|身份与来历|整理后的记忆/);

  const second = await kernel.sleep();
  assert.equal(second.retained, 10);
  assert.equal(second.archived, 0);
  assert.equal(second.archiveFile, null);
  assert.equal(second.state.sleeps, 2);
  kernel.close();
});

test('记忆文件整理失败时回退为摘要列表，仍保留最近 10 条', async () => {
  const dir = tempDir();
  const kernel = createKernel({ dataDir: dir, llmClient: new SleepLLM({ fail: true }), reflection: false });
  for (let i = 0; i < 12; i += 1) {
    kernel.remember({ summary: `待归档记忆 ${i + 1}`, ts: Date.now() - (12 - i) * 60_000 });
  }

  const result = await kernel.sleep();
  assert.equal(result.retained, 10);
  assert.equal(result.archived, 2);
  assert.equal(result.memoryCount, 10);
  assert.match(result.warning, /摘要|整理失败/);
  assert.ok(result.archiveFile);
  assert.ok(fs.existsSync(path.join(dir, 'personas', 'default', result.archiveFile)));
  kernel.close();
});

test('restore 清空记忆、会话与状态，但保留人格和厂商', () => {
  const dir = tempDir();
  const kernel = createKernel({ dataDir: dir, llmClient: new FakeLLM(), reflection: false });
  kernel.remember({ summary: '这条记忆会被清除' });
  const session = kernel.sessions.ensure();
  kernel.sessions.append(session, 'user', '一段会被清除的对话');
  kernel.updatePersona({ name: '保留的名字', tagline: '保留的标语' });

  const result = kernel.restore();
  assert.equal(result.cleared.memories, 1);
  assert.equal(result.cleared.sessions, 1);
  assert.equal(kernel.memory.size, 0);
  assert.equal(kernel.sessions.list().length, 0);
  assert.equal(result.state.turns, 0);
  assert.equal(result.state.energy, 0.7);
  assert.equal(result.state.sleeps, 0);
  assert.equal(kernel.health().name, '保留的名字');
  assert.equal(kernel.health().memories, 0);
  assert.equal(kernel.providers.list().length, 1);
  kernel.close();

  const reloaded = createKernel({ dataDir: dir, llmClient: new FakeLLM(), reflection: false });
  assert.equal(reloaded.memory.size, 0);
  assert.equal(reloaded.sessions.list().length, 0);
  assert.equal(reloaded.persona.get().name, '保留的名字');
  assert.equal(reloaded.providers.list().length, 1);
  reloaded.close();
});

test('chat 记录回复耗时与上下文使用比例，stats 可聚合', async () => {
  const kernel = createKernel({
    dataDir: tempDir(),
    llm: {
      baseURL: 'https://a.example/v1',
      apiKey: 'key-a',
      model: 'model-a',
      contextWindow: 10_000,
    },
    llmClient: new FakeLLM(),
    reflection: false,
  });

  const result = await kernel.chat({ message: '你好' });
  assert.ok(Number.isFinite(result.latencyMs));
  assert.equal(result.promptTokens, 100);
  assert.equal(result.contextWindow, 10_000);
  assert.equal(result.contextWindowSource, 'model');
  assert.equal(result.contextEstimated, false);
  assert.equal(result.contextRatio, 0.01);
  assert.equal(result.cachedTokens, 40);
  assert.equal(result.cacheHitRate, 0.4);
  assert.equal(result.completionTokens, 20);
  assert.ok(result.tps > 0);
  assert.equal(
    result.contextBreakdown.system +
      result.contextBreakdown.memory +
      result.contextBreakdown.runtime +
      result.contextBreakdown.tools +
      result.contextBreakdown.conversation +
      result.contextBreakdown.other,
    result.promptTokens,
  );

  const session = kernel.sessions.get(result.sessionId);
  const last = session.messages.at(-1);
  assert.equal(last.latencyMs, result.latencyMs);
  assert.equal(last.contextRatio, 0.01);
  assert.equal(last.usage.total_tokens, 120);

  const stats = kernel.stats();
  assert.equal(stats.totals.turns, 1);
  assert.equal(stats.totals.totalTokens, 120);
  assert.equal(stats.sessions, 1);
  assert.equal(stats.context.ratio, 0.01);
  assert.equal(stats.recent.length, 1);
  assert.equal(stats.perSession[0].avgLatencyMs, result.latencyMs);

  const legacy = kernel.contextInfo({
    contextWindow: 128_000,
    contextWindowSource: 'fallback',
    promptTokens: 1000,
  });
  assert.equal(legacy.contextWindow, 1_000_000);
  assert.equal(legacy.contextRatio, 0.001);

  const configured = kernel.contextInfo({
    contextWindow: 32_000,
    contextWindowSource: 'model',
    promptTokens: 1000,
  });
  assert.equal(configured.contextWindow, 32_000);
  assert.equal(configured.contextRatio, 1000 / 32_000);
  kernel.close();
});

test('关闭内核会落盘待写入的数据', async () => {
  const dir = tempDir();
  const kernel = createKernel({ dataDir: dir, llmClient: new FakeLLM() });
  kernel.remember({ summary: '关掉之前也要记住' });
  kernel.close();

  assert.ok(fs.existsSync(path.join(dir, 'personas', 'default', 'memories.json')));
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'personas', 'default', 'memories.json'), 'utf8'));
  assert.equal(raw.episodes.length, 1);
});

test('运行时可切换厂商与模型，并可单次覆盖', async () => {
  const record = [];
  const clientFactory = (config) => ({
    model: config.model,
    baseURL: config.baseURL,
    hasKey: Boolean(config.apiKey),
    async stream(messages, options = {}) {
      record.push(config.model);
      options.onContent?.(`来自 ${config.model}`);
      return {
        content: `来自 ${config.model}`,
        reasoning: '',
        usage: null,
        finishReason: 'stop',
        model: config.model,
      };
    },
    async complete() {
      return { content: '{"summary":"ok","keywords":[],"salience":0.5}', usage: null, model: config.model };
    },
  });

  const kernel = createKernel({
    dataDir: tempDir(),
    llm: { baseURL: 'https://a.example/v1', apiKey: 'key-a', model: 'model-a' },
    clientFactory,
    reflection: false,
  });
  kernel.providers.create({
    id: 'b-provider',
    name: '厂商 B',
    baseURL: 'https://b.example/v1',
    apiKey: 'key-b',
    models: [{ id: 'model-b' }],
  });

  kernel.setDefaultModel('b-provider', 'model-b');
  assert.equal(kernel.health().provider, 'b-provider');
  assert.equal(kernel.health().model, 'model-b');

  const viaDefault = await kernel.chat({ message: '你好' });
  assert.equal(viaDefault.content, '来自 model-b');
  assert.equal(viaDefault.providerId, 'b-provider');

  const viaOverride = await kernel.chat({ message: '换回来', providerId: 'default', modelId: 'model-a' });
  assert.equal(viaOverride.content, '来自 model-a');
  assert.deepEqual(record, ['model-b', 'model-a']);
  kernel.close();
});

test('推理强度写入客户端配置，Provider ID 变更会迁移会话引用', async () => {
  const configs = [];
  const clientFactory = (config) => {
    configs.push(config);
    return {
      model: config.model,
      baseURL: config.baseURL,
      hasKey: true,
      async stream(messages, options = {}) {
        options.onContent?.('好');
        return { content: '好', reasoning: '', usage: null, finishReason: 'stop', model: config.model };
      },
      async complete() {
        return { content: '{"summary":"ok","keywords":[],"salience":0.5}', usage: null, model: config.model };
      },
    };
  };

  const kernel = createKernel({
    dataDir: tempDir(),
    llm: { baseURL: 'https://a.example/v1', apiKey: 'key-a', model: 'model-a' },
    clientFactory,
    reflection: false,
  });
  kernel.providers.create({
    id: 'reasoner',
    name: '推理厂商',
    baseURL: 'https://r.example/v1',
    apiKey: 'key-r',
    models: [{ id: 'r-model', reasoningEfforts: { off: null, low: 'low', high: 'high' } }],
  });
  kernel.setDefaultModel('reasoner', 'r-model', 'high');

  const result = await kernel.chat({ message: '你好' });
  assert.equal(result.reasoningEffort, 'high');
  assert.equal(configs.at(-1).reasoningEffort, 'high');
  assert.equal(configs.at(-1).api, 'openai-completions');

  kernel.updateProvider('reasoner', { newId: 'reasoner-renamed' });
  assert.equal(kernel.health().provider, 'reasoner-renamed');
  const session = kernel.sessions.get(result.sessionId);
  assert.ok(session.messages.every((message) => !message.providerId || message.providerId === 'reasoner-renamed'));
  kernel.close();
});

