# Animus Kernel

> 拉丁语 *animus*：心灵、精神，使事物运动起来的东西。

**一个可嵌入的大模型调用与长期记忆内核。** 它不是一个聊天产品，而是未来完整智能体项目中的一个模块：负责「模型怎么调、记忆怎么存、状态怎么延续」，把人格、规划和工具留给上层。

仓库自带一个 Web 面板和终端脚本，它们只是内核 HTTP API 的测试客户端 —— 用来快速验证链路，不承载任何内核逻辑。

![Animus 界面](docs/chat.png)

<details>
<summary>初次唤醒时的界面</summary>

![Animus 初次见面](docs/landing.png)

</details>

---

## 分层

```
┌────────────────────────────────────────────────┐
│  未来的智能体主循环 / 工具 / 规划 / 多模态输入      │  ← 内核的使用者
├────────────────────────────────────────────────┤
│  适配层：HTTP + SSE  ·  终端 CLI  ·  嵌入示例      │  ← 只做协议转换
├────────────────────────────────────────────────┤
│  内核：LLM 调用  ·  长期记忆  ·  内在状态  ·  会话   │  ← 本项目
└────────────────────────────────────────────────┘
```

设计约束：

- **内核不读 `process.env`、不监听端口、不引用 UI。** 配置由调用方注入。
- 模型客户端是 `LLMClientLike`（`stream` / `complete` 两个方法），可以替换成任意提供方或测试替身。
- 厂商与模型由内核的 `ProviderStore` 管理，运行时可增删改、切换，无需重启。
- 记忆、状态、会话、厂商配置都是普通 JSON 文件，路径可配置，方便挂载到更大的项目。
- 面板只通过公开 HTTP 接口访问内核；删掉面板不影响内核。

## 作为模块使用

```js
import { createKernel } from 'animus'; // 本仓库根导出 src/kernel/index.js

const kernel = createKernel({
  dataDir: './memory',
  llm: {
    baseURL: 'https://api.commandcode.ai/provider/v1',
    apiKey: process.env.LLM_API_KEY,
    model: 'deepseek/deepseek-v4.1-flash',
  },
  reflection: true, // 每轮后自动沉淀长期记忆
});

// 1. 流式对话
const result = await kernel.chat({
  message: '你还记得我们上次聊了什么吗？',
  onEvent(event) {
    if (event.type === 'delta') process.stdout.write(event.text);
    if (event.type === 'memory') console.log('新记忆：', event.memory.summary);
  },
});
console.log(result.state.mood, kernel.memory.size);

// 2. 主动读写记忆
kernel.remember({ summary: '用户希望回答保持简短', salience: 0.8 });
const memories = kernel.recall('回答风格', 3);

// 3. 会话与状态
const sessions = kernel.sessions.list();
const state = kernel.state.snapshot();

// 4. 关闭时落盘
kernel.close();
```

`chat()` 的流式事件：

| 事件 | 含义 |
| --- | --- |
| `meta` | 会话 id、模型、本轮召回到的记忆 |
| `reasoning` | 思维链增量（`reasoning_content`） |
| `delta` | 正文增量（永远不包含 `<avatar>` 控制块） |
| `avatar` | 校验后的虚拟形象控制指令（`speech` / `actions` / 可选 `segments`），每个有效控制块一条 |
| `state` | 本轮结束后的内在状态 |
| `done` | 用量、结束原因、完整正文，以及合并后的 `avatar` |
| `memory` | 本轮沉淀的记忆与记忆总数 |

`chat()` 的返回值同时包含 `content`、`avatar`、`reasoning`、`usage`、`state`、`memory`、`recalled`，不关心流式的调用方可以直接读返回值。`content` 是去掉控制块后的干净正文；`avatar` 是所有控制块合并后的最终指令，没有有效指令时为 `null`。

### 虚拟形象控制块（avatar）

上层应用可以给 `kernel.chat()` 传一个 `avatar` 能力对象，让模型用隐藏的 `<avatar>` 控制块描述虚拟形象的动作与语音：

