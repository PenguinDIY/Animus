import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AvatarStreamFilter,
  buildAvatarPrompt,
  createKernel,
  mergeAvatarControls,
  normalizeAvatarControl,
  parseAvatarBlocks,
  resolveAvatarPolicy,
} from '../src/kernel/index.js';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'animus-avatar-'));

function feed(chunks, capabilities) {
  const filter = new AvatarStreamFilter(capabilities);
  const events = [];
  const directives = [];
  let text = '';
  for (const chunk of chunks) {
    const result = filter.push(chunk);
    events.push(...result.events);
    directives.push(...result.directives);
    text += result.text;
  }
  const tail = filter.end();
  events.push(...tail.events);
  directives.push(...tail.directives);
  text += tail.text;
  return { text, directives, events };
}

const charChunks = (text) => [...text];

test('normalizeAvatarControl 清洗语音字段、夹紧速度并按音色白名单过滤', () => {
  const caps = { voices: ['test_voice'] };
  assert.deepEqual(
    normalizeAvatarControl({ speech: { text: '  你好  ', voice: ' test_voice ', speed: 5 } }, caps),
    { speech: { text: '你好', voice: 'test_voice', speed: 2 } },
  );
  assert.deepEqual(
    normalizeAvatarControl({ speech: { text: '低', voice: 'missing', speed: 0.1 } }, caps),
    { speech: { text: '低', speed: 0.5 } },
  );
  assert.deepEqual(
    normalizeAvatarControl({ speech: { text: '无限制', voice: 'any_voice', speed: 1.25 } }),
    { speech: { text: '无限制', voice: 'any_voice', speed: 1.25 } },
  );
  // 提供的 voices 为空数组时，任何音色都不接受；只声明了非法音色时 speech 整个省略。
  assert.equal(normalizeAvatarControl({ speech: { voice: 'test_voice' } }, { voices: [] }), null);
  // 文本空白、速度非数字等字段不会保留；全部字段被丢弃时没有指令。
  assert.equal(normalizeAvatarControl({ speech: { text: '   ', speed: 'fast' } }, caps), null);
  assert.deepEqual(normalizeAvatarControl({ speech: { text: 'x', speed: 'fast' } }), {
    speech: { text: 'x' },
  });
  assert.deepEqual(normalizeAvatarControl({ speech: { speed: Number.NaN } }), null);
  assert.deepEqual(normalizeAvatarControl({ speech: { speed: Infinity, text: 'x' } }), {
    speech: { text: 'x' },
  });
});

test('normalizeAvatarControl 校验动作白名单、type、去重并限制为 4 个', () => {
  const caps = {
    actions: [
      { name: 'smile', type: 'expression', description: '开心微笑' },
      { name: 'wave', type: 'motion', description: '挥手' },
      'nod',
    ],
  };
  const raw = {
    actions: [
      { type: 'expression', name: 'smile' },
      { type: 'motion', name: 'smile' }, // smile 只允许 expression
      { type: 'expression', name: 'wave' }, // wave 只允许 motion
      { type: 'motion', name: 'wave' },
      { type: 'expression', name: 'nod' }, // 字符串能力项按名称匹配任意合法 type
      { type: 'expression', name: 'smile' }, // 重复
      { type: 'gesture', name: 'smile' }, // 非法 type
      { type: 'motion', name: 'unknown' }, // 不在白名单
    ],
  };
  assert.deepEqual(normalizeAvatarControl(raw, caps), {
    actions: [
      { type: 'expression', name: 'smile' },
      { type: 'motion', name: 'wave' },
      { type: 'expression', name: 'nod' },
    ],
  });

  // 能力 actions 为空数组时，一个动作都不允许。
  assert.equal(normalizeAvatarControl(raw, { actions: [] }), null);

  const many = {
    actions: Array.from({ length: 7 }, (_, index) => ({
      type: index % 2 ? 'expression' : 'motion',
      name: `action_${index}`,
    })),
  };
  const limited = normalizeAvatarControl(many);
  assert.deepEqual(
    limited.actions.map((action) => action.name),
    ['action_0', 'action_1', 'action_2', 'action_3'],
  );

  const deduped = normalizeAvatarControl({
    actions: [
      { type: 'motion', name: 'wave' },
      { type: 'motion', name: 'wave' },
      { type: 'expression', name: 'wave' },
    ],
  });
  assert.deepEqual(deduped.actions, [
    { type: 'motion', name: 'wave' },
    { type: 'expression', name: 'wave' },
  ]);

  // 空块、空数组、空字符串都不是有效指令。
  assert.equal(normalizeAvatarControl({}), null);
  assert.equal(normalizeAvatarControl({ actions: [] }), null);
  assert.equal(normalizeAvatarControl({ actions: [{ type: 'expression', name: '  ' }] }), null);
});

