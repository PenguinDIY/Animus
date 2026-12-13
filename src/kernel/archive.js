import fs from 'node:fs';
import path from 'node:path';

const pad = (value) => String(value).padStart(2, '0');

function stamp(at) {
  const d = new Date(at);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function humanTime(ts) {
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

function cell(text) {
  return String(text || '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

export function memoryDir(dataDir) {
  return path.join(dataDir, 'memory');
}

/**
 * 把较早的记忆写成一份可阅读的 Markdown 记忆文件。
 * @returns {{file:string, relative:string, name:string, size:number}|null}
 */
export function writeSleepArchive({ dir, at, memories, retainedCount, body, note }) {
  if (!memories.length) return null;
  const folder = memoryDir(dir);
  fs.mkdirSync(folder, { recursive: true });
  const name = `sleep-${stamp(at)}.md`;
  const file = path.join(folder, name);

  const lines = [
    '# Animus 睡眠记忆',
    '',
    `- 时间：${humanTime(at)}`,
    `- 本次睡眠保留最近 ${retainedCount} 条活跃记忆，归档 ${memories.length} 条较早记忆`,
    note ? `- 睡眠笔记：${note}` : null,
    '',
    '## 整理后的记忆',
    '',
    String(body || '').trim() || '（本次没有生成整理文本）',
    '',
    '## 遗忘曲线',
    '',
    '| 记忆时间 | 摘要 | 留存率 |',
    '| --- | --- | --- |',
    ...memories.map(
      (memory) =>
        `| ${cell(humanTime(memory.ts))} | ${cell(memory.summary)} | ${Math.round((memory.retention ?? 1) * 100)}% |`,
    ),
    '',
    '> 留存率按艾宾浩斯式曲线 R = e^(−Δt / 稳定性) 计算；被回忆或睡眠整固会提高稳定性，使曲线变平。',
    '',
  ].filter((line) => line !== null);

  fs.writeFileSync(file, lines.join('\n'), 'utf8');
  return {
    file,
    relative: `memory/${name}`,
    name,
    size: fs.statSync(file).size,
  };
}

export function listArchives(dataDir) {
  const folder = memoryDir(dataDir);
  let names = [];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith('.md'))
    .map((name) => {
      const full = path.join(folder, name);
      const stat = fs.statSync(full);
      return { name, size: stat.size, mtime: stat.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

/** 安全读取记忆文件：只允许 memory 目录下的 .md 文件。 */
export function readArchive(dataDir, name) {
  const base = path.basename(String(name || ''));
  if (!base || !base.endsWith('.md')) return null;
  const full = path.join(memoryDir(dataDir), base);
  try {
    return fs.readFileSync(full, 'utf8');
  } catch {
    return null;
  }
}

export function clearArchives(dataDir) {
  const count = listArchives(dataDir).length;
  fs.rmSync(memoryDir(dataDir), { recursive: true, force: true });
  return count;
}
