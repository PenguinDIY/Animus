const SLEEP_SYSTEM = `你是 Animus 的睡眠期记忆整理器。Animus 正在睡觉，需要把最近未整理的对话记忆压缩、合并成少量“核心记忆”。

规则：
- 合并重复或高度相似的记忆，不要保留一次性寒暄和琐碎细节。
- 提炼 1–5 条对“它是谁、它和用户的关系、它正在形成的观点”重要的核心记忆。
- 每条核心记忆是一句第三人称的中文摘要，不超过 80 字。
- 不要编造输入中没有出现的信息。
- 只输出 JSON，不要 Markdown 代码块，格式：
{"core":[{"summary":"...","keywords":["..."],"salience":0.0}],"note":"一句睡眠笔记，不超过40字"}`;

function formatCore(memories) {
  if (!memories.length) return '（暂无）';
  return memories
    .slice(-6)
    .map((memory) => `- ${memory.summary}`)
    .join('\n');
}

function formatPending(memories) {
  return memories
    .map((memory, index) => {
      const when = new Date(memory.ts).toLocaleString('zh-CN', { hour12: false });
      const keywords = memory.keywords?.length ? `（${memory.keywords.join('、')}）` : '';
      return `${index + 1}. [${when}] ${memory.summary}${keywords}`;
    })
    .join('\n');
}

export function parseSleepOutput(text) {
  if (!text) throw new Error('模型没有返回内容');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('模型返回的不是 JSON');
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error('模型返回的 JSON 无法解析');
  }
  const entries = Array.isArray(parsed.core) ? parsed.core : [];
  const core = entries
    .map((entry) => {
      const summary = String(entry?.summary || '').trim().slice(0, 300);
      if (!summary) return null;
      const keywords = Array.isArray(entry.keywords)
        ? entry.keywords.map((keyword) => String(keyword).slice(0, 24)).slice(0, 8)
        : [];
      const salience = Math.min(1, Math.max(0, Number(entry.salience)));
      return {
        summary,
        keywords,
        salience: Number.isFinite(salience) ? salience : 0.7,
      };
    })
    .filter(Boolean)
    .slice(0, 5);

  if (!core.length) throw new Error('模型没有给出可用的核心记忆');
  return {
    core,
    note: String(parsed.note || '').trim().slice(0, 120),
  };
}

/**
 * 调用模型整理一批未整固的记忆。
 * @returns {Promise<{core: Array<{summary:string,keywords:string[],salience:number}>, note:string}>}
 */
export async function consolidateMemories({ llm, name, pending, existingCore = [] }) {
  const response = await llm.complete(
    [
      { role: 'system', content: SLEEP_SYSTEM },
      {
        role: 'user',
        content: `Animus 的名字：${name}
已有的核心记忆：
${formatCore(existingCore)}

最近需要整理的记忆：
${formatPending(pending)}`,
      },
    ],
    { temperature: 0.3, maxTokens: 1200, timeoutMs: 60_000 },
  );
  return parseSleepOutput(response.content || response.reasoning);
}