test('normalizeAvatarControl 支持带 Markdown 代码围栏的 JSON 字符串，并拒绝非法内容', () => {
  assert.deepEqual(
    normalizeAvatarControl('```json\n{"actions":[{"type":"expression","name":"smile"}]}\n```'),
    { actions: [{ type: 'expression', name: 'smile' }] },
  );
  assert.deepEqual(normalizeAvatarControl('```\n{"speech":{"text":"你好"}}\n```'), {
    speech: { text: '你好' },
  });
  assert.deepEqual(normalizeAvatarControl('  {"speech":{"text":"你好"}}  '), {
    speech: { text: '你好' },
  });
  assert.equal(normalizeAvatarControl('not json'), null);
  assert.equal(normalizeAvatarControl('[]'), null);
  assert.equal(normalizeAvatarControl('null'), null);
  assert.equal(normalizeAvatarControl(''), null);
  assert.equal(normalizeAvatarControl(undefined), null);
});

test('流式过滤器：块可位于开头/中间/结尾，跨 chunk 也不泄漏标签与 JSON', () => {
  const raw =
    '开头<avatar>{"speech":{"text":"朗读"},"actions":[{"type":"expression","name":"smile"}]}</avatar>' +
    '中间<avatar>{"actions":[{"type":"motion","name":"wave"}]}</avatar>结尾';
  const caps = {
    actions: [
      { name: 'smile', type: 'expression' },
      { name: 'wave', type: 'motion' },
    ],
  };
  const expectedDirectives = [
    { speech: { text: '朗读' }, actions: [{ type: 'expression', name: 'smile' }] },
    { actions: [{ type: 'motion', name: 'wave' }] },
  ];

  for (const result of [feed([raw], caps), feed(charChunks(raw), caps)]) {
    assert.equal(result.text, '开头中间结尾');
    assert.deepEqual(result.directives, expectedDirectives);
    assert.equal(
      result.events
        .filter((event) => event.type === 'text')
        .map((event) => event.text)
        .join(''),
      '开头中间结尾',
    );
    assert.ok(
      result.events
        .filter((event) => event.type === 'text')
        .every((event) => !event.text.includes('<avatar>') && !event.text.includes('speech')),
    );
    assert.equal(result.events.filter((event) => event.type === 'avatar').length, 2);
    assert.ok(
      result.events.every(
        (event) => event.type === 'text' || (event.type === 'avatar' && event.actions),
      ),
    );
  }

  const start = feed(charChunks('<avatar>{"speech":{"text":"你好"}}</avatar>正文'), {});
  assert.equal(start.text, '正文');
  assert.deepEqual(start.directives, [{ speech: { text: '你好' } }]);

  const end = feed(charChunks('正文<avatar>{"speech":{"text":"你好"}}</avatar>'), {});
  assert.equal(end.text, '正文');
  assert.deepEqual(end.directives, [{ speech: { text: '你好' } }]);

  // 标签在 chunk 边界被切断，且 chunk 末尾恰好是 <avatar> 的前缀。
  const split = feed(['文本<ava', 'tar>{"speech":{"te', 'xt":"跨块"}}', '</avatar>之后'], {});
  assert.equal(split.text, '文本之后');
  assert.deepEqual(split.directives, [{ speech: { text: '跨块' } }]);
});