```js
const result = await kernel.chat({
  message: '和我打个招呼吧',
  avatar: {
    actions: [
      { name: 'smile', type: 'expression', description: '开心微笑' },
      { name: 'wave', type: 'motion', description: '挥手' },
    ],
    voices: ['test_voice'],
  },
  onEvent(event) {
    if (event.type === 'avatar') console.log('动作 / 语音：', event.speech, event.actions);
  },
});
console.log(result.content, result.avatar); // avatar 为 { speech?, actions } 或 null
```

模型在普通回复中可以插入一个或多个这样的块：

```
<avatar>{"speech":{"text":"可选朗读文本","voice":"可选音色名","speed":1.0},"actions":[{"type":"expression","name":"smile"},{"type":"motion","name":"wave"}]}</avatar>
```

- 块内是 JSON，也容忍包在 Markdown 代码围栏里的 JSON。块可以位于回复的开头、中间或结尾，也可以跨流式 chunk。
- `speech` 可选：`text` 必须是非空字符串，`voice` 必须是非空字符串，`speed` 会被夹紧到 0.5–2.0；没有字段留下时省略 `speech`。
- `actions` 可选：`type` 只能是 `expression` 或 `motion`，`name` 非空；每块最多 4 个，按 `type+name` 去重。
- 提供 `actions` / `voices` 数组时，只有数组里的动作名 / 音色名会被接受（`actions` 也允许直接写动作名字符串）；不提供时接受任何语法合法的名称。`avatar: true` 等同于 `{}`，仍然会注入说明提示词，但不限制动作与音色。
- 能力提示词作为**运行时**内容拼在本轮用户消息里，不进入稳定的 system prompt，因此不会破坏模型侧的前缀缓存。
- 多个块会按顺序各发一条 `avatar` 事件；`speech` 的字段按“后者覆盖前者”合并，`actions` 拼接、去重后最多保留 4 个。最终结果放在 `done` 事件与 `chat()` 返回值的 `avatar` 字段里，没有有效指令时为 `null`。
- 格式错误、未闭合或无法解析的块不会产生指令，但同样会从可见文本中移除，原始 JSON 不会泄漏给用户或 TTS。
- 最终干净正文用于 `delta`、`done.content`、会话存储、状态观察与记忆沉淀；控制指令会作为 `avatar` 元数据记录在存储的助手消息上。

#### 可选的语义时间线

仅当请求携带 `avatar.timeline === true` 时启用。例如向 `POST /api/chat` 发送：

```json
{"message":"欢迎我回家","avatar":{"timeline":true,"actions":[{"name":"wave","type":"motion"}],"voices":["warm"]}}
```

模型可以只写控制块，不必在块外重复长句：

```xml
<avatar>{"segments":[{"text":"欢迎回来！","actions":[{"type":"motion","name":"wave"}]},{"text":"今天怎么样？","voice":"warm","speed":0.95}]}</avatar>
```

- 按语意划分 1–32 段（多块合计），每段是独立的播放单位，不再按标点后切分。每段必填非空字符串 `text`；可选 `voice`、`speed`、`actions` 沿用上述校验，动作每段独立去重、最多 4 个，跨段可重复。`actions: []` 也可用于仅语音分段。
- 不含块外正文时，将各段台词依次拼接为正文，在整轮校验后发送一次 `delta`，也用于会话和记忆。有块外正文时仍流式发送正文；忽略空白与标点后若与台词不一致，保留正文、撤销整条时间线。超限时同样不发部分时间线，保留正文或全部台词。段缺少有效文本、控制块损坏时回退块外正文；无法恢复正文时返回错误。
- 时间线模式下，在整轮校验通过后按块发送 `avatar` 事件，最终以 `done.avatar.segments` 为准。顶层 `speech/actions` 继续独立合并。未开启时不会产生 `segments`，原事件时序不变。

### 自定义人格

```js
const kernel = createKernel({
  systemPromptBuilder: ({ identity, state, memories, session }) => `
    你是 ${identity.name}。当前情绪：${state.mood}。
    相关记忆：${memories.map((m) => m.summary).join('；') || '无'}
  `,
});
```

### 替换模型提供方

单次注入自定义客户端（测试或特殊提供方）：

```js
const kernel = createKernel({
  llmClient: {
    model: 'local-model',
    baseURL: 'http://127.0.0.1:11434/v1',
    hasKey: true,
    async stream(messages, { onContent, onReasoning, signal }) { /* ... */ },
    async complete(messages) { /* ... */ },
  },
});
```

