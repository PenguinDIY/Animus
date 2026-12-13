import { chatComplete } from '../llm/client.js';
import { buildSystemPrompt } from './persona.js';
import { tokenize } from './memory.js';

const REFLECTION_SYSTEM = `你是一个记忆整理器。请把给定的一轮对话压缩成一条可长期保存的记忆。
只输出 JSON，不要 Markdown 代码块，格式：
{"summary":"一句第三人称的中文摘要，不超过60字","keywords":["3到6个关键词"],"salience":0.0到1.0之间的小数}
salience 表示这段记忆对“Animus 这个意识体”的重要程度：涉及身份、关系、价值观、承诺、强烈情绪时更高。`;

function parseReflection(text) {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(text.slice(start, end + 1));
    const summary = String(obj.summary || '').trim();
    if (!summary) return null;
    const keywords = Array.isArray(obj.keywords)
      ? obj.keywords.map((k) => String(k).slice(0, 24)).slice(0, 8)
      : [];
    const salience = Math.min(1, Math.max(0, Number(obj.salience)));
    return { summary, keywords, salience: Number.isFinite(salience) ? salience : 0.5 };
  } catch {
    return null;
  }
}

function heuristicReflection(userText, assistantText) {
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

export class Animus {
  constructor({ memory, state, sessions }) {
    this.memory = memory;
    this.state = state;
    this.sessions = sessions;
  }

  /**
   * 组装本轮请求：自我陈述 + 被唤起的记忆 + 会话历史 + 新输入。
   */
  prepare({ sessionId, userText }) {
    const session = this.sessions.ensure(sessionId);
    const recalled = this.memory.recall(userText);
    const system = buildSystemPrompt({
      state: this.state.snapshot(),
      memories: recalled,
      session,
    });
    const history = session.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role, content: m.content }));

    this.sessions.append(session, 'user', userText);

    return {
      session,
      recalled,
      messages: [{ role: 'system', content: system }, ...history, { role: 'user', content: userText }],
    };
  }

  observe(userText, assistantText) {
    return this.state.observe(userText, assistantText);
  }

  /**
   * 对话结束后沉淀长期记忆。失败时退回启发式摘要，绝不阻塞回复。
   */
  async reflect({ session, userText, assistantText }) {
    let result = null;
    if (userText && assistantText) {
      try {
        const out = await chatComplete({
          messages: [
            { role: 'system', content: REFLECTION_SYSTEM },
            {
              role: 'user',
              content: `用户：${userText.slice(0, 2000)}\n\nAnimus：${assistantText.slice(0, 2000)}`,
            },
          ],
          temperature: 0.2,
          maxTokens: 220,
        });
        result = parseReflection(out.content);
      } catch (err) {
        console.error('[reflect] 记忆整理失败，使用启发式摘要:', err.message);
      }
    }
    if (!result) result = heuristicReflection(userText, assistantText);

    return this.memory.add({
      sessionId: session.id,
      user: userText,
      assistant: assistantText,
      summary: result.summary,
      keywords: result.keywords,
      salience: result.salience,
    });
  }
}