test('流式过滤器：fenced JSON 可解析，malformed / unclosed 块被移除且不产生指令', () => {
  const fenced = parseAvatarBlocks(
    'A<avatar>```json\n{"speech":{"text":"围栏"}}\n```</avatar>B',
  );
  assert.equal(fenced.text, 'AB');
  assert.deepEqual(fenced.directives, [{ speech: { text: '围栏' } }]);

  const malformed = feed(['前<avatar>{bad json}</avatar>后'], {});
  assert.equal(malformed.text, '前后');
  assert.deepEqual(malformed.directives, []);
  assert.ok(!malformed.text.includes('{'));

  const unclosed = feed(['前<avatar>{"speech":{"text":"没有闭合"'], {});
  assert.equal(unclosed.text, '前');
  assert.deepEqual(unclosed.directives, []);

  const mixed = feed(
    ['前<avatar>{"speech":{"text":"有效"}}</avatar>中<avatar>{"speech":{"text":"未闭合"'],
    {},
  );
  assert.equal(mixed.text, '前中');
  assert.deepEqual(mixed.directives, [{ speech: { text: '有效' } }]);

  const notClosedTag = feed(['前<avatar>没有 JSON 也没有闭合标签'], {});
  assert.equal(notClosedTag.text, '前');

  // 未闭合块不会把尾部残留当作正文，块后面的内容已不存在；这里再确认完整块后的正文正常保留。
  const afterComplete = feed(
    ['前<avatar>{"speech":{"text":"有效"}}</avatar>中<avatar>{"actions":[{"type":"motion","name":"wave"}],'],
    {},
  );
  assert.equal(afterComplete.text, '前中');
  assert.equal(afterComplete.directives.length, 1);

  assert.deepEqual(parseAvatarBlocks('前<avatar>{"x":1}后'), { text: '前', directives: [] });

  // 块外孤立的闭合标签与结尾处被截断的标签前缀也不会泄漏。
  const stray = feed(['前</avatar>后<ava'], {});
  assert.equal(stray.text, '前后');
  assert.deepEqual(stray.directives, []);
});

test('mergeAvatarControls 合并语音（后者覆盖）并拼接去重、限量动作', () => {
  const merged = mergeAvatarControls([
    { speech: { text: '第一', speed: 1.2 }, actions: [{ type: 'expression', name: 'smile' }] },
    {
      speech: { text: '第二', voice: 'v' },
      actions: [
        { type: 'expression', name: 'smile' },
        { type: 'motion', name: 'wave' },
        { type: 'expression', name: 'nod' },
        { type: 'motion', name: 'bow' },
      ],
    },
    { actions: [{ type: 'motion', name: 'jump' }, { type: 'expression', name: 'nod' }] },
  ]);
  assert.deepEqual(merged, {
    speech: { text: '第二', speed: 1.2, voice: 'v' },
    actions: [
      { type: 'expression', name: 'smile' },
      { type: 'motion', name: 'wave' },
      { type: 'expression', name: 'nod' },
      { type: 'motion', name: 'bow' },
    ],
  });
  assert.equal(mergeAvatarControls([]), null);
  assert.equal(mergeAvatarControls(undefined), null);
});

test('buildAvatarPrompt 列出能力并说明隐藏、音色、动作与可省略', () => {
  const prompt = buildAvatarPrompt({
    actions: [
      { name: 'smile', type: 'expression', description: '开心微笑' },
      'wave',
    ],
    voices: ['test_voice'],
  });
  assert.match(prompt, /<avatar>/);
  assert.match(prompt, /隐藏/);
  assert.match(prompt, /TTS/);
  assert.match(prompt, /smile/);
  assert.match(prompt, /expression/);
  assert.match(prompt, /开心微笑/);
  assert.match(prompt, /wave/);
  assert.match(prompt, /test_voice/);
  assert.match(prompt, /可以完全省略/);
  assert.match(prompt, /格式示例/);

  // avatar: true / {} 仍然说明格式，但不限制动作与音色。
  assert.match(buildAvatarPrompt(true), /未限定/);
  assert.match(buildAvatarPrompt({}), /未限定/);
  const empty = buildAvatarPrompt({ actions: [], voices: [] });
  assert.match(empty, /当前没有可用动作/);
  assert.match(empty, /当前没有可用音色/);

  assert.equal(resolveAvatarPolicy(true).active, true);
  assert.equal(resolveAvatarPolicy({}).active, true);
  assert.equal(resolveAvatarPolicy(undefined).active, false);
  assert.equal(resolveAvatarPolicy(null).active, false);
  assert.equal(resolveAvatarPolicy(false).active, false);
});

