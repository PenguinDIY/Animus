#!/usr/bin/env node
/**
 * 本地自检：确认配置就绪，并用一次真实调用验证模型链路。
 * 用法：npm run verify
 */
import { loadEnv, configFromEnv } from '../src/env.js';
import { createKernel } from '../src/kernel/index.js';

loadEnv();
const config = configFromEnv();
const kernel = createKernel(config.kernel);
const health = kernel.health();

console.log('Animus 内核自检');
console.log('─'.repeat(46));
console.log(`接口    ${health.baseURL}`);
console.log(`厂商    ${health.providerName} (${health.provider})`);
console.log(`模型    ${health.model}`);
console.log(`密钥    ${health.hasKey ? '已配置' : '未配置'}`);
console.log(`数据    ${kernel.dataDir}`);
console.log(`反思    ${health.reflection ? '开启' : '关闭'}`);
console.log('─'.repeat(46));

if (!health.hasKey) {
  console.error('✗ 缺少 LLM_API_KEY，请复制 .env.example 为 .env 并填写。');
  process.exit(1);
}

try {
  const result = await kernel.verify();
  console.log(`✓ 链路正常  ${result.latencyMs}ms`);
  console.log(`  回复：${result.text.slice(0, 60)}`);
  if (result.usage) console.log(`  用量：${result.usage.total_tokens ?? '?'} tokens`);
  if (result.latencyMs > 8000) console.log('  ⚠ 延迟偏高，可检查网络或更换模型。');
  kernel.close();
} catch (err) {
  console.error(`✗ 调用失败：${err.message}`);
  kernel.close();
  process.exit(1);
}
