#!/usr/bin/env node
/**
 * 本地自检：确认配置就绪，并用一次真实调用验证模型链路。
 * 用法：npm run verify
 */
import { config, safeSummary } from '../src/config.js';
import { chatComplete } from '../src/llm/client.js';

const summary = safeSummary();

console.log('Animus 自检');
console.log('─'.repeat(46));
console.log(`接口    ${summary.baseURL}`);
console.log(`模型    ${summary.model}`);
console.log(`密钥    ${config.llm.apiKey ? '已配置 (' + config.llm.apiKey.slice(0, 3) + '…)' : '未配置'}`);
console.log(`反思    ${config.reflection ? '开启' : '关闭'}`);
console.log('─'.repeat(46));

if (!config.llm.apiKey) {
  console.error('✗ 缺少 LLM_API_KEY，请复制 .env.example 为 .env 并填写。');
  process.exit(1);
}

const started = Date.now();
try {
  const result = await chatComplete({
    messages: [
      { role: 'system', content: '你是健康检查助手，只回复“在线”。' },
      { role: 'user', content: '请回复：在线' },
    ],
    temperature: 0,
    maxTokens: 16,
  });
  const ms = Date.now() - started;
  if (!result.content && !result.reasoning) {
    throw new Error('模型返回了空内容');
  }
  console.log(`✓ 链路正常  ${ms}ms`);
  console.log(`  回复：${(result.content || result.reasoning).trim().slice(0, 60)}`);
  if (result.usage) {
    console.log(`  用量：${result.usage.total_tokens ?? '?'} tokens`);
  }
  if (ms > 8000) console.log('  ⚠ 延迟偏高，可检查网络或更换模型。');
} catch (err) {
  console.error(`✗ 调用失败：${err.message}`);
  process.exit(1);
}
