const $ = (selector) => document.querySelector(selector);

const els = {
  messages: $('#messages'),
  input: $('#input'),
  composer: $('#composer'),
  send: $('#send'),
  status: $('#status'),
  modelPill: $('#model-pill'),
  mood: $('#mood'),
  turns: $('#turns'),
  memoryCount: $('#memory-count'),
  age: $('#age'),
  memories: $('#memories'),
  refreshMemory: $('#refresh-memory'),
  reset: $('#reset'),
};

const SESSION_KEY = 'animus.session';
let sessionId = localStorage.getItem(SESSION_KEY) || null;
let streaming = false;
let toastTimer = null;

/* ---------------- 基础工具 ---------------- */

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inlineMd(text) {
  const codes = [];
  let out = text.replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  out = out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
  return out;
}

function renderMarkdown(source) {
  const escaped = escapeHtml(source);
  const parts = escaped.split(/```/);
  return parts
    .map((part, index) => {
      if (index % 2 === 1) {
        const body = part.replace(/^[a-zA-Z0-9_-]*\n/, '');
        return `<pre><code>${body.replace(/\n$/, '')}</code></pre>`;
      }
      const paragraphs = part.split(/\n{2,}/);
      return paragraphs
        .map((p) => (p.trim() ? `<p>${inlineMd(p).replace(/\n/g, '<br />')}</p>` : ''))
        .join('');
    })
    .join('');
}

function formatTime(ts) {
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return `今天 ${time}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

function showToast(message) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 6000);
}

function setStatus(kind, label) {
  els.status.className = `status ${kind}`;
  els.status.querySelector('span').textContent = label;
}

function scrollToBottom(force = false) {
  const el = els.messages;
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 180;
  if (force || nearBottom) el.scrollTop = el.scrollHeight;
}

/* ---------------- 状态与记忆面板 ---------------- */

function updateState(state) {
  if (!state) return;
  els.mood.textContent = state.mood || '—';
  for (const key of ['curiosity', 'energy', 'warmth']) {
    const meter = document.querySelector(`.meter[data-key="${key}"]`);
    if (!meter) continue;
    const value = Number(state[key] ?? 0);
    meter.querySelector('i').style.width = `${Math.round(value * 100)}%`;
    meter.querySelector('b').textContent = value.toFixed(2);
  }
  if (typeof state.turns === 'number') els.turns.textContent = String(state.turns);
  if (state.bornAt) {
    const days = Math.max(0, Math.floor((Date.now() - state.bornAt) / 86_400_000));
    els.age.textContent = `第 ${days + 1} 天`;
  }
}

function renderMemories(episodes, total) {
  if (typeof total === 'number') els.memoryCount.textContent = String(total);
  if (!episodes || !episodes.length) {
    els.memories.innerHTML = '<li class="empty">还没有沉淀下来的记忆。</li>';
    return;
  }
  els.memories.innerHTML = episodes
    .map(
      (m) => `<li>${escapeHtml(m.summary)}<time>${formatTime(m.ts)}</time></li>`,
    )
    .join('');
}

async function refreshSide({ scenes = false } = {}) {
  try {
    const res = await fetch('/api/state');
    if (!res.ok) return;
    const data = await res.json();
    updateState(data.state);
    els.memoryCount.textContent = String(data.memoryCount ?? 0);
    if (scenes) renderMemories(data.memories, data.memoryCount);
  } catch {
    /* 面板刷新失败不打扰用户 */
  }
}

async function refreshMemories() {
  try {
    const res = await fetch('/api/memories?limit=6');
    if (!res.ok) return;
    const data = await res.json();
    renderMemories(data.episodes, data.count);
  } catch {
    /* ignore */
  }
}

/* ---------------- 消息渲染 ---------------- */

function removeIntro() {
  const intro = document.getElementById('intro');
  if (intro) intro.remove();
}

function addUserMessage(text) {
  removeIntro();
  const el = document.createElement('div');
  el.className = 'msg user';
  el.innerHTML = `<div class="avatar">你</div><div class="bubble">${escapeHtml(text).replace(/\n/g, '<br />')}</div>`;
  els.messages.appendChild(el);
  scrollToBottom(true);
}

function addAssistantMessage() {
  removeIntro();
  const el = document.createElement('div');
  el.className = 'msg assistant pending';
  el.innerHTML = `
    <div class="avatar">A</div>
    <div class="bubble-wrap">
      <details class="thought" hidden>
        <summary>内心独白</summary>
        <div class="reasoning"></div>
      </details>
      <div class="bubble"></div>
    </div>`;
  els.messages.appendChild(el);
  scrollToBottom(true);
  return {
    el,
    bubble: el.querySelector('.bubble'),
    thought: el.querySelector('.thought'),
    reasoning: el.querySelector('.reasoning'),
  };
}

/** 刷新页面后把服务端保存的这段对话接回来，保持连续性。 */
async function restoreSession() {
  if (!sessionId) return false;
  try {
    const res = await fetch(`/api/session?id=${encodeURIComponent(sessionId)}`);
    if (!res.ok) {
      localStorage.removeItem(SESSION_KEY);
      sessionId = null;
      return false;
    }
    const { session } = await res.json();
    const messages = session?.messages || [];
    if (!messages.length) return false;

    for (const message of messages) {
      if (message.role === 'user') {
        addUserMessage(message.content);
      } else if (message.role === 'assistant' && message.content) {
        const view = addAssistantMessage();
        view.el.classList.remove('pending');
        view.bubble.innerHTML = renderMarkdown(message.content);
        if (message.reasoning) {
          view.thought.hidden = false;
          view.reasoning.textContent = message.reasoning;
          view.thought.querySelector('summary').textContent = `内心独白 · ${message.reasoning.length} 字`;
        }
      }
    }
    scrollToBottom(true);
    return true;
  } catch {
    return false;
  }
}

