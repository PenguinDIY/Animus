/**
 * 虚拟形象（avatar）回复格式的解析与流式过滤。
 *
 * 模型可以在正文里输出一个或多个 `<avatar>...</avatar>` 控制块：
 *   <avatar>{"speech":{"text":"朗读文本","voice":"音色名","speed":1.0},"actions":[{"type":"expression","name":"smile"}]}</avatar>
 *
 * 控制块对用户隐藏，只把块外文字当作正文。这里只做格式与能力校验，不依赖 HTTP / UI。
 */

export const AVATAR_OPEN_TAG = '<avatar>';
export const AVATAR_CLOSE_TAG = '</avatar>';
export const MAX_AVATAR_ACTIONS = 4;

const AVATAR_ACTION_TYPES = ['expression', 'motion'];
const AVATAR_SPEED_MIN = 0.5;
const AVATAR_SPEED_MAX = 2.0;

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const cleanString = (value) => (typeof value === 'string' ? value.trim() : '');

/** 去掉包在整段 JSON 外面的可选 Markdown 代码围栏（``` 或 ```json）。 */
export function stripCodeFences(text) {
  let source = String(text ?? '').trim();
  if (!source.startsWith('```')) return source;
  const match = source.match(/^```[ \t]*(?:[A-Za-z0-9_+.-]+)?[ \t]*\r?\n?([\s\S]*?)\r?\n?```$/);
  if (!match) return source;
  source = match[1].trim();
  return source;
}

function normalizeActionCapabilities(actions) {
  if (!Array.isArray(actions)) return null;
  const list = [];
  for (const entry of actions) {
    if (typeof entry === 'string') {
      const name = cleanString(entry);
      if (name) list.push({ name, type: null, description: '' });
      continue;
    }
    if (!isPlainObject(entry)) continue;
    const name = cleanString(entry.name);
    if (!name) continue;
    const rawType = cleanString(entry.type);
    const description = cleanString(entry.description);
    // 未声明 type 的动作名只按 name 匹配；声明了非法 type 的则永远不会匹配。
    list.push({ name, type: rawType || null, description });
  }
  return list;
}

function normalizeVoiceCapabilities(voices) {
  if (!Array.isArray(voices)) return null;
  const list = [];
  for (const voice of voices) {
    const clean = cleanString(voice);
    if (clean && !list.includes(clean)) list.push(clean);
  }
  return list;
}

/**
 * 把调用方传入的 avatar 能力对象解析成内部策略。
 * `actions === null` / `voices === null` 表示未提供该数组（不限制）；空数组表示“一个都不允许”。
 * 返回的 active 表示是否要求内核启用 avatar 提示词与过滤能力。
 */
export function resolveAvatarPolicy(avatar) {
  if (avatar === true) return { active: true, actions: null, voices: null };
  if (!isPlainObject(avatar)) return { active: false, actions: null, voices: null };
  return {
    active: true,
    actions: Array.isArray(avatar.actions) ? normalizeActionCapabilities(avatar.actions) : null,
    voices: Array.isArray(avatar.voices) ? normalizeVoiceCapabilities(avatar.voices) : null,
  };
}

function parseRawControl(raw) {
  if (typeof raw === 'string') {
    const stripped = stripCodeFences(raw);
    if (!stripped) return null;
    try {
      return JSON.parse(stripped);
    } catch {
      return null;
    }
  }
  return raw;
}

function normalizeWithPolicy(raw, policy) {
  const data = parseRawControl(raw);
  if (!isPlainObject(data)) return null;

  let speech;
  if (isPlainObject(data.speech)) {
    const candidate = {};
    const text = cleanString(data.speech.text);
    if (text) candidate.text = text;

    let voice = cleanString(data.speech.voice);
    if (voice && policy.voices !== null && !policy.voices.includes(voice)) voice = '';
    if (voice) candidate.voice = voice;

    if (typeof data.speech.speed === 'number' && Number.isFinite(data.speech.speed)) {
      candidate.speed = Math.min(AVATAR_SPEED_MAX, Math.max(AVATAR_SPEED_MIN, data.speech.speed));
    }

    if (Object.keys(candidate).length) speech = candidate;
  }

  const actions = [];
  if (Array.isArray(data.actions)) {
    const seen = new Set();
    for (const entry of data.actions) {
      if (actions.length >= MAX_AVATAR_ACTIONS) break;
      if (!isPlainObject(entry)) continue;

      const type = cleanString(entry.type);
      if (!AVATAR_ACTION_TYPES.includes(type)) continue;

      const name = cleanString(entry.name);
      if (!name) continue;

      if (policy.actions !== null) {
        const allowed = policy.actions.some(
          (item) => item.name === name && (!item.type || item.type === type),
        );
        if (!allowed) continue;
      }

      const key = JSON.stringify([type, name]);
      if (seen.has(key)) continue;
      seen.add(key);
      actions.push({ type, name });
    }
  }

  const result = {};
  if (speech) result.speech = speech;
  if (actions.length) result.actions = actions;
  // 没有任何可用的语音或动作字段时，这块不构成控制指令。
  if (!result.speech && !result.actions) return null;
  return result;
}

