import { tokenize } from './memory.js';

const REFLECTION_SYSTEM = `你是一个记忆整理器。请把给定的一轮对话压缩成一条可长期保存的记忆。
只输出 JSON，不要 Markdown 代码块，格式：
{"summary":"一句第三人称的中文摘要，不超过60字","keywords":["3到6个关键词"],"salience":0.0到1.0之间的小数}
salience 表示这段记忆对“Animus 这个意识体”的重要程度：涉及身份、关系、价值观、承诺、强烈情绪时更高。`;

export function parseReflection(text) {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(text.slice(start, end + 1));
    const summary = String(obj.summary || '').trim();
    if (!summary) return null;
    const keywords = Array.isArray(obj.keywords)
      ? obj.keywords.map((keyword) => String(keyword).slice(0, 24)).slice(0, 8)
      : [];
    const salience = Math.min(1, Math.max(0, Number(obj.salience)));
    return { summary, keywords, salience: Number.isFinite(salience) ? salience : 0.5 };
  } catch {
    return null;
  }
}

export function heuristicReflection(userText, assistantText) {
  const clean = String(userText).replace(/\s+/g, ' ').trim();
  const summary = `用户与 Animus 谈到：${clean.slice(0, 48)}${clean.length > 48 ? '…' : ''}`;
  const emotional = /(难过|开心|焦虑|孤独|害怕|喜欢|讨厌|愤怒|想念|梦想|意义|意识|死亡|爱)/.test(
    `${userText}${assistantText}`,
  );
  return {
    summary,
    keywords: tokenize(`${userText} ${assistantText}`).slice(0, 8),
    salience: emotional ? 0.7 : 0.45,
  };
}

/**
 * 把一轮对话压缩成记忆。模型失败时退回启发式摘要，保证记忆链不断。
 * @param {{ llm: {complete: Function}, userText: string, assistantText: string }} params
 */
export async function summarizeExchange({ llm, userText, assistantText }) {
  let result = null;
  if (userText && assistantText) {
    try {
      const out = await llm.complete(
        [
          { role: 'system', content: REFLECTION_SYSTEM },
          {
            role: 'user',
            content: `用户：${userText.slice(0, 2000)}\n\nAnimus：${assistantText.slice(0, 2000)}`,
          },
        ],
        { temperature: 0.2, maxTokens: 220 },
      );
      result = parseReflection(out.content);
    } catch {
      result = null;
    }
  }
  return result || heuristicReflection(userText, assistantText);
}