/* ---------------- SSE ---------------- */

function parseSseChunk(chunk) {
  let event = 'message';
  const dataLines = [];
  for (const line of chunk.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
  }
  if (!dataLines.length) return { event, data: null };
  const raw = dataLines.join('\n');
  try {
    return { event, data: JSON.parse(raw) };
  } catch {
    return { event, data: raw };
  }
}

async function handleStream(response, view) {
  if (!response.body) throw new Error('当前浏览器不支持流式响应');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let renderQueued = false;

  const paint = () => {
    if (view.thought.hidden === false) view.reasoning.textContent = reasoning;
    view.bubble.innerHTML = `${renderMarkdown(content)}<span class="caret"></span>`;
    scrollToBottom();
  };

  const schedulePaint = () => {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      paint();
    });
  };

  const consume = (payload) => {
    switch (payload.event) {
      case 'meta': {
        if (payload.data?.sessionId) {
          sessionId = payload.data.sessionId;
          localStorage.setItem(SESSION_KEY, sessionId);
        }
        break;
      }
      case 'reasoning': {
        reasoning += payload.data?.text || '';
        view.el.classList.remove('pending');
        if (view.thought.hidden) view.thought.hidden = false;
        view.thought.open = true;
        view.thought.querySelector('summary').textContent = `内心独白 · ${reasoning.length} 字`;
        schedulePaint();
        break;
      }
      case 'delta': {
        content += payload.data?.text || '';
        view.el.classList.remove('pending');
        schedulePaint();
        break;
      }
      case 'state': {
        updateState(payload.data);
        break;
      }
      case 'memory': {
        if (payload.data?.memoryCount != null) {
          els.memoryCount.textContent = String(payload.data.memoryCount);
        }
        refreshMemories();
        break;
      }
      case 'done': {
        if (payload.data?.content) content = payload.data.content;
        break;
      }
      case 'error': {
        throw new Error(payload.data?.message || '生成失败');
      }
      default:
        break;
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf('\n\n')) !== -1) {
      const chunk = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      if (chunk.trim()) consume(parseSseChunk(chunk));
    }
  }

  view.el.classList.remove('pending');
  view.bubble.innerHTML = renderMarkdown(content || '（没有收到内容）');
  if (view.thought.open) view.thought.open = false;
  if (!reasoning) view.thought.hidden = true;
  scrollToBottom();
  return content;
}

/* ---------------- 发送 ---------------- */

async function send(text) {
  const message = text.trim();
  if (!message || streaming) return;

  streaming = true;
  els.send.disabled = true;
  setStatus('busy', '正在形成回应');
  els.input.value = '';
  els.input.style.height = 'auto';

  addUserMessage(message);
  const view = addAssistantMessage();

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, sessionId }),
    });

    if (!res.ok) {
      const detail = await res.json().catch(() => ({}));
      throw new Error(detail.error || `请求失败（${res.status}）`);
    }

    await handleStream(res, view);
    setStatus('online', '在线');
    await refreshSide();
  } catch (err) {
    view.el.classList.remove('pending');
    view.bubble.innerHTML = `<p class="error-text">${escapeHtml(err.message || '出了点问题')}</p>`;
    setStatus('error', '连接异常');
    showToast(err.message || '连接失败，请检查模型配置');
  } finally {
    streaming = false;
    els.send.disabled = false;
    els.input.focus();
  }
}

/* ---------------- 事件绑定 ---------------- */

els.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  send(els.input.value);
});

els.input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    send(els.input.value);
  }
});

els.input.addEventListener('input', () => {
  els.input.style.height = 'auto';
  els.input.style.height = `${Math.min(180, els.input.scrollHeight)}px`;
});

for (const button of document.querySelectorAll('.suggestion')) {
  button.addEventListener('click', () => {
    els.input.value = button.textContent;
    send(button.textContent);
  });
}

els.refreshMemory.addEventListener('click', refreshMemories);

els.reset.addEventListener('click', async () => {
  if (streaming) return;
  if (!confirm('确定要清空当前会话吗？长期记忆会保留。')) return;
  try {
    if (sessionId) {
      await fetch('/api/session/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      });
    }
  } catch {
    /* ignore */
  }
  localStorage.removeItem(SESSION_KEY);
  sessionId = null;
  location.reload();
});

/* ---------------- 启动 ---------------- */

async function boot() {
  try {
    const [healthRes, stateRes] = await Promise.all([fetch('/api/health'), fetch('/api/state')]);
    const health = await healthRes.json();
    els.modelPill.textContent = health.model || '未配置模型';
    els.modelPill.title = `${health.baseURL || ''} · ${health.model || ''}`;
    if (!health.hasKey) {
      setStatus('error', '未配置密钥');
      showToast('尚未配置 LLM_API_KEY：复制 .env.example 为 .env 并填入密钥后重启。');
    } else {
      setStatus('online', '在线');
    }
    if (stateRes.ok) {
      const data = await stateRes.json();
      updateState(data.state);
      els.memoryCount.textContent = String(data.memoryCount ?? 0);
      renderMemories(data.memories, data.memoryCount);
    }
  } catch {
    setStatus('error', '服务未连接');
  }
  await restoreSession();
  els.input.focus();
}

boot();
