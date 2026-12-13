#!/usr/bin/env node
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { loadEnv, configFromEnv } from '../src/env.js';
import { createKernel, KernelError, LLMError } from '../src/kernel/index.js';

const c = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  amber: (s) => `\x1b[38;5;215m${s}\x1b[0m`,
  violet: (s) => `\x1b[38;5;141m${s}\x1b[0m`,
};

async function main() {
  loadEnv();
  const config = configFromEnv();
  const kernel = createKernel(config.kernel);
  const health = kernel.health();

  if (!health.hasKey) {
    console.error('尚未配置 LLM_API_KEY：复制 .env.example 为 .env 并填入密钥。');
    process.exit(1);
  }

  let session = kernel.sessions.ensure();
  console.log(`
  ${c.amber('◉ ' + health.name)}  ${c.dim(health.tagline)}
  ${c.dim(`模型 ${health.model} @ ${health.providerHost}`)}
  ${c.dim('输入 /exit 离开，/state 状态，/memory 记忆，/model 模型，/sleep 睡眠，/restore 还原')}
`);

  const rl = readline.createInterface({ input, output, terminal: true });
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
      console.log(c.dim(JSON.stringify(kernel.state.snapshot(), null, 2)));
      continue;
    }
    if (message === '/memory') {
      const list = kernel.memory.recent(8);
      if (!list.length) console.log(c.dim('（还没有记忆）'));
      for (const memory of list) {
        console.log(c.dim(`· ${new Date(memory.ts).toLocaleString()}  ${memory.summary}`));
      }
      continue;
    }
    if (message === '/sleep') {
      console.log(c.dim('Animus 正在睡觉，整理记忆…'));
      try {
        const result = await kernel.sleep();
        const seconds = (result.durationMs / 1000).toFixed(1);
        console.log(
          c.dim(
            `☾ 醒来：保留 ${result.retained} 条记忆 · 归档 ${result.archived} 条 · ${seconds}s`,
          ),
        );
        for (const memory of result.memories) {
          console.log(c.dim(`  · 留存 ${Math.round(memory.retention * 100)}%  ${memory.summary}`));
        }
        if (result.archiveFile) console.log(c.dim(`  记忆文件：data/${result.archiveFile}`));
        if (result.note) console.log(c.dim(`  「${result.note}」`));
        if (result.warning) console.log(`\x1b[33m! ${result.warning}\x1b[0m`);
      } catch (err) {
        console.error(`\x1b[31m× ${err.message}\x1b[0m`);
      }
      continue;
    }
    if (message === '/restore' || message === '/restore confirm') {
      if (message !== '/restore confirm') {
        console.log(c.dim('这会删除全部记忆、会话与内在状态（人格和模型保留）。'));
        console.log(c.dim('输入 /restore confirm 确认执行。'));
        continue;
      }
      try {
        const result = kernel.restore();
        session = kernel.sessions.ensure();
        console.log(
          c.dim(
            `已还原：清除 ${result.cleared.memories} 条记忆、${result.cleared.sessions} 个会话，状态回到初始。`,
          ),
        );
      } catch (err) {
        console.error(`\x1b[31m× ${err.message}\x1b[0m`);
      }
      continue;
    }
    if (message === '/model' || message.startsWith('/model ')) {
      const arg = message.slice(6).trim();
      if (!arg) {
        const active = kernel.providers.rawDefault;
        console.log(c.dim('厂商与模型：'));
        for (const provider of kernel.providers.list()) {
          for (const model of provider.models) {
            const selected = active?.providerId === provider.id && active?.modelId === model.id;
            console.log(c.dim(`  ${selected ? '●' : '○'} ${provider.id}:${model.id}  ${provider.name} · ${model.name}`));
          }
        }
        console.log(c.dim('使用 /model <providerId>:<modelId> 切换'));
        continue;
      }
      const [providerId, ...rest] = arg.split(':');
      const modelId = rest.join(':');
      if (!providerId || !modelId) {
        console.log(c.dim('格式：/model <providerId>:<modelId>'));
        continue;
      }
      try {
        kernel.setDefaultModel(providerId, modelId);
        console.log(c.dim(`已切换到 ${providerId}:${modelId}`));
      } catch (err) {
        console.error(`\x1b[31m× ${err.message}\x1b[0m`);
      }
      continue;
    }

    output.write(c.violet('\nA  '));
    let content = '';
    let reasoningStarted = false;
    try {
      const result = await kernel.chat({
        sessionId: session.id,
        message,
        onEvent: (event) => {
          if (event.type === 'meta' && event.recalled.length) {
            output.write(c.dim(`\n  ↳ 唤起 ${event.recalled.length} 条记忆`));
          }
          if (event.type === 'reasoning') {
            if (!reasoningStarted) {
              output.write(c.dim('\n   ⟨内心独白⟩ '));
              reasoningStarted = true;
            }
            output.write(c.dim(event.text));
          }
          if (event.type === 'delta') {
            if (reasoningStarted && !content) output.write('\n\n   ');
            content += event.text;
            output.write(event.text);
          }
        },
      });
      output.write('\n');
      if (result.memory) {
        console.log(c.dim(`  ✎ 记忆 +1  「${result.memory.summary}」`));
      }
    } catch (err) {
      output.write('\n');
      const messageText = err instanceof LLMError || err instanceof KernelError ? err.message : String(err);
      console.error(`\x1b[31m× ${messageText}\x1b[0m`);
    }
  }

  kernel.close();
  console.log(c.dim('\nAnimus 休眠了。记忆已保存。'));
  rl.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