class AvatarLLM {
  constructor(raw, { chunkSize = 5, emit = true } = {}) {
    this.model = 'avatar-model';
    this.baseURL = 'http://fake.local/v1';
    this.hasKey = true;
    this.raw = raw;
    this.chunkSize = chunkSize;
    this.emit = emit;
    this.seenMessages = [];
  }

  async stream(messages, options = {}) {
    this.seenMessages.push(messages);
    if (this.emit) {
      for (let index = 0; index < this.raw.length; index += this.chunkSize) {
        options.onContent?.(this.raw.slice(index, index + this.chunkSize));
      }
    }
    return {
      content: this.raw,
      reasoning: '',
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
      finishReason: 'stop',
      model: this.model,
    };
  }

  async complete() {
    return {
      content: '{"summary":"avatar 测试记忆","keywords":["avatar"],"salience":0.5}',
      reasoning: '',
      usage: { total_tokens: 5 },
      model: this.model,
    };
  }
}

test('kernel.chat 集成：净化 delta/content/done/会话，并发出逐块 avatar 事件', async () => {
  const raw =
    '好的。<avatar>{"speech":{"text":"第一句","voice":"test_voice","speed":1.5},"actions":[{"type":"expression","name":"smile"}]}</avatar>' +
    '中间<avatar>{"speech":{"text":"第二句"},"actions":[{"type":"expression","name":"smile"},{"type":"motion","name":"wave"}]}</avatar>结束';
  const capabilities = {
    actions: [
      { name: 'smile', type: 'expression', description: '开心微笑' },
      { name: 'wave', type: 'motion', description: '挥手' },
    ],
    voices: ['test_voice'],
  };
  const llm = new AvatarLLM(raw);

  const kernel = createKernel({ dataDir: tempDir(), llmClient: llm });
  const events = [];
  const result = await kernel.chat({
    message: '和我打个招呼',
    avatar: capabilities,
    onEvent: (event) => events.push(event),
  });

  const clean = '好的。中间结束';
  const merged = {
    speech: { text: '第二句', voice: 'test_voice', speed: 1.5 },
    actions: [
      { type: 'expression', name: 'smile' },
      { type: 'motion', name: 'wave' },
    ],
  };

  assert.equal(result.content, clean);
  assert.deepEqual(result.avatar, merged);

  const deltaText = events
    .filter((event) => event.type === 'delta')
    .map((event) => event.text)
    .join('');
  assert.equal(deltaText, clean);
  assert.ok(
    events
      .filter((event) => event.type === 'delta')
      .every((event) => !/<avatar>|<\/avatar>|"speech"/.test(event.text)),
  );

  const avatarEvents = events.filter((event) => event.type === 'avatar');
  assert.deepEqual(avatarEvents, [
    {
      type: 'avatar',
      speech: { text: '第一句', voice: 'test_voice', speed: 1.5 },
      actions: [{ type: 'expression', name: 'smile' }],
    },
    {
      type: 'avatar',
      speech: { text: '第二句' },
      actions: [
        { type: 'expression', name: 'smile' },
        { type: 'motion', name: 'wave' },
      ],
    },
  ]);

  const done = events.find((event) => event.type === 'done');
  assert.equal(done.content, clean);
  assert.deepEqual(done.avatar, merged);

  const types = events.map((event) => event.type);
  assert.equal(types[0], 'meta');
  assert.equal(types.at(-1), 'memory');
  assert.ok(types.indexOf('avatar') > 0);
  assert.ok(types.indexOf('avatar') < types.indexOf('state'));
  assert.ok(types.indexOf('state') < types.indexOf('done'));

  const session = kernel.sessions.get(result.sessionId);
  const assistant = session.messages.at(-1);
  assert.equal(assistant.role, 'assistant');
  assert.equal(assistant.content, clean);
  assert.deepEqual(assistant.avatar, merged);
  assert.ok(session.messages.every((message) => !String(message.content).includes('<avatar>')));

  // 记忆反思与状态观察都使用干净正文。
  assert.equal(result.memory.assistant, clean);
  assert.equal(result.state.lastThought, clean);
  assert.equal(kernel.memory.recent(1)[0].assistant, clean);

  const sent = llm.seenMessages.at(-1);
  const system = sent.find((message) => message.role === 'system');
  const user = sent.at(-1);
  assert.doesNotMatch(system.content, /<avatar>/);
  assert.match(user.content, /<avatar>/);
  assert.match(user.content, /隐藏/);
  assert.match(user.content, /开心微笑/);
  assert.match(user.content, /test_voice/);

  kernel.close();
});