更常见的方式是使用内置的多厂商注册表，见下一节。完整可运行示例见 [`examples/embed.mjs`](examples/embed.mjs)：`npm run example -- "你好"`，不启动 HTTP。

## 模型配置（自定义厂商）

面板右上角齿轮 → **模型设置**。保存后下一轮对话立即生效，不需要重启。

![模型设置](docs/settings.png)

顶部模型选择器可以在已配置的厂商/模型之间即时切换：

![模型切换](docs/model-menu.png)

支持：

- **四种协议**：OpenAI Chat Completions、OpenAI Responses、Anthropic Messages、Google Gemini。协议可随时切换，下一轮对话按新协议发送。
- **Provider ID 可修改**：保存时自动迁移默认模型与会话记录里的 `providerId` 引用。
- 一个厂商下配置多个模型，单选设为默认；顶部模型选择器随时切换。
- **拉取后可勾选**：从 `GET {baseURL}/models` 拿到列表后打开可搜索的选择面板，只把勾选的模型并入列表；未出现在列表里的已配置模型会保留。接口不支持时手动填写即可。
- **按模型开启推理强度**：勾选 off / low / medium / high（可保留接口自定义的级别），内核把选中的级别映射为线上 `reasoning_effort`；顶部「强度」选择器随模型出现，切换后按模型记住。
- 测试连接：使用表单里的草稿（URL / Key / 模型）或已保存的密钥。
- 密钥只写入本机，`GET /api/providers` 只返回 `hasKey` 与掩码预览，例如 `user_…8Rn1`；完整密钥永不出现在响应、日志或前端代码里。

![选择要并入的模型](docs/model-picker.png)

配置保存在 `data/providers.json`（git 忽略，POSIX 下 0600）。**首次启动**会用 `.env` 的 `LLM_*` 生成一个「默认厂商」并落盘；之后就以内核注册表为准，改 `.env` 不再覆盖已有配置。想重新用 `.env` 播种，删除 `data/providers.json` 后重启即可。

推理强度目前作用于 OpenAI Chat Completions 与 OpenAI Responses；Anthropic / Gemini 的自有思考参数暂未映射。四个适配器都实现相同的 `stream` / `complete` 形状，代码在 [`src/kernel/protocols.js`](src/kernel/protocols.js)。

## 人格预设

面板右上角齿轮 → **设置 → 人格**。支持多个独立人格预设，保存后下一轮对话生效，不需要重启。

![人格设置](docs/settings-persona.png)

可以编辑：

- **名称 / 标语**：名称会进入提示词与界面，标语只用于面板标题。
- **自我描述**：紧跟在“你是 {名称}。”之后，用来自述身份与立场。
- **存在原则**：每行一条，写入“你的存在方式”。
- **能力边界**：独立设定区，写入“能力边界”。集中描述当前做不到的事与工具限制；以后接入工具时只改这里。
- **表达风格**：每行一条，写入“表达”部分；状态、记忆与会话主题会自动追加。

### 切换与隔离

顶部「人格预设」下拉可以切换人格；**记忆、内在状态、会话与记忆文件都会随人格一起切换**，互不混合。模型厂商与密钥是共享的基础设施，不随人格变化。

