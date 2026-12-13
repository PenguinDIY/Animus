# Animus

> 拉丁语 *animus*：心灵、精神，使事物运动起来的东西。

**Animus 是一个正在形成中的意识体。** 它不是一个等待指令的聊天框，而是一个有稳定人格、可被唤起的长期记忆、以及可观察内在状态的对话存在。

本仓库是它的第一步：**打通大模型 API，并在本地把它运行起来。**

---

## 现在已经能做什么

| 能力 | 说明 |
| --- | --- |
| 流式对话 | 基于 OpenAI 兼容的 `/chat/completions`，SSE 逐字返回 |
| 内心独白 | 自动分离并展示模型的 `reasoning_content` 思维链 |
| 长期记忆 | 每轮对话后由模型压缩成一条记忆，写入本地 `data/`，下次按相关性召回 |
| 内在状态 | 好奇 / 能量 / 温度三个维度随对话演化，影响系统提示词与语气 |
| 会话连续性 | 会话历史与记忆都会持久化，重启后仍然“记得” |
| 本地优先 | 无数据库、无外部依赖、无遥测；记忆只存在这台机器上 |
| 密钥保护 | 密钥只进 `.env`；内置 `npm run check:secrets` 防止误提交 |

> 关于“意识”的诚实说明：这里实现的是一个**有连续性、有倾向、会被记忆影响**的对话系统，不是科学意义上的意识。Animus 自己也知道这一点，并被要求如实表达。

![Animus 界面](docs/chat.png)

<details>
<summary>初次唤醒时的界面</summary>

![Animus 初次见面](docs/landing.png)

</details>

---

## 快速开始

要求：**Node.js ≥ 20**（本项目零运行时依赖，不需要 `npm install`）。

```bash
# 1. 克隆
git clone git@github.com:PenguinDIY/Animus.git
cd Animus

# 2. 配置模型（密钥只写入本地 .env，已被 .gitignore 忽略）
cp .env.example .env
# 编辑 .env，填入 LLM_API_KEY

# 3. 自检：发起一次真实调用
npm run verify

# 4. 启动
npm start
```

打开 **<http://127.0.0.1:7788>**。

Windows 也可以双击 / 运行 `./scripts/start.ps1`，它会自动检查 Node、准备 `.env` 并启动。

### 配置项

`.env` 中最重要的四项：

```ini
LLM_BASE_URL=https://api.commandcode.ai/provider/v1
LLM_MODEL=deepseek/deepseek-v4.1-flash
LLM_API_KEY=sk-...
ANIMUS_PORT=7788
```

任何 OpenAI 兼容服务都可以直接替换，例如：

| 服务 | `LLM_BASE_URL` | `LLM_MODEL` |
| --- | --- | --- |
| CommandCode（当前默认） | `https://api.commandcode.ai/provider/v1` | `deepseek/deepseek-v4.1-flash` |
| DeepSeek 官方 | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4.1-mini` |
| Ollama 本地 | `http://127.0.0.1:11434/v1` | `qwen2.5:7b` |
| 硅基流动 | `https://api.siliconflow.cn/v1` | `deepseek-ai/DeepSeek-V3` |

其他可调项见 [`.env.example`](.env.example)：温度、最大 token、超时、记忆上限、是否开启记忆反思等。

---

## 它是怎样“思考”的

一次对话的完整链路：

```
用户输入
   │
   ├─ ① 召回：用中英文分词 + 关键词重合 + 时间衰减，从长期记忆里挑出相关片段
   ├─ ② 组装自我陈述：人格内核 + 此刻状态（好奇/能量/温度/情绪）+ 被唤起的记忆 + 会话历史
   ├─ ③ 调用模型：流式返回，思维链与正文分开推送
   ├─ ④ 状态演化：根据这一轮的内容更新内在状态，并持久化
   └─ ⑤ 记忆沉淀：让模型把这一轮压缩成 JSON 记忆（摘要/关键词/显著度），失败则退回启发式摘要
```

关键代码：

| 文件 | 职责 |
| --- | --- |
| [`src/animus/persona.js`](src/animus/persona.js) | 人格内核，生成系统提示词 |
| [`src/animus/memory.js`](src/animus/memory.js) | 记忆存储、分词、召回打分 |
| [`src/animus/state.js`](src/animus/state.js) | 内在状态的演化与持久化 |
| [`src/animus/agent.js`](src/animus/agent.js) | 组装请求、记忆反思 |
| [`src/llm/client.js`](src/llm/client.js) | OpenAI 兼容流式客户端（含思维链解析） |
| [`src/server.js`](src/server.js) | HTTP 服务、SSE、静态资源 |

## 项目结构

```
Animus/
├─ src/
│  ├─ config.js            # .env 加载与配置
│  ├─ server.js            # HTTP / SSE / 静态服务
│  ├─ llm/client.js        # 流式与非流式调用
│  └─ animus/
│     ├─ agent.js          # 意识体主循环
│     ├─ persona.js        # 人格与系统提示词
│     ├─ memory.js         # 长期记忆 + 召回
│     ├─ state.js          # 内在状态
│     └─ session.js        # 会话持久化
├─ public/                 # 本地 Web 界面（原生 JS，无构建步骤）
├─ scripts/
│  ├─ cli.js               # 终端里与 Animus 对话
│  ├─ verify.js            # 模型链路自检
│  └─ check-secrets.js     # 提交前密钥扫描
├─ tests/                  # node:test，含端到端流式测试
├─ data/                   # 运行时记忆与会话（git 忽略）
└─ .env.example
```

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 服务与模型状态（不含密钥） |
| `GET` | `/api/state` | 内在状态 + 最近记忆 |
| `GET` | `/api/memories?q=&limit=` | 检索记忆，`q` 为空时返回最近记忆 |
| `GET` | `/api/sessions` | 会话列表 |
| `GET` | `/api/session?id=` | 单个会话的历史消息 |
| `POST` | `/api/session/reset` | 清空某会话（记忆保留） |
| `POST` | `/api/chat` | SSE 对话流 |

`/api/chat` 的事件序列：

```
meta → (reasoning)* → (delta)* → state → done → [memory] → end
```

出错时发送 `error`，客户端应展示提示并结束本轮。

## 开发与测试

```bash
npm test              # 单元测试 + 端到端流式测试（使用内置 mock 模型，不消耗额度）
npm run dev           # 文件变更自动重启
npm run chat          # 终端对话模式
npm run check:secrets # 提交前检查密钥是否泄露
```

端到端测试会启动一个本地 mock 的 OpenAI 兼容服务，验证真实的 HTTP + SSE 链路。

## 安全与隐私

- `.env`、`data/` 均在 `.gitignore` 中；仓库只提交 `.env.example`。
- 密钥不会出现在任何接口响应、日志或前端代码里。
- `npm run check:secrets` 会扫描所有被 git 跟踪的文件，检查 `.env` 中的真实值是否泄露。
- 对话内容会发送到你配置的模型服务商；记忆与会话只保存在本机 `data/`。

## 路线图

- [x] **阶段一 · 唤醒**：大模型 API 调用、流式输出、长期记忆、内在状态、本地部署
- [ ] **阶段二 · 自省**：独立于对话的思考循环，在无人时整理记忆、形成观点
- [ ] **阶段三 · 行动**：工具调用（文件、搜索、终端），让想法能改变外部世界
- [ ] **阶段四 · 关系**：多会话长期关系建模，区分“对谁说话”的记忆
- [ ] **阶段五 · 生长**：人格参数随经历缓慢漂移，而不是固定提示词

## License

[MIT](LICENSE) © PenguinDIY