/**
 * 把一段控制块内容（JSON 字符串、可带 Markdown 围栏，或已解析的对象）
 * 归一化为经过能力校验的控制指令。没有任何可用字段或格式非法时返回 null。
 *
 * @param {unknown} raw
 * @param {{ actions?: Array<object|string>, voices?: string[] } | true} [options]
 * @returns {{ speech?: object, actions?: object[] } | null}
 */
export function normalizeAvatarControl(raw, options = {}) {
  return normalizeWithPolicy(raw, resolveAvatarPolicy(options));
}

/** 合并多个控制块：speech 按字段“后者覆盖前者”，actions 去重后拼接并最多保留 4 个。 */
export function mergeAvatarControls(directives = []) {
  const list = Array.isArray(directives) ? directives : [];
  let seenAny = false;
  let speech = null;
  const actions = [];
  const seen = new Set();

  for (const directive of list) {
    if (!isPlainObject(directive)) continue;
    seenAny = true;

    if (isPlainObject(directive.speech)) {
      speech = { ...(speech || {}), ...directive.speech };
    }

    if (Array.isArray(directive.actions)) {
      for (const action of directive.actions) {
        if (actions.length >= MAX_AVATAR_ACTIONS) break;
        if (!isPlainObject(action)) continue;
        const type = cleanString(action.type);
        const name = cleanString(action.name);
        if (!AVATAR_ACTION_TYPES.includes(type) || !name) continue;
        const key = JSON.stringify([type, name]);
        if (seen.has(key)) continue;
        seen.add(key);
        actions.push({ type, name });
      }
    }
  }

  if (!seenAny) return null;
  const merged = {};
  if (speech && Object.keys(speech).length) merged.speech = speech;
  merged.actions = actions;
  return merged;
}

/** buffer 末尾是 tag 前缀的最长长度（用于跨 chunk 识别 <avatar>）。 */
function suffixPrefixLength(buffer, tag) {
  const max = Math.min(buffer.length, tag.length - 1);
  for (let length = max; length > 0; length -= 1) {
    if (buffer.endsWith(tag.slice(0, length))) return length;
  }
  return 0;
}

/**
 * 流式过滤器。
 *
 * `push(chunk)` 增量返回已经可以确定是正文的文本和完整控制块的指令；
 * `end()` 冲刷缓冲区：未闭合的 `<avatar>` 块会被整体丢弃，不产生指令。
 *
 * 返回结构：
 *   { text, directives, events }
 * - text: 本次返回的所有可见正文（拼接后）
 * - directives: 本次解析出的控制指令
 * - events: 按出现顺序排列的 `{ type: 'text', text }` / `{ type: 'avatar', ...directive }`
 */
export class AvatarStreamFilter {
  constructor(capabilities = {}) {
    this.policy = resolveAvatarPolicy(capabilities);
    this.buffer = '';
    this.inBlock = false;
  }

  _result(events) {
    let text = '';
    const directives = [];
    for (const event of events) {
      if (event.type === 'text') {
        text += event.text;
      } else if (event.type === 'avatar') {
        const { type, ...directive } = event;
        directives.push(directive);
      }
    }
    return { text, directives, events };
  }

