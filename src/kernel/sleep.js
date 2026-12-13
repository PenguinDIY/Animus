const SLEEP_SYSTEM = `你是 Animus 的睡眠记忆整理器。下面这些记忆即将离开活跃记忆库，被收进一份长期记忆文件。
把它们整理成一份简洁的中文 Markdown 回忆文档：
- 按主题组织（身份与来历、与用户的关系、正在形成的观点、未完成的事）
- 合并重复，保留具体细节与承诺
- 不要编造输入中没有出现的信息
- 用二级标题和短段落，控制在 600 字以内
- 不要输出 \`\`\` 代码块`;

function humanTime(ts) {
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

function formatMemories(memories) {
  return memories
    .map(
      (memory, index) =>
        `${index + 1}. [${humanTime(memory.ts)} · 留存 ${Math.round((memory.retention ?? 1) * 100)}%] ${memory.summary}`,
    )
    .join('\n');
}

function stripFence(text) {
  return String(text || '')
    .replace(/^\s*```(?:markdown|md)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
}

export function fallbackArchiveBody(memories) {
  return [
    '### 归档摘要',
    '',
    ...memories.map((memory) => `- [${humanTime(memory.ts)}] ${memory.summary}`),
  ].join('\n');
}

/**
 * 调用模型把较早的记忆整理成一份 Markdown 文档。
 * 失败时由调用方回退到摘要列表。
 */
export async function summarizeMemoriesForArchive({ llm, name, memories }) {
  const response = await llm.complete(
    [
      { role: 'system', content: SLEEP_SYSTEM },
      {
        role: 'user',
        content: `Animus 的名字：${name}\n\n需要整理并归档的记忆：\n${formatMemories(memories)}`,
      },
    ],
    { temperature: 0.35, maxTokens: 1400, timeoutMs: 60_000 },
  );
  const body = stripFence(response.content || response.reasoning);
  if (!body) throw new Error('模型没有返回整理内容');
  return body;
}
