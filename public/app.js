const $ = (selector) => document.querySelector(selector);

const els = {
  messages: $('#messages'),
  scrollUp: $('#scroll-up'),
  scrollDown: $('#scroll-down'),
  scrollBottom: $('#scroll-bottom'),
  input: $('#input'),
  composer: $('#composer'),
  send: $('#send'),
  status: $('#status'),
  statusTps: $('#status-tps'),
  statusCache: $('#status-cache'),
  statusContext: $('#status-context'),
  contextPopover: $('#context-popover'),
  modelSwitch: $('#model-switch'),
  activeModel: $('#active-model'),
  activeProvider: $('#active-provider'),
  modelMenu: $('#model-menu'),
  effortSwitch: $('#effort-switch'),
  effortSelect: $('#effort-select'),
  openSettings: $('#open-settings'),
  mood: $('#mood'),
  turns: $('#turns'),
  memoryCount: $('#memory-count'),
  sleeps: $('#sleeps'),
  age: $('#age'),
  memories: $('#memories'),
  refreshMemory: $('#refresh-memory'),
  sleep: $('#sleep'),
  sleepHint: $('#sleep-hint'),
  archiveLink: $('#archive-link'),
  reset: $('#reset'),
  restore: $('#restore'),
  restoreModal: $('#restore-modal'),
  restoreInput: $('#restore-input'),
  restoreConfirm: $('#restore-confirm'),
  settingsModal: $('#settings-modal'),
  settingsModels: $('#settings-models'),
  settingsPersona: $('#settings-persona'),
  settingsStats: $('#settings-stats'),
  statCards: $('#stat-cards'),
  statsSessions: $('#stats-sessions'),
  statsRecent: $('#stats-recent'),
  settingsTabs: document.querySelectorAll('.settings-tab'),
  personaForm: $('#persona-form'),
  personaSelect: $('#persona-select'),
  personaImport: $('#persona-import'),
  personaNew: $('#persona-new'),
  personaDelete: $('#persona-delete'),
  personaName: $('#persona-name'),
  personaTagline: $('#persona-tagline'),
  personaDescription: $('#persona-description'),
  personaPrinciples: $('#persona-principles'),
  personaBoundaries: $('#persona-boundaries'),
  personaStyle: $('#persona-style'),
  personaStatus: $('#persona-status'),
  personaSave: $('#persona-save'),
  personaReset: $('#persona-reset'),
  providerItems: $('#provider-items'),
  addProvider: $('#add-provider'),
  providerForm: $('#provider-form'),
  editorEmpty: $('#editor-empty'),
  editorFields: $('#editor-fields'),
  pName: $('#p-name'),
  pId: $('#p-id'),
  pIdHint: $('#p-id-hint'),
  pBaseurl: $('#p-baseurl'),
  pProtocol: $('#p-protocol'),
  pKey: $('#p-key'),
  pKeyHint: $('#p-key-hint'),
  clearKey: $('#clear-key'),
  modelRows: $('#model-rows'),
  modelPicker: $('#model-picker'),
  pickerList: $('#model-picker-list'),
  pickerSummary: $('#picker-summary'),
  pickerSearch: $('#model-search'),
  pickerClear: $('#picker-clear'),
  pickerCancel: $('#picker-cancel'),
  pickerApply: $('#picker-apply'),
  fetchModels: $('#fetch-models'),
  addModelRow: $('#add-model-row'),
  providerStatus: $('#provider-status'),
  deleteProvider: $('#delete-provider'),
  testProvider: $('#test-provider'),
  saveProvider: $('#save-provider'),
};

const SESSION_PREFIX = 'animus.session';
const PROTOCOL_LABELS = {
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Google Gemini',
};
const EFFORT_LABELS = {
  off: '关',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  max: '最大',
  xhigh: '极高',
};

let sessionKey = SESSION_PREFIX;
let sessionId = null;
let streaming = false;
let sleeping = false;
let toastTimer = null;
let lastHealth = null;
let personaLoaded = false;
let lastContextMetrics = null;

const settings = {
  providers: [],
  default: null,
  protocols: [],
  editingId: null,
  creating: false,
  dirty: false,
  clearKey: false,
  defaultTouched: false,
  picker: null,
  personas: [],
  activePersona: null,
};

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