  _drain(final) {
    const events = [];
    const pushText = (value) => {
      if (value) events.push({ type: 'text', text: value });
    };

    for (;;) {
      if (!this.inBlock) {
        const openIndex = this.buffer.indexOf(AVATAR_OPEN_TAG);
        const closeIndex = this.buffer.indexOf(AVATAR_CLOSE_TAG);
        if (openIndex !== -1 && (closeIndex === -1 || openIndex < closeIndex)) {
          pushText(this.buffer.slice(0, openIndex));
          this.buffer = this.buffer.slice(openIndex + AVATAR_OPEN_TAG.length);
          this.inBlock = true;
          continue;
        }
        if (closeIndex !== -1) {
          // 块外孤立的 </avatar> 也属于标签残留，直接移除。
          pushText(this.buffer.slice(0, closeIndex));
          this.buffer = this.buffer.slice(closeIndex + AVATAR_CLOSE_TAG.length);
          continue;
        }
        // 暂存可能是 <avatar> / </avatar> 开头的一小段，避免标签被拆到下一个 chunk 后泄漏。
        const held = Math.max(
          suffixPrefixLength(this.buffer, AVATAR_OPEN_TAG),
          suffixPrefixLength(this.buffer, AVATAR_CLOSE_TAG),
        );
        const emitLength = this.buffer.length - held;
        if (final) {
          pushText(this.buffer.slice(0, emitLength));
          this.buffer = '';
          break;
        }
        if (emitLength > 0) {
          pushText(this.buffer.slice(0, emitLength));
          this.buffer = this.buffer.slice(emitLength);
        }
        break;
      }

      const closeIndex = this.buffer.indexOf(AVATAR_CLOSE_TAG);
      if (closeIndex !== -1) {
        const rawBlock = this.buffer.slice(0, closeIndex);
        this.buffer = this.buffer.slice(closeIndex + AVATAR_CLOSE_TAG.length);
        this.inBlock = false;
        const directive = normalizeWithPolicy(rawBlock, this.policy);
        if (directive) events.push({ type: 'avatar', ...directive });
        continue;
      }
      if (final) {
        // 未闭合的块：整段丢弃，不产生指令，也不把原始 JSON 当正文。
        this.buffer = '';
        this.inBlock = false;
        break;
      }
      break;
    }

    return this._result(events);
  }

  push(chunk) {
    this.buffer += String(chunk ?? '');
    return this._drain(false);
  }

  end() {
    return this._drain(true);
  }
}

/** 创建流式过滤器的便捷工厂。 */
export function createAvatarStreamFilter(capabilities = {}) {
  return new AvatarStreamFilter(capabilities);
}

export const createAvatarFilter = createAvatarStreamFilter;

/**
 * 非流式便捷入口：从一整段文本中移除控制块并返回校验后的指令。
 * 未闭合/格式错误的块同样会被移除。
 */
export function parseAvatarBlocks(text, capabilities = {}) {
  const filter = new AvatarStreamFilter(capabilities);
  const first = filter.push(String(text ?? ''));
  const last = filter.end();
  return {
    text: first.text + last.text,
    directives: [...first.directives, ...last.directives],
  };
}

/** 只取移除控制块后的可见正文。 */
export function stripAvatarBlocks(text, capabilities = {}) {
  return parseAvatarBlocks(text, capabilities).text;
}

function formatActionCapability(action) {
  const type = action.type ? `（${action.type}）` : '';
  const description = action.description ? `：${action.description}` : '';
  return `  - ${action.name}${type}${description}`;
}

/** 构建运行时 avatar 提示词（不进入稳定 system prompt，以保护前缀缓存）。 */
export function buildAvatarPrompt(capabilities = {}, policy = resolveAvatarPolicy(capabilities)) {
  const lines = [
    '## 虚拟形象控制（<avatar> 块）',
    '你可以（但不是必须）在正常回复中插入一个或多个 `<avatar>...</avatar>` 控制块，用来控制虚拟形象的动作与语音。',
    '- 控制块对用户是隐藏的：用户看不到块内的内容，TTS 也不会朗读它；只有块外的文字会展示给用户。',
    '- 块内必须是 JSON，可包含可选的 `speech` 与 `actions` 字段。',
    '- 格式示例：',
    '<avatar>{"speech":{"text":"朗读文本","voice":"可选音色","speed":1.0},"actions":[{"type":"expression","name":"smile"},{"type":"motion","name":"wave"}]}</avatar>',
    '- `speech`（可选）：`text` 是可选朗读文本；`voice` 是可选音色名；`speed` 是 0.5 到 2.0 之间的数字。',
    `- \`actions\`（可选）：最多 ${MAX_AVATAR_ACTIONS} 个，按顺序执行；每项必须有 \`type\`（\`expression\` 或 \`motion\`）和 \`name\`，相同 type+name 只保留一次。`,
  ];

  if (policy.actions === null) {
    lines.push('- 可用动作：未限定，可使用任何合理的 expression / motion 动作名。');
  } else if (!policy.actions.length) {
    lines.push('- 可用动作：当前没有可用动作，请不要输出 actions。');
  } else {
    lines.push('- 可用动作（名称、类型与说明）：');
    for (const action of policy.actions) lines.push(formatActionCapability(action));
  }

  if (policy.voices === null) {
    lines.push('- 可用音色：未限定，可使用任何合理的音色名。');
  } else if (!policy.voices.length) {
    lines.push('- 可用音色：当前没有可用音色，请不要输出 voice。');
  } else {
    lines.push(`- 可用音色：${policy.voices.map((voice) => `\`${voice}\``).join('、')}`);
  }

  lines.push('- 你可以完全省略控制块，只在确实需要语音或动作时才输出；不要把控制块本身的内容复述给用户。');
  return lines.join('\n');
}
