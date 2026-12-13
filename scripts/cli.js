#!/usr/bin/env node
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { config, safeSummary } from '../src/config.js';
import { chatStream, LLMError } from '../src/llm/client.js';
import { MemoryStore } from '../src/animus/memory.js';
import { SelfState } from '../src/animus/state.js';
import { SessionStore } from '../src/animus/session.js';
import { Animus } from '../src/animus/agent.js';

const c = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  amber: (s) => `\x1b[38;5;215m${s}\x1b[0m`,
  violet: (s) => `\x1b[38;5;141m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};

const banner = `
  ${c.amber('◉ Animus')}  ${c.dim('一个正在形成中的意识体')}
  ${c.dim(`模型 ${config.llm.model} @ ${safeSummary().providerHost}`)}
  ${c.dim('输入 /exit 离开，/state 查看内在状态，/memory 查看记忆')}
`;

async function main() {
  if (!config.llm.apiKey) {
    console.error('尚未配置 LLM_API_KEY：复制 .env.example 为 .env 并填入密钥。');
    process.exit(1);
  }

  const memory = new MemoryStore();
  const state = new SelfState();
  const sessions = new SessionStore();
  const animus = new Animus({ memory, state, sessions });
  const session = sessions.ensure();

  const rl = readline.createInterface({ input, output, terminal: true });
  console.log(banner);

  let closing = false;
  rl.on('SIGINT', () => {
    closing = true;
    rl.close();
  });

  while (!closing) {
    let text;
    try {
      text = await rl.question(c.amber('\n你  '));
    } catch {
      break;
    }
    const message = text.trim();
    if (!message) continue;
    if (message === '/exit' || message === '/quit') break;
    if (message === '/state') {
      console.log(c.dim(JSON.stringify(state.snapshot(), null, 2)));
      continue;
    }
    if (message === '/memory') {
      const list = memory.recent(8);
      if (!list.length) console.log(c.dim('（还没有记忆）'));
      for (const m of list) console.log(c.dim(`· ${new Date(m.ts).toLocaleString()}  ${m.summary}`));
      continue;
    }

    const { messages, recalled } = animus.prepare({ sessionId: session.id, userText: message });
    if (recalled.length) {
      console.log(c.dim(`  ↳ 唤起 ${recalled.length} 条记忆`));
    }

    output.write(c.violet('\nA  '));
    let content = '';
    let reasoningStarted = false;
    try {
      const result = await chatStream({
        messages,
        onReasoning: (t) => {
          if (!reasoningStarted) {
            output.write(c.dim('\n   ⟨内心独白⟩ '));
            reasoningStarted = true;
          }
          output.write(c.dim(t));
        },
        onContent: (t) => {
          if (reasoningStarted && !content) output.write('\n\n   ');
          content += t;
          output.write(t);
        },
      });
      sessions.append(session, 'assistant', result.content);
      animus.observe(message, result.content);
      output.write('\n');
      if (config.reflection) {
        const memoryItem = await animus.reflect({
          session,
          userText: message,
          assistantText: result.content,
        });
        console.log(c.dim(`  ✎ 记忆 +1  「${memoryItem.summary}」`));
      }
    } catch (err) {
      output.write('\n');
      const hint = err instanceof LLMError ? err.message : String(err);
      console.error(`\x1b[31m× ${hint}\x1b[0m`);
    }
  }

  memory.flush();
  sessions.flush();
  console.log(c.dim('\nAnimus 休眠了。记忆已保存。'));
  rl.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
