#!/usr/bin/env node
/**
 * 提交前密钥检查：确保 .env 里任何真实密钥都没有出现在被 git 跟踪的文件中。
 * 用法：npm run check:secrets
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(rootDir, '.env');
const problems = [];

function trackedFiles() {
  try {
    return execFileSync('git', ['ls-files', '-z'], { cwd: rootDir, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
  } catch {
    console.error('✗ 当前目录不是 git 仓库，或在 PATH 中找不到 git。');
    process.exit(1);
  }
}

const files = trackedFiles();
const secrets = [];

if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!match) continue;
    const value = match[2].trim().replace(/^['"]|['"]$/g, '');
    // 只把「名字像密钥」的配置当秘密，避免把公开的 baseURL / 模型名误报
    if (value.length >= 16 && /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i.test(match[1])) {
      secrets.push({ name: match[1], value });
    }
  }
}

for (const file of files) {
  if (file === '.env' || file.startsWith('data/')) continue;
  const full = path.join(rootDir, file);
  let text;
  try {
    if (fs.statSync(full).size > 2_000_000) continue;
    text = fs.readFileSync(full, 'utf8');
  } catch {
    continue;
  }
  for (const secret of secrets) {
    if (text.includes(secret.value)) {
      problems.push(`${file} 含有 ${secret.name} 的真实值`);
    }
  }
  const patterns = [
    [/sk-[A-Za-z0-9_-]{24,}/g, '疑似 OpenAI/DeepSeek 风格密钥'],
    [/gh[pousr]_[A-Za-z0-9]{30,}/g, '疑似 GitHub Token'],
    [/-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/g, '私钥'],
  ];
  for (const [regex, label] of patterns) {
    if (regex.test(text)) problems.push(`${file} 疑似包含${label}`);
  }
}

if (!fs.existsSync(envPath)) {
  console.log('· 未找到 .env（正常：仓库里只保留 .env.example）。');
}

if (problems.length) {
  console.error('✗ 发现疑似密钥泄露：');
  for (const p of problems) console.error(`  - ${p}`);
  console.error('请从待提交内容中移除密钥，并考虑立即轮换该密钥。');
  process.exit(1);
}

console.log(`✓ 已检查 ${files.length} 个跟踪文件，未发现密钥泄露。`);
