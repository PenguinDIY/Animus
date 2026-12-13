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
- 记忆、状态、会话都是普通 JSON 文件，路径可配置，方便挂载到更大的项目。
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
| `delta` | 正文增量 |
| `state` | 本轮结束后的内在状态 |
| `done` | 用量、结束原因、完整正文 |
| `memory` | 本轮沉淀的记忆与记忆总数 |

`chat()` 的返回值同时包含 `content`、`reasoning`、`usage`、`state`、`memory`、`recalled`，不关心流式的调用方可以直接读返回值。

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

完整可运行示例见 [`examples/embed.mjs`](examples/embed.mjs)：`npm run example -- "你好"`，不启动 HTTP。

## 本地快速验证

要求：**Node.js ≥ 20**（零运行时依赖，不需要 `npm install`）。

```bash
git clone git@github.com:PenguinDIY/Animus.git
cd Animus

cp .env.example .env      # 填入 LLM_API_KEY
npm run verify            # 一次真实调用，确认链路
npm start                 # 打开 http://127.0.0.1:7788
```

Windows 也可以运行 `./scripts/start.ps1`。

### 配置

`.env` 中的关键项（内核侧同名配置可直接注入）：

```ini
LLM_BASE_URL=https://api.commandcode.ai/provider/v1
LLM_MODEL=deepseek/deepseek-v4.1-flash
LLM_API_KEY=sk-...
ANIMUS_PORT=7788
```

任何 OpenAI 兼容服务都可以替换：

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
│  │  ├─ persona.js           # 默认人格提示词
│  │  ├─ reflection.js        # 记忆压缩
│  │  └─ options.js           # 配置默认值与解析
│  ├─ api/server.js           # HTTP + SSE 适配层
│  ├─ env.js                  # 唯一读取 .env / process.env 的地方
│  └─ server.js               # 本地启动入口：env → 内核 → API
├─ public/                    # 面板（纯 API 客户端，无内核代码）
├─ examples/embed.mjs         # 无 HTTP 的内核嵌入示例
├─ scripts/                   # cli / verify / check-secrets
├─ types/                     # 公共 TypeScript 声明
├─ tests/                     # node:test
├─ data/                      # 运行时记忆与会话（git 忽略）
└─ .env.example
```

## HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 内核与模型状态（不含密钥） |
| `GET` | `/api/state` | 内在状态 + 最近记忆 |
| `GET` | `/api/memories?q=&limit=` | 记忆检索 |
| `GET` | `/api/sessions` | 会话列表 |
| `GET` | `/api/session?id=` | 单个会话的历史消息 |
| `POST` | `/api/session/reset` | 清空某会话（长期记忆保留） |
| `POST` | `/api/chat` | 对话，`text/event-stream` |

```bash
curl -N -X POST http://127.0.0.1:7788/api/chat \
  -H "Content-Type: application/json" \
  --data-binary '{"message":"你今天在想什么？"}'
```

事件序列：`meta → reasoning* → delta* → state → done → memory? → end`；失败时发送 `error`。

## 开发与测试

```bash
npm test              # 14 项：内核单元、持久化、注入人格、端到端 SSE
npm run dev           # 修改后自动重启
npm run chat          # 终端对话
npm run example       # 直接用内核，不经 HTTP
npm run check:secrets # 提交前密钥扫描
```

端到端测试会启动本地 mock 的 OpenAI 兼容服务，验证真实 HTTP + SSE 链路，不消耗模型额度。

## 安全与隐私

- `.env`、`data/` 均在 `.gitignore` 中；仓库只提交 `.env.example`。
- 密钥不会出现在任何接口响应、日志或前端代码里。
- `npm run check:secrets` 扫描所有被 git 跟踪的文件，确认 `.env` 中的真实值没有泄露。
- 对话内容会发送到你配置的模型服务商；记忆与会话只保存在本机 `data/`。
- 当前 API **仅监听 `127.0.0.1` 且无鉴权**，不要直接暴露到公网。

## 路线图

- [x] **阶段一 · 唤醒**：大模型 API、流式输出、长期记忆、内在状态、本地部署
- [x] **阶段二 · 内核化**：内核与 HTTP/面板解耦，注入式配置，可替换模型客户端与人格
- [ ] **阶段三 · 嵌入**：接入完整智能体项目，作为其记忆与模型层
- [ ] **阶段四 · 自省**：独立于对话的思考循环，在无人时整理记忆、形成观点
- [ ] **阶段五 · 生长**：人格参数随经历缓慢漂移，而不是固定提示词

## License

[MIT](LICENSE) © PenguinDIY
