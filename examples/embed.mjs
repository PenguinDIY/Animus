#!/usr/bin/env node
/**
 * 嵌入示例：不启动 HTTP、不依赖面板，直接把内核当作库使用。
 * 用法：node examples/embed.mjs "你好，Animus"
 *
 * 未来在智能体项目中，这一段就是引入方式。
 */
import { loadEnv, configFromEnv } from '../src/env.js';
import { createKernel } from '../src/kernel/index.js';

loadEnv();
const { kernel: kernelOptions } = configFromEnv();
const kernel = createKernel({ ...kernelOptions, reflection: false });

const message = process.argv.slice(2).join(' ') || '用一句话介绍你自己。';

let streamed = '';
const result = await kernel.chat({
  message,
  // 也可以临时指定厂商/模型，不影响全局默认：
  // providerId: 'default',
  // modelId: 'deepseek/deepseek-v4.1-flash',
  onEvent: (event) => {
    if (event.type === 'delta') {
      streamed += event.text;
      process.stdout.write(event.text);
    }
  },
});

process.stdout.write('\n');
console.log('─'.repeat(40));
console.log(`会话    ${result.sessionId}`);
console.log(`状态    ${result.state.mood} · 好奇 ${result.state.curiosity.toFixed(2)} · 能量 ${result.state.energy.toFixed(2)}`);
console.log(`记忆    ${kernel.memory.size} 条`);
console.log(`用量    ${result.usage?.total_tokens ?? '?'} tokens`);
if (streamed !== result.content) console.log('（流式内容与最终结果不一致，请检查）');

const recalled = kernel.recall(message, 3);
if (recalled.length) {
  console.log('召回    ');
  for (const memory of recalled) console.log(`  · ${memory.summary}`);
}

kernel.close();