test('kernel.chat 不传 avatar 且没有控制块时保持原行为，avatar 为 null', async () => {
  const llm = new AvatarLLM('普通回复');
  const kernel = createKernel({ dataDir: tempDir(), llmClient: llm, reflection: false });
  const events = [];
  const result = await kernel.chat({ message: '你好', onEvent: (event) => events.push(event) });

  assert.equal(result.content, '普通回复');
  assert.equal(result.avatar, null);
  assert.equal(events.find((event) => event.type === 'done').avatar, null);
  assert.ok(!events.some((event) => event.type === 'avatar'));
  assert.equal(
    events
      .filter((event) => event.type === 'delta')
      .map((event) => event.text)
      .join(''),
    '普通回复',
  );

  const sent = llm.seenMessages.at(-1);
  assert.doesNotMatch(sent.find((message) => message.role === 'system').content, /<avatar>/);
  assert.doesNotMatch(sent.at(-1).content, /<avatar>/);
  kernel.close();
});

test('kernel.chat 在 avatar 为 true 或 {} 时仍注入格式说明（运行时，而非稳定 system prompt）', async () => {
  const llm = new AvatarLLM('你好');
  const kernel = createKernel({ dataDir: tempDir(), llmClient: llm, reflection: false });

  await kernel.chat({ message: '一', avatar: true });
  let sent = llm.seenMessages.at(-1);
  assert.match(sent.at(-1).content, /<avatar>/);
  assert.match(sent.at(-1).content, /可以完全省略/);
  assert.doesNotMatch(sent.find((message) => message.role === 'system').content, /<avatar>/);

  await kernel.chat({ message: '二', avatar: {} });
  sent = llm.seenMessages.at(-1);
  assert.match(sent.at(-1).content, /<avatar>/);
  assert.match(sent.at(-1).content, /未限定/);
  assert.doesNotMatch(sent.find((message) => message.role === 'system').content, /<avatar>/);
  kernel.close();
});

test('客户端不触发 onContent 时，内核仍从 result.content 提取干净正文与指令', async () => {
  const raw = '正常<avatar>{"speech":{"text":"离线"}}</avatar>文本';
  const llm = new AvatarLLM(raw, { emit: false });
  const kernel = createKernel({ dataDir: tempDir(), llmClient: llm, reflection: false });
  const events = [];
  const result = await kernel.chat({ message: '你好', onEvent: (event) => events.push(event) });

  assert.equal(result.content, '正常文本');
  assert.deepEqual(result.avatar, { speech: { text: '离线' }, actions: [] });
  const done = events.find((event) => event.type === 'done');
  assert.equal(done.content, '正常文本');
  assert.deepEqual(done.avatar, { speech: { text: '离线' }, actions: [] });
  assert.equal(events.filter((event) => event.type === 'avatar').length, 1);
  // 这种客户端原本就不会有 delta，保持原有行为。
  assert.equal(events.filter((event) => event.type === 'delta').length, 0);
  kernel.close();
});

test('kernel.chat 对未闭合块不泄漏原始 JSON，也不生成 avatar 或会话元数据', async () => {
  const raw = '可见<avatar>{"speech":{"text":"不会出现"';
  const llm = new AvatarLLM(raw);
  const kernel = createKernel({ dataDir: tempDir(), llmClient: llm, reflection: false });
  const events = [];
  const result = await kernel.chat({ message: '你好', onEvent: (event) => events.push(event) });

  assert.equal(result.content, '可见');
  assert.equal(result.avatar, null);
  assert.equal(events.find((event) => event.type === 'done').content, '可见');
  assert.ok(
    events
      .filter((event) => event.type === 'delta')
      .every((event) => !/avatar|speech|不会出现/.test(event.text)),
  );
  const session = kernel.sessions.get(result.sessionId);
  assert.equal(session.messages.at(-1).content, '可见');
  assert.equal(session.messages.at(-1).avatar, undefined);
  kernel.close();
});