function formatClock(ts) {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

function formatDateTime(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

function formatLatency(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatNumber(value) {
  if (!Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('zh-CN');
}

function formatRatio(ratio, estimated, source) {
  if (!Number.isFinite(ratio)) return '—';
  const prefix = estimated || source === 'fallback' ? '≈' : '';
  return `${prefix}${formatContextPercent(ratio)}`;
}

function formatContextPercent(ratio) {
  if (!Number.isFinite(ratio)) return '—';
  const percent = ratio * 100;
  if (percent >= 10) return `${percent.toFixed(0)}%`;
  if (percent >= 1) return `${percent.toFixed(1)}%`;
  return `${percent.toFixed(2)}%`;
}

function formatCompactTokens(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return '0';
  if (number >= 1_000_000) return `${(number / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (number >= 1000) return `${(number / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(number));
}

function applyStatusMetrics(data) {
  lastContextMetrics = data || null;
  const tps = Number(data?.tps);
  els.statusTps.querySelector('b').textContent = Number.isFinite(tps)
    ? tps >= 10
      ? String(Math.round(tps))
      : tps.toFixed(1)
    : '—';

  const cacheRate = Number(data?.cacheHitRate);
  els.statusCache.querySelector('b').textContent = Number.isFinite(cacheRate)
    ? `${Math.round(cacheRate * 100)}%`
    : '—';
  els.statusCache.title =
    Number.isFinite(Number(data?.cachedTokens)) && Number.isFinite(Number(data?.promptTokens))
      ? `缓存命中 ${formatNumber(data.cachedTokens)} / ${formatNumber(data.promptTokens)} tokens`
      : '缓存命中率（模型未返回时显示 —）';

  els.statusContext.querySelector('b').textContent = formatContextPercent(data?.contextRatio);
  closeContextPopover();
}

function closeContextPopover() {
  els.contextPopover.hidden = true;
  els.statusContext.setAttribute('aria-expanded', 'false');
}

function renderContextPopover() {
  const data = lastContextMetrics;
  const ratio = Number(data?.contextRatio);
  const breakdown = data?.contextBreakdown;
  if (!data || !Number.isFinite(ratio)) {
    els.contextPopover.innerHTML = '<div class="context-empty">这一轮还没有上下文数据。</div>';
    return;
  }

  const promptTokens = Number(data.promptTokens);
  const windowSize = Number(data.contextWindow);
  const approximate = data.contextEstimated || data.contextWindowSource === 'fallback';
  const totalLabel = `${approximate ? '~' : ''}${formatCompactTokens(promptTokens)} / ${formatCompactTokens(windowSize)}`;

  const rows = breakdown
    ? [
        ['system', '系统提示词', formatCompactTokens(breakdown.system)],
        ['memory', '长期记忆', formatCompactTokens(breakdown.memory)],
        ['runtime', '运行时状态', formatCompactTokens(breakdown.runtime)],
        ['tools', '工具定义', breakdown.tools > 0 ? formatCompactTokens(breakdown.tools) : '未启用'],
        ['conversation', '对话消息', formatCompactTokens(breakdown.conversation)],
        ['other', '其它开销', formatCompactTokens(breakdown.other)],
      ]
    : [['conversation', '对话消息', formatCompactTokens(promptTokens)]];

  els.contextPopover.innerHTML = `
    <div class="context-popover-head">
      <span>上下文已用</span>
      <b>${formatContextPercent(ratio)}</b>
      <span class="context-total">${totalLabel}</span>
    </div>
    <div class="context-bar"><i style="width:${Math.min(100, ratio * 100).toFixed(1)}%"></i></div>
    <ul class="context-legend">
      ${rows
        .map(
          ([key, label, value]) =>
            `<li><i class="dot ${key}"></i>${label}<span>${value}</span></li>`,
        )
        .join('')}
    </ul>`;
}

function applyStatusFromMessage(message) {
  if (!message) return;
  applyStatusMetrics({
    tps: message.tps,
    cacheHitRate: message.cacheHitRate,
    cachedTokens: message.cachedTokens,
    promptTokens: message.promptTokens,
    contextWindow: message.contextWindow,
    contextWindowSource: message.contextWindowSource,
    contextEstimated: message.contextEstimated,
    contextRatio: message.contextRatio,
    contextBreakdown: message.contextBreakdown,
  });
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
  updateScrollControls();
}

function updateScrollControls() {
  const el = els.messages;
  if (!el) return;
  const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
  els.scrollUp.disabled = el.scrollTop <= 4;
  els.scrollDown.disabled = distance <= 8;
  els.scrollBottom.hidden = distance <= 240;
}

function scrollMessagesByPage(direction) {
  const el = els.messages;
  const delta = direction * Math.max(260, Math.round(el.clientHeight * 0.8));
  el.scrollTop = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, el.scrollTop + delta));
  updateScrollControls();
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
  if (typeof state.sleeps === 'number') {
    els.sleeps.textContent = String(state.sleeps);
    els.sleeps.title = state.lastSleepAt
      ? `上次睡眠：${new Date(state.lastSleepAt).toLocaleString('zh-CN', { hour12: false })}`
      : '还没有睡过';
    if (state.lastSleepAt) {
      els.sleepHint.textContent = state.lastSleepNote || `上次睡眠：${formatTime(state.lastSleepAt)}`;
    }
  }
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
    .map((m) => {
      const retention =
        typeof m.retention === 'number' ? ` · 留存 ${Math.round(m.retention * 100)}%` : '';
      return `<li>${m.kind === 'core' ? '<em class="core-tag">核心</em>' : ''}${escapeHtml(m.summary)}<time>${formatTime(m.ts)}${retention}</time></li>`;
    })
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

function addUserMessage(text, ts = Date.now()) {
  removeIntro();
  const el = document.createElement('div');
  el.className = 'msg user';
  el.innerHTML = `<div class="avatar">你</div><div class="bubble-wrap"><div class="bubble">${escapeHtml(text).replace(/\n/g, '<br />')}</div><div class="msg-meta">${formatClock(ts)}</div></div>`;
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
      <div class="msg-meta" hidden></div>
    </div>`;
  els.messages.appendChild(el);
  scrollToBottom(true);
  return {
    el,
    bubble: el.querySelector('.bubble'),
    meta: el.querySelector('.msg-meta'),
    thought: el.querySelector('.thought'),
    reasoning: el.querySelector('.reasoning'),
  };
}

function renderAssistantMeta(metaEl, data) {
  if (!metaEl) return;
  const ts = data.finishedAt || data.ts || Date.now();
  const parts = [formatClock(ts)];
  if (Number.isFinite(data.latencyMs)) parts.push(`回复 ${formatLatency(data.latencyMs)}`);
  const totalTokens = Number(data.usage?.total_tokens ?? data.tokens);
  if (Number.isFinite(totalTokens) && totalTokens > 0) parts.push(`${formatNumber(totalTokens)} tok`);
  if (Number.isFinite(data.contextRatio)) {
    parts.push(
      `<span class="meta-context">上下文 ${formatRatio(
        data.contextRatio,
        data.contextEstimated,
        data.contextWindowSource,
      )}</span>`,
    );
  }
  metaEl.innerHTML = parts.join(' · ');
  metaEl.hidden = false;
}

/** 刷新页面后把服务端保存的这段对话接回来，保持连续性。 */
async function restoreSession() {
  if (!sessionId) return false;
  try {
    const res = await fetch(`/api/session?id=${encodeURIComponent(sessionId)}`);
    if (!res.ok) {
      localStorage.removeItem(sessionKey);
      sessionId = null;
      return false;
    }
    const { session } = await res.json();
    const messages = session?.messages || [];
    if (!messages.length) return false;

    let lastAssistantMessage = null;
    for (const message of messages) {
      if (message.role === 'user') {
        addUserMessage(message.content, message.ts);
      } else if (message.role === 'assistant' && message.content) {
        lastAssistantMessage = message;
        const view = addAssistantMessage();
        view.el.classList.remove('pending');
        view.bubble.innerHTML = renderMarkdown(message.content);
        renderAssistantMeta(view.meta, message);
        if (message.reasoning) {
          view.thought.hidden = false;
          view.reasoning.textContent = message.reasoning;
          view.thought.querySelector('summary').textContent = `内心独白 · ${message.reasoning.length} 字`;
        }
      }
    }
    applyStatusFromMessage(lastAssistantMessage);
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
          localStorage.setItem(sessionKey, sessionId);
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
        renderAssistantMeta(view.meta, payload.data || {});
        applyStatusMetrics(payload.data || {});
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

/* ---------------- 模型切换 ---------------- */

function updateModelSwitcher(health) {
  if (!health) return;
  lastHealth = health;
  els.activeModel.textContent = health.model || '未配置模型';
  els.activeProvider.textContent = health.providerName
    ? `${health.providerName}${health.provider ? ' · ' + health.provider : ''}`
    : '';
  els.modelSwitch.title = `${health.providerName || ''} ${health.model || ''}`.trim();
  if (health.name) {
    const brandName = document.querySelector('.brand-text h1');
    const brandTagline = document.querySelector('.brand-text p');
    if (brandName) brandName.textContent = health.name;
    if (brandTagline) brandTagline.textContent = health.tagline || '';
    document.title = `${health.name} · 正在形成的意识体`;
  }
  renderEffortControl();
}

function activeModelEntry() {
  const providerId = lastHealth?.provider || settings.default?.providerId;
  const modelId = lastHealth?.model || settings.default?.modelId;
  const provider = settings.providers.find((item) => item.id === providerId);
  const model = provider?.models.find((item) => item.id === modelId);
  return { provider, model };
}

function renderEffortControl() {
  const { provider, model } = activeModelEntry();
  const supported = provider?.api === 'openai-completions' || provider?.api === 'openai-responses';
  const levels = supported && model?.reasoningEfforts ? Object.keys(model.reasoningEfforts) : [];
  if (!levels.length) {
    els.effortSwitch.hidden = true;
    return;
  }
  const selected = lastHealth?.reasoningEffort && levels.includes(lastHealth.reasoningEffort)
    ? lastHealth.reasoningEffort
    : levels.includes('off')
      ? 'off'
      : levels[0];
  els.effortSelect.innerHTML = levels
    .map(
      (level) =>
        `<option value="${escapeHtml(level)}" ${level === selected ? 'selected' : ''}>${escapeHtml(
          EFFORT_LABELS[level] || level,
        )}</option>`,
    )
    .join('');
  els.effortSwitch.hidden = false;
}

async function changeReasoningEffort(level) {
  const { provider, model } = activeModelEntry();
  if (!provider || !model) return;
  try {
    const res = await fetch('/api/providers/default', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        providerId: provider.id,
        modelId: model.id,
        reasoningEffort: level,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '切换失败');
    settings.default = data.default;
    updateModelSwitcher(data.health);
    renderModelMenu();
  } catch (err) {
    showToast(err.message);
    renderEffortControl();
  }
}

function closeModelMenu() {
  els.modelMenu.hidden = true;
}

function renderModelMenu() {
  if (!settings.providers.length) {
    els.modelMenu.innerHTML =
      '<div class="model-group-label">还没有配置模型</div><button type="button" class="model-option" data-open-settings="1">打开模型设置</button>';
    return;
  }
  const current = settings.default;
  els.modelMenu.innerHTML = settings.providers
    .map(
      (provider) => `
        <div class="model-group-label">${escapeHtml(provider.name)}</div>
        ${provider.models
          .map(
            (model) => `
              <button type="button" class="model-option ${
                current?.providerId === provider.id && current?.modelId === model.id ? 'active' : ''
              }" data-provider="${escapeHtml(provider.id)}" data-model="${escapeHtml(model.id)}">
                <span>${escapeHtml(model.name || model.id)}</span>
                ${current?.providerId === provider.id && current?.modelId === model.id ? '<span class="check">✓</span>' : ''}
              </button>`,
          )
          .join('')}
      `,
    )
    .join('');
}

async function chooseDefaultModel(providerId, modelId) {
  try {
    const res = await fetch('/api/providers/default', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId, modelId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '切换失败');
    settings.default = data.default;
    updateModelSwitcher(data.health);
    renderModelMenu();
    renderProviderItems();
    closeModelMenu();
  } catch (err) {
    showToast(err.message);
  }
}

/* ---------------- 厂商设置 ---------------- */

async function loadProviders() {
  try {
    const res = await fetch('/api/providers');
    if (!res.ok) return;
    const data = await res.json();
    settings.providers = data.providers || [];
    settings.default = data.default || null;
    settings.protocols = data.protocols || ['openai-completions'];
    fillProtocols();
    renderProviderItems();
    renderModelMenu();
    renderEffortControl();
  } catch {
    /* ignore */
  }
}

function fillProtocols() {
  const protocols = settings.protocols.length ? settings.protocols : ['openai-completions'];
  els.pProtocol.innerHTML = protocols
    .map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(PROTOCOL_LABELS[p] || p)}</option>`)
    .join('');
}

function renderProviderItems() {
  if (!settings.providers.length) {
    els.providerItems.innerHTML = '<p class="provider-empty">还没有厂商</p>';
    return;
  }
  els.providerItems.innerHTML = settings.providers
    .map(
      (provider) => `
        <button type="button" class="provider-item ${settings.editingId === provider.id ? 'active' : ''}" data-provider="${escapeHtml(provider.id)}">
          <b>${escapeHtml(provider.name)}</b>
          <small>${provider.models.length} 个模型 · ${escapeHtml(provider.id)}</small>
        </button>`,
    )
    .join('');
}

function setProviderStatus(message, kind = '') {
  els.providerStatus.hidden = !message;
  els.providerStatus.className = `editor-status ${kind}`;
  els.providerStatus.textContent = message || '';
}

function markDirty() {
  settings.dirty = true;
}

function modelRowHtml(model, checked) {
  const efforts = model?.reasoningEfforts || null;
  const levels = efforts ? Object.keys(efforts) : [];
  const enabled = levels.length > 0;
  const allLevels = ['off', 'low', 'medium', 'high', 'max'];
  for (const level of levels) if (!allLevels.includes(level)) allLevels.push(level);
  const chips = allLevels
    .map(
      (level) => `<label class="chip"><input type="checkbox" class="effort-chip" value="${escapeHtml(
        level,
      )}" ${levels.includes(level) ? 'checked' : ''} />${escapeHtml(EFFORT_LABELS[level] || level)}</label>`,
    )
    .join('');

  return `
    <div class="model-item">
      <div class="model-row">
        <input type="radio" name="default-model" ${checked ? 'checked' : ''} aria-label="设为默认模型" />
        <input class="m-id" type="text" placeholder="模型 ID" value="${escapeHtml(model?.id || '')}" spellcheck="false" />
        <input class="m-name" type="text" placeholder="显示名（可选）" value="${escapeHtml(model?.name || '')}" />
        <input class="m-ctx" type="number" min="1" placeholder="上下文" value="${model?.contextWindow || ''}" />
        <button type="button" class="row-config" title="推理强度" aria-label="推理强度">推理</button>
        <button type="button" class="row-remove" title="删除模型">×</button>
      </div>
      <div class="model-advanced" hidden>
        <label class="efforts-toggle">
          <input type="checkbox" class="m-efforts-enabled" ${enabled ? 'checked' : ''} />
          启用推理强度（OpenAI 兼容 / Responses 生效）
        </label>
        <div class="effort-chips" ${enabled ? '' : 'hidden'}>${chips}</div>
      </div>
    </div>`;
}

function renderModelRows(models, defaultModelId) {
  const list = models?.length ? models : [{ id: '', name: '' }];
  const chosen = defaultModelId || list[0]?.id;
  els.modelRows.innerHTML = list
    .map((model) => modelRowHtml(model, model.id ? model.id === chosen : list.indexOf(model) === 0))
    .join('');
}

function selectProvider(id) {
  const provider = settings.providers.find((item) => item.id === id);
  if (!provider) return;
  if (settings.dirty && !confirm('有未保存的修改，确定切换吗？')) return;

  settings.creating = false;
  settings.editingId = id;
  settings.dirty = false;
  settings.clearKey = false;
  settings.defaultTouched = false;

  els.editorEmpty.hidden = true;
  els.editorFields.hidden = false;
  els.pName.value = provider.name;
  els.pId.value = provider.id;
  els.pId.disabled = false;
  els.pIdHint.textContent = `当前 ID：${provider.id}；修改后默认模型与会话引用会自动迁移。`;
  els.pBaseurl.value = provider.baseURL;
  els.pProtocol.value = provider.api;
  els.pProtocol.disabled = false;
  els.pProtocol.title = '切换协议后，下一轮对话立即生效';
  els.pKey.value = '';
  els.pKey.placeholder = provider.hasKey ? `已保存 ${provider.keyPreview}，留空保持不变` : '输入 API Key';
  els.pKeyHint.textContent = provider.hasKey ? '密钥只保存在本机，接口只返回掩码。' : '尚未保存密钥。';
  els.clearKey.hidden = !provider.hasKey;
  els.deleteProvider.hidden = false;
  closeModelPicker();

  const defaultId =
    settings.default?.providerId === provider.id ? settings.default.modelId : provider.models[0]?.id;
  renderModelRows(provider.models, defaultId);
  setProviderStatus('');
  renderProviderItems();
  els.pName.focus();
}

function newProvider() {
  if (settings.dirty && !confirm('有未保存的修改，确定新建吗？')) return;
  settings.creating = true;
  settings.editingId = null;
  settings.dirty = false;
  settings.clearKey = false;
  settings.defaultTouched = false;

  els.editorEmpty.hidden = true;
  els.editorFields.hidden = false;
  els.pName.value = '';
  els.pId.value = '';
  els.pId.disabled = false;
  els.pIdHint.textContent = '留空将根据名称自动生成；创建后仍可修改。';
  els.pBaseurl.value = '';
  els.pProtocol.value = settings.protocols[0] || 'openai-completions';
  els.pProtocol.disabled = false;
  els.pProtocol.title = '选择该厂商的 API 协议';
  els.pKey.value = '';
  els.pKey.placeholder = '输入 API Key';
  els.pKeyHint.textContent = '密钥只保存在本机，接口只返回掩码。';
  els.clearKey.hidden = true;
  els.deleteProvider.hidden = true;
  closeModelPicker();
  renderModelRows([{ id: '', name: '' }], null);
  setProviderStatus('');
  renderProviderItems();
  els.pName.focus();
}

function collectModels() {
  return [...els.modelRows.querySelectorAll('.model-item')]
    .map((item) => {
      const row = item.querySelector('.model-row');
      const id = row.querySelector('.m-id').value.trim();
      const name = row.querySelector('.m-name').value.trim();
      const contextWindow = Number(row.querySelector('.m-ctx').value);
      const enabled = item.querySelector('.m-efforts-enabled').checked;
      let reasoningEfforts = null;
      if (enabled) {
        const levels = [...item.querySelectorAll('.effort-chip:checked')].map((chip) => chip.value);
        reasoningEfforts = {};
        for (const level of levels) reasoningEfforts[level] = level === 'off' ? null : level;
        if (!Object.keys(reasoningEfforts).length) {
          reasoningEfforts = { off: null, low: 'low', medium: 'medium', high: 'high' };
        }
      }
      return {
        id,
        name: name || id,
        contextWindow: Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : null,
        reasoningEfforts,
      };
    })
    .filter((model) => model.id);
}

function selectedModelId() {
  const items = [...els.modelRows.querySelectorAll('.model-item')];
  const checked = items.find((item) => item.querySelector('input[type="radio"]').checked);
  const target = checked || items[0];
  return target?.querySelector('.m-id').value.trim() || '';
}

async function saveProvider(event) {
  event.preventDefault();
  const name = els.pName.value.trim();
  const baseURL = els.pBaseurl.value.trim();
  const models = collectModels();
  if (!name) return setProviderStatus('请填写厂商名称', 'err');
  if (!baseURL) return setProviderStatus('请填写 Base URL', 'err');
  if (!models.length) return setProviderStatus('至少需要一个模型 ID', 'err');

  const payload = { name, baseURL, models };
  if (settings.creating) {
    payload.api = els.pProtocol.value;
    const id = els.pId.value.trim();
    if (id) payload.id = id;
    if (els.pKey.value.trim()) payload.apiKey = els.pKey.value.trim();
  } else {
    const newId = els.pId.value.trim();
    if (newId && newId !== settings.editingId) payload.newId = newId;
    payload.api = els.pProtocol.value;
    if (els.pKey.value.trim()) payload.apiKey = els.pKey.value.trim();
    if (settings.clearKey) payload.clearApiKey = true;
  }

  els.saveProvider.disabled = true;
  setProviderStatus('保存中…', 'busy');
  try {
    const chosenModelId = selectedModelId();
    const shouldSetDefault = settings.defaultTouched && Boolean(chosenModelId);

    const res = await fetch('/api/providers', {
      method: settings.creating ? 'POST' : 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings.creating ? payload : { id: settings.editingId, ...payload }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '保存失败');

    settings.dirty = false;
    settings.clearKey = false;
    await loadProviders();
    selectProvider(data.provider.id);
    if (chosenModelId) renderModelRows(data.provider.models, chosenModelId);
    setProviderStatus('已保存。下一轮对话立即生效。', 'ok');

    if (shouldSetDefault) {
      await chooseDefaultModel(data.provider.id, chosenModelId);
      setProviderStatus('已保存，并设为默认模型。下一轮对话立即生效。', 'ok');
    }
    const health = await (await fetch('/api/health')).json();
    updateModelSwitcher(health);
  } catch (err) {
    setProviderStatus(err.message, 'err');
  } finally {
    els.saveProvider.disabled = false;
  }
}

async function deleteProviderAction() {
  if (!settings.editingId) return;
  const provider = settings.providers.find((item) => item.id === settings.editingId);
  if (!provider) return;
  if (!confirm(`删除厂商「${provider.name}」？使用它的模型将不可用。`)) return;

  els.deleteProvider.disabled = true;
  try {
    const res = await fetch(`/api/providers?id=${encodeURIComponent(provider.id)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '删除失败');
    settings.dirty = false;
    settings.editingId = null;
    await loadProviders();
    const next = settings.providers.find((item) => item.id === settings.default?.providerId) || settings.providers[0];
    if (next) selectProvider(next.id);
    else newProvider();
    const health = await (await fetch('/api/health')).json();
    updateModelSwitcher(health);
  } catch (err) {
    setProviderStatus(err.message, 'err');
  } finally {
    els.deleteProvider.disabled = false;
  }
}

async function testProviderAction() {
  const modelId = selectedModelId();
  if (!els.pBaseurl.value.trim()) return setProviderStatus('先填写 Base URL', 'err');
  if (!modelId) return setProviderStatus('先填写至少一个模型 ID', 'err');

  els.testProvider.disabled = true;
  setProviderStatus('正在连接模型服务…', 'busy');
  try {
    const payload = {
      baseURL: els.pBaseurl.value.trim(),
      modelId,
    };
    if (settings.creating) payload.api = els.pProtocol.value;
    if (settings.editingId) payload.providerId = settings.editingId;
    if (els.pKey.value.trim()) payload.apiKey = els.pKey.value.trim();
    const res = await fetch('/api/providers/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '测试失败');
    setProviderStatus(`连接正常 · ${data.latencyMs}ms · ${data.model} · 回复「${data.text}」`, 'ok');
  } catch (err) {
    setProviderStatus(err.message, 'err');
  } finally {
    els.testProvider.disabled = false;
  }
}

function closeModelPicker() {
  els.modelPicker.hidden = true;
  settings.picker = null;
  els.pickerSearch.value = '';
}

function openModelPicker(models) {
  const existing = new Set(collectModels().map((model) => model.id));
  settings.picker = {
    models,
    selected: new Set(models.filter((model) => existing.has(model.id)).map((model) => model.id)),
    existing,
  };
  els.modelPicker.hidden = false;
  els.pickerSearch.value = '';
  renderModelPicker('');
}

function renderModelPicker(filter) {
  const picker = settings.picker;
  if (!picker) return;
  const query = String(filter || '').trim().toLowerCase();
  const list = picker.models.filter(
    (model) =>
      !query || model.id.toLowerCase().includes(query) || String(model.name || '').toLowerCase().includes(query),
  );
  els.pickerSummary.textContent = `${picker.selected.size} / ${picker.models.length} 已选 · 取消勾选会从列表移除`;
  els.pickerList.innerHTML =
    list
      .map(
        (model) => `
          <label class="picker-item">
            <input type="checkbox" data-id="${escapeHtml(model.id)}" ${picker.selected.has(model.id) ? 'checked' : ''} />
            <span>${escapeHtml(model.name || model.id)}</span>
            <small>${escapeHtml(model.id)}</small>
          </label>`,
      )
      .join('') || '<p class="provider-empty">没有匹配的模型</p>';
}

async function fetchProviderModels() {
  if (!els.pBaseurl.value.trim()) return setProviderStatus('先填写 Base URL', 'err');
  els.fetchModels.disabled = true;
  setProviderStatus('正在拉取模型列表…', 'busy');
  try {
    const payload = { baseURL: els.pBaseurl.value.trim() };
    if (settings.editingId) payload.providerId = settings.editingId;
    if (els.pKey.value.trim()) payload.apiKey = els.pKey.value.trim();
    const res = await fetch('/api/providers/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '拉取失败');

    openModelPicker(data.models);
    setProviderStatus(`找到 ${data.models.length} 个模型，请勾选后点「更新列表」。`, 'ok');
  } catch (err) {
    setProviderStatus(`${err.message}。可以手动填写模型 ID。`, 'err');
  } finally {
    els.fetchModels.disabled = false;
  }
}

function splitLines(value) {
  return String(value || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function setPersonaStatus(message, kind = '') {
  els.personaStatus.hidden = !message;
  els.personaStatus.className = `editor-status ${kind}`;
  els.personaStatus.textContent = message || '';
}

function fillPersona(persona) {
  els.personaName.value = persona.name || '';
  els.personaTagline.value = persona.tagline || '';
  els.personaDescription.value = persona.description || '';
  els.personaPrinciples.value = (persona.principles || []).join('\n');
  els.personaBoundaries.value = (persona.boundaries || []).join('\n');
  els.personaStyle.value = (persona.style || []).join('\n');
}

async function loadPersona({ force = false } = {}) {
  if (personaLoaded && !force) return;
  try {
    const res = await fetch('/api/persona');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '读取人格失败');
    fillPersona(data.persona);
    personaLoaded = true;
    setPersonaStatus('');
  } catch (err) {
    setPersonaStatus(err.message, 'err');
  }
}

function renderPersonaPresets() {
  els.personaSelect.innerHTML = settings.personas
    .map(
      (preset) =>
        `<option value="${escapeHtml(preset.id)}">${escapeHtml(preset.name)}</option>`,
    )
    .join('');
  if (settings.activePersona) els.personaSelect.value = settings.activePersona;
  els.personaDelete.disabled = settings.personas.length <= 1;
}

async function loadPersonas() {
  try {
    const res = await fetch('/api/personas');
    const data = await res.json();
    if (!res.ok) return;
    settings.personas = data.presets || [];
    settings.activePersona = data.active;
    renderPersonaPresets();
  } catch {
    /* ignore */
  }
}

function reloadApp() {
  sessionId = null;
  location.reload();
}

async function switchPersona(id) {
  if (!id || id === settings.activePersona) return;
  try {
    const res = await fetch('/api/personas/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '切换失败');
    reloadApp();
  } catch (err) {
    showToast(err.message);
    renderPersonaPresets();
  }
}

async function importBuiltinPersonas() {
  els.personaImport.disabled = true;
  setPersonaStatus('正在导入内置人设…', 'busy');
  try {
    const res = await fetch('/api/personas/import', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '导入失败');
    await loadPersonas();
    if (!data.installed.length) {
      setPersonaStatus('内置人设已经全部存在。', 'ok');
    } else {
      const names = data.installed
        .map((id) => settings.personas.find((preset) => preset.id === id)?.name || id)
        .join('、');
      setPersonaStatus(`已导入：${names}。可在上方下拉切换。`, 'ok');
    }
  } catch (err) {
    setPersonaStatus(err.message, 'err');
  } finally {
    els.personaImport.disabled = false;
  }
}

async function createPersona() {
  const name = prompt('新人格的名称', '新人格');
  if (!name || !name.trim()) return;
  const payload = {
    name: name.trim(),
    tagline: els.personaTagline.value.trim(),
    description: els.personaDescription.value.trim(),
    principles: splitLines(els.personaPrinciples.value),
    boundaries: splitLines(els.personaBoundaries.value),
    style: splitLines(els.personaStyle.value),
    cloneCurrent: true,
  };
  els.personaNew.disabled = true;
  try {
    const res = await fetch('/api/personas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '新建失败');
    reloadApp();
  } catch (err) {
    setPersonaStatus(err.message, 'err');
    els.personaNew.disabled = false;
  }
}

async function deletePersona() {
  const preset = settings.personas.find((item) => item.id === settings.activePersona);
  if (!preset) return;
  if (
    !confirm(
      `删除人格「${preset.name}」？它的记忆、会话和记忆文件都会删除，且不可撤销。`,
    )
  ) {
    return;
  }
  els.personaDelete.disabled = true;
  try {
    const res = await fetch(`/api/personas?id=${encodeURIComponent(preset.id)}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '删除失败');
    reloadApp();
  } catch (err) {
    setPersonaStatus(err.message, 'err');
    els.personaDelete.disabled = false;
  }
}

async function savePersona(event) {
  event.preventDefault();
  const payload = {
    name: els.personaName.value.trim(),
    tagline: els.personaTagline.value.trim(),
    description: els.personaDescription.value.trim(),
    principles: splitLines(els.personaPrinciples.value),
    boundaries: splitLines(els.personaBoundaries.value),
    style: splitLines(els.personaStyle.value),
  };
  if (!payload.name) return setPersonaStatus('名称不能为空', 'err');

  els.personaSave.disabled = true;
  setPersonaStatus('保存中…', 'busy');
  try {
    const res = await fetch('/api/persona', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '保存失败');
    fillPersona(data.persona);
    personaLoaded = true;
    updateModelSwitcher(data.health);
    await loadPersonas();
    setPersonaStatus('已保存。下一轮对话会使用新的人格。', 'ok');
  } catch (err) {
    setPersonaStatus(err.message, 'err');
  } finally {
    els.personaSave.disabled = false;
  }
}

async function resetPersona() {
  if (!confirm('恢复默认人格？当前修改会丢失，长期记忆不受影响。')) return;
  els.personaReset.disabled = true;
  try {
    const res = await fetch('/api/persona/reset', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '恢复失败');
    fillPersona(data.persona);
    personaLoaded = true;
    updateModelSwitcher(data.health);
    setPersonaStatus('已恢复默认人格。', 'ok');
  } catch (err) {
    setPersonaStatus(err.message, 'err');
  } finally {
    els.personaReset.disabled = false;
  }
}

function statCard(label, value, sub, accent = false) {
  return `<div class="stat-card ${accent ? 'accent' : ''}">
    <div class="label">${escapeHtml(label)}</div>
    <div class="value">${escapeHtml(String(value))}</div>
    <div class="sub">${escapeHtml(String(sub))}</div>
  </div>`;
}

function renderStats(data) {
  const totals = data.totals || {};
  const context = data.context || {};
  const last = data.recent?.[0];
  const contextSub = Number.isFinite(context.ratio)
    ? `${formatNumber(context.promptTokens)} / ${formatNumber(context.window)} tokens${
        context.source === 'fallback' || context.estimated ? '（估算）' : ''
      }`
    : '尚未配置模型上下文窗口';

  els.statCards.innerHTML = [
    statCard('对话轮数', totals.turns ?? 0, `${totals.messages ?? 0} 条消息`),
    statCard('会话', data.sessions ?? 0, '当前人格'),
    statCard('平均回复', formatLatency(totals.avgLatencyMs), '仅统计有计时的轮次'),
    statCard('最近回复', formatLatency(totals.lastLatencyMs), last ? formatDateTime(last.ts) : '还没有计时数据'),
    statCard('累计 tokens', formatNumber(totals.totalTokens ?? 0), '来自模型返回的 usage'),
    statCard('上下文使用', formatRatio(context.ratio, context.estimated, context.source), contextSub, true),
  ].join('');

  const sessionRows = (data.perSession || [])
    .map(
      (session) => `<tr>
        <td class="title" title="${escapeHtml(session.title)}">${escapeHtml(session.title)}</td>
        <td>${session.messages}</td>
        <td>${session.turns}</td>
        <td>${formatLatency(session.avgLatencyMs)}</td>
        <td class="${Number(session.contextRatio) > 0.8 ? 'ratio-high' : ''}">${formatRatio(
          session.contextRatio,
          session.contextEstimated,
          session.contextWindowSource,
        )}</td>
        <td>${formatDateTime(session.updatedAt)}</td>
      </tr>`,
    )
    .join('');
  els.statsSessions.innerHTML = `
    <thead><tr><th>会话</th><th>消息</th><th>轮数</th><th>平均回复</th><th>最近上下文</th><th>更新时间</th></tr></thead>
    <tbody>${sessionRows || '<tr><td colspan="6" class="empty">还没有会话数据</td></tr>'}</tbody>`;

  const recentRows = (data.recent || [])
    .map(
      (item) => `<tr>
        <td>${formatDateTime(item.ts)}</td>
        <td class="title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</td>
        <td>${formatLatency(item.latencyMs)}</td>
        <td>${formatNumber(item.tokens)}</td>
        <td class="${Number(item.contextRatio) > 0.8 ? 'ratio-high' : ''}">${formatRatio(
          item.contextRatio,
          item.contextEstimated,
          item.contextWindowSource,
        )}</td>
      </tr>`,
    )
    .join('');
  els.statsRecent.innerHTML = `
    <thead><tr><th>时间</th><th>会话</th><th>回复耗时</th><th>tokens</th><th>上下文</th></tr></thead>
    <tbody>${recentRows || '<tr><td colspan="5" class="empty">还没有对话数据</td></tr>'}</tbody>`;
}

async function loadStats() {
  els.statCards.innerHTML = statCard('加载中', '…', '正在读取统计数据');
  try {
    const res = await fetch('/api/stats');
    if (!res.ok) throw new Error('读取统计失败');
    renderStats(await res.json());
  } catch (err) {
    els.statCards.innerHTML = statCard('统计不可用', '—', err.message);
    els.statsSessions.innerHTML = '';
    els.statsRecent.innerHTML = '';
  }
}

function switchSettingsTab(tab) {
  for (const button of els.settingsTabs) {
    button.classList.toggle('active', button.dataset.tab === tab);
  }
  els.settingsModels.hidden = tab !== 'models';
  els.settingsPersona.hidden = tab !== 'persona';
  els.settingsStats.hidden = tab !== 'stats';
  if (tab === 'persona') {
    loadPersona();
    loadPersonas();
  }
  if (tab === 'stats') loadStats();
}

function openSettings() {
  els.settingsModal.hidden = false;
  personaLoaded = false;
  closeModelMenu();
  switchSettingsTab('models');
  loadProviders().then(() => {
    const preferred =
      settings.providers.find((item) => item.id === settings.default?.providerId) || settings.providers[0];
    if (preferred) selectProvider(preferred.id);
    else newProvider();
  });
}

function closeSettings() {
  if (settings.dirty && !confirm('有未保存的修改，确定关闭吗？')) return;
  settings.dirty = false;
  els.settingsModal.hidden = true;
}

/* ---------------- 睡眠 ---------------- */

async function putToSleep() {
  if (sleeping || streaming) return;
  sleeping = true;
  els.sleep.disabled = true;
  els.sleepHint.textContent = '正在整理记忆…';
  setStatus('busy', '睡眠中');
  try {
    const res = await fetch('/api/sleep', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '睡眠失败');

    updateState(data.state);
    els.memoryCount.textContent = String(data.memoryCount ?? 0);
    await refreshMemories();
    const seconds = (data.durationMs / 1000).toFixed(1);
    const parts = [`保留 ${data.retained ?? data.memoryCount} 条记忆`];
    if (data.archived) parts.push(`归档 ${data.archived} 条`);
    els.sleepHint.textContent = `${parts.join(' · ')} · ${seconds}s`;

    if (data.archiveFile && data.archiveName) {
      els.archiveLink.href = `/api/archive?name=${encodeURIComponent(data.archiveName)}`;
      els.archiveLink.title = `data/${data.archiveFile}`;
      els.archiveLink.hidden = false;
    }
    if (data.warning) {
      setStatus('error', '部分完成');
      showToast(data.warning);
    } else {
      setStatus('online', '在线');
    }
  } catch (err) {
    els.sleepHint.textContent = err.message || '睡眠失败';
    setStatus('error', '睡眠失败');
    showToast(err.message || '睡眠失败');
  } finally {
    sleeping = false;
    els.sleep.disabled = false;
  }
}

async function loadArchiveLink() {
  try {
    const res = await fetch('/api/archives');
    if (!res.ok) return;
    const data = await res.json();
    const latest = data.files?.[0];
    if (!latest) return;
    els.archiveLink.href = `/api/archive?name=${encodeURIComponent(latest.name)}`;
    els.archiveLink.title = `memory/${latest.name}`;
    els.archiveLink.hidden = false;
  } catch {
    /* ignore */
  }
}

/* ---------------- 还原 ---------------- */

function openRestore() {
  if (sleeping) {
    showToast('Animus 正在睡觉，等它醒来再还原。');
    return;
  }
  els.restoreInput.value = '';
  els.restoreConfirm.disabled = true;
  els.restoreModal.hidden = false;
  els.restoreInput.focus();
}

function closeRestore() {
  els.restoreModal.hidden = true;
}

async function executeRestore() {
  els.restoreConfirm.disabled = true;
  try {
    const res = await fetch('/api/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: 'CLEAR' }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '还原失败');
    localStorage.removeItem(sessionKey);
    sessionId = null;
    location.reload();
  } catch (err) {
    showToast(err.message || '还原失败');
    els.restoreConfirm.disabled = false;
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
els.sleep.addEventListener('click', putToSleep);

els.scrollUp.addEventListener('click', () => scrollMessagesByPage(-1));
els.scrollDown.addEventListener('click', () => scrollMessagesByPage(1));
els.scrollBottom.addEventListener('click', () => scrollToBottom(true));
els.messages.addEventListener('scroll', updateScrollControls, { passive: true });
window.addEventListener('resize', updateScrollControls);

els.statusContext.addEventListener('click', (event) => {
  event.stopPropagation();
  if (els.contextPopover.hidden) {
    renderContextPopover();
    els.contextPopover.hidden = false;
    els.statusContext.setAttribute('aria-expanded', 'true');
  } else {
    closeContextPopover();
  }
});

document.addEventListener('click', (event) => {
  if (!els.contextPopover.hidden && !els.contextPopover.contains(event.target)) {
    closeContextPopover();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.contextPopover.hidden) closeContextPopover();
});

document.addEventListener('keydown', (event) => {
  if (!els.settingsModal.hidden || !els.restoreModal.hidden) return;
  if (event.target instanceof Element && event.target.closest('input, textarea, select')) return;
  if (event.key === 'PageUp') {
    event.preventDefault();
    scrollMessagesByPage(-1);
  } else if (event.key === 'PageDown') {
    event.preventDefault();
    scrollMessagesByPage(1);
  }
});

els.restore.addEventListener('click', openRestore);
els.restoreInput.addEventListener('input', () => {
  els.restoreConfirm.disabled = els.restoreInput.value.trim() !== '清除';
});
els.restoreConfirm.addEventListener('click', executeRestore);
els.restoreModal.addEventListener('click', (event) => {
  if (event.target.closest('[data-close-restore]')) closeRestore();
});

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
  localStorage.removeItem(sessionKey);
  sessionId = null;
  location.reload();
});

els.modelSwitch.addEventListener('click', (event) => {
  event.stopPropagation();
  if (els.modelMenu.hidden) {
    renderModelMenu();
    els.modelMenu.hidden = false;
  } else {
    closeModelMenu();
  }
});

els.modelMenu.addEventListener('click', (event) => {
  const option = event.target.closest('.model-option');
  if (!option) return;
  if (option.dataset.openSettings) {
    closeModelMenu();
    openSettings();
    return;
  }
  chooseDefaultModel(option.dataset.provider, option.dataset.model);
});

document.addEventListener('click', (event) => {
  if (!els.modelMenu.hidden && !els.modelMenu.contains(event.target)) closeModelMenu();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!els.restoreModal.hidden) closeRestore();
  else if (settings.picker) closeModelPicker();
  else if (!els.modelMenu.hidden) closeModelMenu();
  else if (!els.settingsModal.hidden) closeSettings();
});

els.openSettings.addEventListener('click', openSettings);

for (const tab of els.settingsTabs) {
  tab.addEventListener('click', () => switchSettingsTab(tab.dataset.tab));
}

els.personaForm.addEventListener('submit', savePersona);
els.personaReset.addEventListener('click', resetPersona);
els.personaSelect.addEventListener('change', () => switchPersona(els.personaSelect.value));
els.personaImport.addEventListener('click', importBuiltinPersonas);
els.personaNew.addEventListener('click', createPersona);
els.personaDelete.addEventListener('click', deletePersona);

els.settingsModal.addEventListener('click', (event) => {
  if (event.target.hasAttribute('data-close') || event.target.closest('[data-close]')) closeSettings();
});

els.providerItems.addEventListener('click', (event) => {
  const item = event.target.closest('.provider-item');
  if (item) selectProvider(item.dataset.provider);
});

els.addProvider.addEventListener('click', newProvider);
els.providerForm.addEventListener('submit', saveProvider);

els.providerForm.addEventListener('input', (event) => {
  markDirty();
  if (event.target === els.pKey) {
    settings.clearKey = false;
    els.clearKey.hidden = true;
  }
  if (event.target.matches('input[name="default-model"]')) settings.defaultTouched = true;
});

els.addModelRow.addEventListener('click', () => {
  const wrap = document.createElement('div');
  wrap.innerHTML = modelRowHtml({ id: '', name: '' }, false);
  els.modelRows.appendChild(wrap.firstElementChild);
  markDirty();
});

els.modelRows.addEventListener('click', (event) => {
  const config = event.target.closest('.row-config');
  if (config) {
    const advanced = config.closest('.model-item').querySelector('.model-advanced');
    advanced.hidden = !advanced.hidden;
    config.classList.toggle('active', !advanced.hidden);
    return;
  }
  const remove = event.target.closest('.row-remove');
  if (!remove) return;
  const items = els.modelRows.querySelectorAll('.model-item');
  if (items.length <= 1) return setProviderStatus('至少保留一个模型', 'err');
  remove.closest('.model-item').remove();
  markDirty();
});

els.modelRows.addEventListener('change', (event) => {
  if (!event.target.matches('.m-efforts-enabled')) return;
  const item = event.target.closest('.model-item');
  const chips = item.querySelector('.effort-chips');
  chips.hidden = !event.target.checked;
  if (event.target.checked && !item.querySelector('.effort-chip:checked')) {
    for (const level of ['off', 'low', 'medium', 'high']) {
      const chip = item.querySelector(`.effort-chip[value="${level}"]`);
      if (chip) chip.checked = true;
    }
  }
});

els.pickerSearch.addEventListener('input', () => renderModelPicker(els.pickerSearch.value));

els.pickerList.addEventListener('change', (event) => {
  const checkbox = event.target.closest('input[type="checkbox"]');
  if (!checkbox || !settings.picker) return;
  if (checkbox.checked) settings.picker.selected.add(checkbox.dataset.id);
  else settings.picker.selected.delete(checkbox.dataset.id);
  els.pickerSummary.textContent = `${settings.picker.selected.size} / ${settings.picker.models.length} 已选 · 取消勾选会从列表移除`;
});

els.pickerClear.addEventListener('click', () => {
  if (!settings.picker) return;
  settings.picker.selected.clear();
  renderModelPicker(els.pickerSearch.value);
});

els.pickerCancel.addEventListener('click', () => {
  closeModelPicker();
  setProviderStatus('已取消导入，模型列表未变。');
});

els.pickerApply.addEventListener('click', () => {
  const picker = settings.picker;
  if (!picker) return;
  const chosen = selectedModelId();
  const discovered = new Set(picker.models.map((model) => model.id));
  const kept = collectModels().filter((model) => !discovered.has(model.id));
  const added = picker.models.filter((model) => picker.selected.has(model.id));
  const merged = [...kept, ...added];
  if (!merged.length) {
    setProviderStatus('至少保留一个模型', 'err');
    return;
  }
  renderModelRows(merged, chosen || merged[0]?.id);
  markDirty();
  setProviderStatus(
    `已并入 ${added.length} 个模型，保留 ${kept.length} 个未列出的已配置模型。保存后生效。`,
    'ok',
  );
  closeModelPicker();
});

els.effortSelect.addEventListener('change', () => {
  changeReasoningEffort(els.effortSelect.value);
});

els.deleteProvider.addEventListener('click', deleteProviderAction);
els.testProvider.addEventListener('click', testProviderAction);
els.fetchModels.addEventListener('click', fetchProviderModels);

els.clearKey.addEventListener('click', () => {
  settings.clearKey = true;
  els.clearKey.hidden = true;
  els.pKeyHint.textContent = '保存后将清除已保存的密钥。';
  markDirty();
});

/* ---------------- 启动 ---------------- */

async function boot() {
  try {
    const [healthRes, stateRes] = await Promise.all([fetch('/api/health'), fetch('/api/state')]);
    const health = await healthRes.json();
    updateModelSwitcher(health);
    sessionKey = `${SESSION_PREFIX}.${health.personaId || 'default'}`;
    const storedSession = localStorage.getItem(sessionKey);
    const legacySession = localStorage.getItem(SESSION_PREFIX);
    if (storedSession) {
      sessionId = storedSession;
    } else if (health.personaId === 'default' && legacySession) {
      sessionId = legacySession;
      localStorage.setItem(sessionKey, legacySession);
      localStorage.removeItem(SESSION_PREFIX);
    }
    if (!health.hasKey) {
      setStatus('error', '未配置密钥');
      showToast('尚未配置模型密钥：点击右上角设置添加厂商，或复制 .env.example 为 .env。');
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
  await loadProviders();
  const restored = await restoreSession();
  if (!restored) {
    try {
      const stats = await (await fetch('/api/stats')).json();
      if (stats.recent?.[0]) applyStatusMetrics(stats.recent[0]);
    } catch {
      /* ignore */
    }
  }
  await loadArchiveLink();
  updateScrollControls();
  els.input.focus();
}

boot();