- **新建人格**：以当前表单内容为模板，创建后立即切换；不会复制旧人格的记忆。
- **删除人格**：删除该人格的全部记忆、会话与记忆文件，至少保留一个。
- **导入内置人设**：一键安装「奶糖」（猫娘）与「大肥鱼」（鲸鱼女仆），改编自 [PenguinUseAgent/dsh-chat-presets](https://github.com/PenguinUseAgent/dsh-chat-presets) 的 `presets.yml`。导入不会切换当前人格，之后可在下拉里选择。
- 旧版单人格数据会在首次启动时自动迁移到 `personas/default/`。

内置人设把 DSH 的完整系统提示拆成：身份设定 → 自我描述，性格 → 存在原则，能力边界 → 独立设定区，说话与回答方式 → 表达风格。旧版人格缺少该字段时，会从原则里识别并迁移相关内容。

存储布局：

```
data/
├─ providers.json              # 共享的厂商与密钥
└─ personas/
   ├─ index.json               # 预设列表与当前人格
   └─ <persona-id>/
      ├─ persona.json          # 人格档案
      ├─ memories.json         # 长期记忆
      ├─ state.json            # 内在状态
      ├─ sessions.json         # 会话
      └─ memory/               # 睡眠记忆文件
```

切换人格会重新打开该人格的存储；面板会刷新，回到它自己的最近会话视图。实现是 [`src/kernel/personas.js`](src/kernel/personas.js)、[`src/kernel/persona-store.js`](src/kernel/persona-store.js) 与 [`src/kernel/persona.js`](src/kernel/persona.js)。

## 睡眠

面板左下角的 **「让它睡一觉」**，或调用 `POST /api/sleep`。睡眠会**只保留当前人格最近的 10 条记忆**，把更早的记忆整理成一份 Markdown 记忆文件，然后把能量回满。

![睡眠后的活跃记忆与留存率](docs/sleep.png)

一次睡眠的流程：

1. 按时间排序，最近 **10 条**记忆留在活跃记忆库。
2. 更早的记忆交给当前模型整理成一篇按主题组织的 Markdown 文档（失败时用摘要列表回退）。
3. 写入 `data/memory/sleep-<时间戳>.md`，包含整理正文和**遗忘曲线表**（每条记忆的时间与留存率）。
4. 成功写入文件后，这些早期记忆从活跃库移除，只留下 10 条；保留的记忆做一次睡眠强化（稳定性 ×1.35）。
5. 能量恢复到 `1.0`，情绪回到「平静」，`sleeps +1`，记录 `lastSleepAt` 与 `lastSleepNote`。

### 遗忘曲线

每条记忆有稳定性 `strength`（天）。留存率：

```
R = e^(−Δt / strength)
```

- 新记忆 `R = 1`；时间越久越低。
- 被对话召回时，`strength ×1.8`、`lastAccessAt` 刷新（间隔重复）。
- 睡眠整固时，在库记忆 `strength ×1.35`，但不会重置访问时间。
- 召回排序：关键词重合 ×0.6 + 留存率 ×0.3 + 显著度 ×0.1。
- `GET /api/state` 与 `/api/memories` 返回 `retention`，面板在每条记忆下方显示「留存 xx%」。

```js
const result = await kernel.sleep();
result.retained;    // 保留的活跃记忆数（最多 10）
result.archived;    // 写入记忆文件的条数
result.archiveFile; // memory/sleep-20261214-001500.md
result.note;        // 睡眠笔记
result.state;       // energy=1, sleeps+1
result.warning;     // 模型整理或写文件失败时的提示
```

记忆文件可以直接在面板点「查看最近记忆文件」，或 `GET /api/archive?name=...` 读取。终端里用 `/sleep`。

## 还原

面板左下角 **「清除所有记忆」** → 输入「清除」确认。也可以调用 `POST /api/restore`：

![还原确认](docs/restore.png)

```bash
curl -X POST http://127.0.0.1:50040/api/restore \
  -H "Content-Type: application/json" \
  --data-binary '{"confirm":"CLEAR"}'
```

会删除**当前人格**的：

- 全部长期记忆，包括睡眠整理出的核心记忆
- 当前人格 `memory/` 下的全部记忆文件
- 全部会话与对话历史
- 内在状态：轮数、好奇/能量/温度、情绪、睡眠次数与笔记，并重新记录诞生时间

会保留：

- 其他所有人格预设及其记忆
- 当前人格的档案（`personas/<id>/persona.json`）
- `data/providers.json`：厂商、模型与密钥

这是不可撤销操作。返回 `cleared.memories` / `cleared.sessions` / `cleared.archives` 便于确认清除了多少。模块里可直接调用 `kernel.restore()`，终端里用 `/restore confirm`。

## 统计

对话框下方有一条常驻信息栏，显示本轮/最近一轮的 **tok/s**、**缓存命中率** 和 **上下文使用率**；点击上下文可以展开各类信息占用的 token 明细。

![对话信息栏与上下文明细](docs/status-bar.png)

点击「上下文」会展开：

- 系统提示词
- 长期记忆
- 运行时状态（内在状态、会话主题、时间）
- 工具定义（当前未启用时为 0）
- 对话消息
- 其它模板开销

设置 → **统计** 页则保留按会话和最近对话的聚合表：

![对话统计](docs/settings-stats.png)

- **每条消息的时间点**：用户消息显示发送时间，Animus 消息显示回复完成时间。
- **回复耗时与 TPS**：从请求开始到流结束的毫秒数，TPS = completion tokens / 秒。
- **token 用量**：优先来自模型返回的 `usage`；缺失时按上下文内容估算。
- **缓存命中率**：`cached_tokens / prompt_tokens`，兼容 OpenAI 的 `prompt_tokens_details.cached_tokens`、DeepSeek 的 `prompt_cache_hit_tokens` 与 Anthropic 的 `cache_read_input_tokens`。服务商通常只对**相同前缀且达到最小长度（常见为 1024 tokens）**的请求做缓存，短对话显示 0% 是正常的；稳定人格提示词与本轮运行时状态已经分开，对话变长后前缀缓存才有机会命中。
- **上下文窗口使用比例**：`prompt_tokens / contextWindow`。窗口优先取模型配置里的「上下文」；未配置时使用 `ANIMUS_CONTEXT_WINDOW_FALLBACK`，默认 **1,000,000**（1M），并在界面上标 `≈`。
- **聚合**：对话轮数、会话数、平均/最近回复、累计 tokens、每个会话的平均耗时与最近上下文。

旧消息如果没有计时数据，会显示 `—`；从这一版开始的新回复都会记录。

```bash
curl http://127.0.0.1:50040/api/stats
```

想要准确的比例，在 **设置 → 模型** 里给对应模型填上真实的上下文窗口即可。

## 本地快速验证

要求：**Node.js ≥ 20**（零运行时依赖，不需要 `npm install`）。

**Windows 可以直接双击 [`启动 Animus.cmd`](<启动 Animus.cmd>)**：自动查找 Node（包括 DSH 自带的运行时）、检查 `.env`、启动服务并打开 <http://127.0.0.1:50040>。首次使用若缺少密钥，会打开 `.env` 让你填写。

如果端口上已经有服务在运行，启动器会提示「已运行」并**停住窗口**，只打开页面，不会悄悄启动第二个实例；这时双击 [`停止 Animus.cmd`](<停止 Animus.cmd>) 可以关闭它。停止脚本会找出所有从本仓库启动的 `node.exe`（并校验端口占用者），确认后结束进程。

命令行方式：

```bash
git clone git@github.com:PenguinDIY/Animus.git
cd Animus

cp .env.example .env      # 填入 LLM_API_KEY
npm run verify            # 一次真实调用，确认链路
npm start                 # 打开 http://127.0.0.1:50040
```

Windows 也可以运行 `./scripts/start.ps1`。

### 配置

`.env` 只在**首次启动**作为种子生成默认厂商（内核侧同名配置也可直接注入）：

```ini
LLM_BASE_URL=https://api.commandcode.ai/provider/v1
LLM_MODEL=deepseek/deepseek-v4.1-flash
LLM_API_KEY=sk-...
ANIMUS_PORT=50040
```

任何 OpenAI 兼容服务都可以直接填入种子，或启动后在面板里添加：

| 服务 | `LLM_BASE_URL` | `LLM_MODEL` |
| --- | --- | --- |
| CommandCode（当前默认） | `https://api.commandcode.ai/provider/v1` | `deepseek/deepseek-v4.1-flash` |
| DeepSeek 官方 | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4.1-mini` |
| Ollama 本地 | `http://127.0.0.1:11434/v1` | `qwen2.5:7b` |
| 硅基流动 | `https://api.siliconflow.cn/v1` | `deepseek-ai/DeepSeek-V3` |

其余：温度、最大 token、超时、记忆上限、召回条数、会话长度、是否反思，见 [`.env.example`](.env.example)。

## 一次对话在内核里发生了什么

```
用户输入
   │
   ├─ ① 召回：中文二元组 + 英文词 + 时间衰减 + 显著度，从长期记忆挑出相关片段
   ├─ ② 组装：人格提示词 + 当前状态 + 召回记忆 + 会话历史 + 新输入
   ├─ ③ 调用：流式请求模型，思维链与正文分开推送
   ├─ ④ 演化：更新好奇 / 能量 / 温度 / 情绪，并持久化
   └─ ⑤ 沉淀：把这一轮压缩成 JSON 记忆；模型失败时退回启发式摘要
```

召回目前是**词法匹配**，不是向量检索 —— 这是刻意的：内核保持零依赖、可离线、可替换。未来接入 embedding 时只需替换 `MemoryStore.recall`。

### 浏览历史

对话区支持鼠标滚轮 / 触控板、右侧的 ↑ / ↓ 按钮（每次约 80% 视口）以及键盘 PageUp / PageDown。向上翻看时，新回复不会把视图拽回底部；「回到底部」可一键跳回。侧栏的长期记忆列表也可以独立滚动。

## 目录结构

```
Animus/
├─ src/
│  ├─ kernel/                 # 内核（唯一可被上层依赖的部分）
│  │  ├─ index.js             # 公共导出
│  │  ├─ kernel.js            # AnimusKernel.chat / remember / recall / verify
│  │  ├─ llm.js               # OpenAI 兼容客户端 + LLMClientLike
│  │  ├─ memory.js            # 长期记忆、分词、召回打分
│  │  ├─ state.js             # 内在状态
│  │  ├─ session.js           # 会话持久化
│  │  ├─ providers.js         # 厂商/模型注册表、密钥掩码、模型发现
│  │  ├─ protocols.js         # OpenAI Completions / Responses、Anthropic、Gemini 适配器
│  │  ├─ avatar.js            # <avatar> 控制块解析、流式过滤与运行时提示词
│  │  ├─ persona-store.js     # 人格档案持久化
│  │  ├─ personas.js          # 多人格预设、切换与迁移
│  │  ├─ preset-library.js    # 内置人设库（猫娘 / 大肥鱼）
│  │  ├─ persona.js           # 默认人格与系统提示词构建
│  │  ├─ sleep.js             # 睡眠记忆文档整理
│  │  ├─ archive.js           # 记忆文件读写
│  │  ├─ reflection.js        # 单轮记忆压缩
│  │  └─ options.js           # 配置默认值与解析
│  ├─ api/server.js           # HTTP + SSE 适配层
│  ├─ env.js                  # 唯一读取 .env / process.env 的地方
│  └─ server.js               # 本地启动入口：env → 内核 → API
├─ public/                    # 面板（纯 API 客户端，无内核代码）
├─ examples/embed.mjs         # 无 HTTP 的内核嵌入示例
├─ 启动 Animus.cmd            # Windows 双击启动
├─ 停止 Animus.cmd            # Windows 双击停止
├─ scripts/                   # cli / verify / check-secrets
├─ types/                     # 公共 TypeScript 声明
├─ tests/                     # node:test
├─ data/                      # 运行时记忆、会话、厂商配置与记忆文件（git 忽略）
└─ .env.example
```

## HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 内核与模型状态（不含密钥） |
| `GET` | `/api/providers` | 厂商列表（密钥仅掩码）与默认模型 |
| `POST` | `/api/providers` | 新建厂商 |
| `PATCH` | `/api/providers` | 修改厂商；`newId` 改 ID，`apiKey` 留空保持，`clearApiKey` 清除 |
| `DELETE` | `/api/providers?id=` | 删除厂商 |
| `POST` | `/api/providers/default` | 切换默认厂商/模型，可带 `reasoningEffort` |
| `POST` | `/api/providers/test` | 测试连接（可用草稿 URL/Key/协议） |
| `POST` | `/api/providers/models` | 拉取 `GET /models` 列表 |
| `GET` | `/api/persona` | 读取当前人格档案 |
| `PUT` | `/api/persona` | 保存当前人格档案 |
| `POST` | `/api/persona/reset` | 恢复默认人格 |
| `GET` | `/api/personas` | 人格预设列表与当前 ID |
| `POST` | `/api/personas` | 新建人格预设（默认以当前人格为模板） |
| `POST` | `/api/personas/import` | 导入内置人设（幂等，不切换当前人格） |
| `POST` | `/api/personas/switch` | 切换人格（记忆/状态/会话一起切换） |
| `DELETE` | `/api/personas?id=` | 删除人格预设 |
| `POST` | `/api/sleep` | 保留最近 10 条记忆，早期记忆写入记忆文件并恢复能量 |
| `GET` | `/api/archives` | 记忆文件列表 |
| `GET` | `/api/archive?name=` | 读取单个 Markdown 记忆文件 |
| `POST` | `/api/restore` | 还原：清空记忆、记忆文件、会话与状态（`confirm: "CLEAR"`） |
| `GET` | `/api/state` | 内在状态 + 最近记忆 |
| `GET` | `/api/stats` | 当前人格的耗时、token 与上下文统计 |
| `GET` | `/api/memories?q=&limit=` | 记忆检索 |
| `GET` | `/api/sessions` | 会话列表 |
| `GET` | `/api/session?id=` | 单个会话的历史消息 |
| `POST` | `/api/session/reset` | 清空某会话（长期记忆保留） |
| `POST` | `/api/chat` | 对话，`text/event-stream`；body 可带 `avatar` 能力对象 |

```bash
curl -N -X POST http://127.0.0.1:50040/api/chat \
  -H "Content-Type: application/json" \
  --data-binary '{"message":"你今天在想什么？"}'
```

事件序列：`meta → reasoning* → (delta | avatar)* → state → done → memory? → end`；默认 `avatar` 与 `delta` 会按控制块在回复中出现的位置交错出现；失败时发送 `error`。

`/api/chat` 的请求体是 `{ message, sessionId?, avatar? }`。`avatar` 与 `kernel.chat()` 的能力对象相同（见[虚拟形象控制块](#虚拟形象控制块avatar)），例如：

```bash
curl -N -X POST http://127.0.0.1:50040/api/chat \
  -H "Content-Type: application/json" \
  --data-binary '{"message":"和我打个招呼","avatar":{"actions":[{"name":"smile","type":"expression","description":"开心微笑"}],"voices":["test_voice"]}}'
```

- 每个有效控制块会额外发送一条 `event: avatar`，`data` 为 `{ speech?, actions?, segments? }`。
- `done` 事件的 `data` 增加 `avatar` 字段，值为合并后的 `{ speech?, actions, segments? }`，没有有效指令时为 `null`。
- `delta` 的 `text` 与 `done.content` 始终是不含控制块的干净正文。

## 开发与测试

```bash
npm test              # 内核、avatar 控制块、人格预设与能力边界、睡眠、统计、还原、厂商、协议、端到端 SSE
npm run dev           # 修改后自动重启
npm run chat          # 终端对话
npm run example       # 直接用内核，不经 HTTP
npm run check:secrets # 提交前密钥扫描
```

端到端测试会启动本地 mock 的 OpenAI 兼容服务，验证真实 HTTP + SSE 链路，不消耗模型额度。

## 安全与隐私

- `.env`、`data/` 均在 `.gitignore` 中；仓库只提交 `.env.example`。
- 厂商密钥写入 `data/providers.json`（本机、git 忽略、POSIX 0600），接口只返回 `hasKey` 与掩码。
- 密钥不会出现在任何接口响应、日志或前端代码里。
- `npm run check:secrets` 扫描所有被 git 跟踪的文件，确认 `.env` 中的真实值没有泄露。
- 对话内容会发送到你配置的模型服务商；记忆与会话只保存在本机 `data/`。
- 当前 API **仅监听 `127.0.0.1` 且无鉴权**，不要直接暴露到公网。

## 路线图

- [x] **阶段一 · 唤醒**：大模型 API、流式输出、长期记忆、内在状态、本地部署
- [x] **阶段二 · 内核化**：内核与 HTTP/面板解耦，注入式配置，可替换模型客户端与人格
- [x] **阶段三 · 多模型**：自定义厂商、四种协议、模型发现与勾选、连接测试、运行时切换、推理强度
- [x] **阶段四 · 人格**：可编辑的身份、原则与表达风格，保存后下一轮生效
- [x] **阶段五 · 睡眠**：调用模型把日常记忆整固成核心记忆，并恢复能量
- [ ] **阶段六 · 嵌入**：接入完整智能体项目，作为其记忆与模型层
- [ ] **阶段七 · 自省**：独立于对话的思考循环，在无人时整理记忆、形成观点
- [ ] **阶段八 · 生长**：人格参数随经历缓慢漂移，而不是固定提示词

## License

[MIT](LICENSE) © PenguinDIY