const timeline = { timeline: true, voices: ['warm'], actions: [{ type: 'motion', name: 'wave' }] };
const timelineBlock = (segments) => `<avatar>${JSON.stringify({ segments })}</avatar>`;

test('时间线严格按需启用，逐段过滤能力与去重，不切分段内标点', () => {
  const wave = timeline.actions[0];
  const raw = { segments: [
    { text: ' 你好。欢迎！ ', voice: 'warm', speed: 3, actions: [wave, wave, { ...wave, type: 'expression' }] },
    { text: '再见。', voice: 'unknown', speed: 'slow', actions: [wave] },
  ] };
  for (const legacy of [true, {}, { timeline: 'true' }, { timeline: false }]) {
    assert.equal(normalizeAvatarControl(raw, legacy), null);
    assert.doesNotMatch(buildAvatarPrompt(legacy), /segments/);
  }
  assert.deepEqual(normalizeAvatarControl(raw, timeline), { segments: [
    { text: '你好。欢迎！', voice: 'warm', speed: 2, actions: [wave] },
    { text: '再见。', actions: [wave] },
  ] });
  const audioOnly = { timeline: true, actions: [], voices: [] };
  assert.match(buildAvatarPrompt(audioOnly), /照常生成 segments/);
  assert.deepEqual(normalizeAvatarControl({ segments: [raw.segments[1]] }, audioOnly), { segments: [{ text: '再见。' }] });
});

test('时间线允许标点差异，缺句、坏段及超限时丢弃整条计划，保留全文和旧控制', () => {
  const english = timelineBlock([{ text: 'Hello, ' }, { text: 'world! Good' }, { text: 'morning.' }]);
  assert.equal(parseAvatarBlocks(english, timeline).text, 'Hello, world! Good morning.');
  const line = { text: '你好。' };
  const raw = timelineBlock([line]);
  assert.equal(parseAvatarBlocks('你 好！' + raw, timeline).directives.length, 1);
  const legacy = '<avatar>{"speech":{"speed":1}}</avatar>';
  for (const extra of ['', timelineBlock([{ text: ' ' }]), timelineBlock([{ text: 42 }]), '<avatar>{bad}</avatar>']) {
    const text = extra ? '你好。' : '你好。下一句。';
    assert.deepEqual(parseAvatarBlocks(text + raw + extra + legacy, timeline), {
      text, directives: [{ speech: { speed: 1 } }],
    });
  }
  const full = Array(32).fill(line);
  assert.equal(mergeAvatarControls([{ segments: full }]).segments.length, 32);
  assert.equal(mergeAvatarControls([{ segments: full }, { segments: [line] }]), null);
  for (const block of [timelineBlock([...full, line]), timelineBlock(full) + raw]) {
    assert.deepEqual(parseAvatarBlocks(block, timeline), { text: line.text.repeat(33), directives: [] });
  }
});

test('仅返回 content 的模型恢复台词；缺句不发布部分时间线，正文不可恢复时显式报错', async (t) => {
  const llm = new AvatarLLM(timelineBlock([{ text: '你好。' }]), { emit: false });
  const kernel = createKernel({ dataDir: tempDir(), llmClient: llm, reflection: false });
  t.after(() => kernel.close());
  const events = [];
  const chat = () => kernel.chat({ message: '测试', avatar: timeline, onEvent: (event) => events.push(event) });
  const reply = await chat();
  assert.equal(reply.content, '你好。');
  assert.deepEqual(reply.avatar.segments, [{ text: '你好。' }]);
  assert.equal(events.find((event) => event.type === 'delta').text, reply.content);
  llm.raw = '你好。还有一句。' + llm.raw;
  events.length = 0;
  assert.equal((await chat()).avatar, null);
  assert.ok(!events.some((event) => event.type === 'avatar'));
  llm.raw = timelineBlock([{ text: '不能只读半句' }, {}]);
  await assert.rejects(chat(), /未提供可用正文/);
});
