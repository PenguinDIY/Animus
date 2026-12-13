const $ = (selector) => document.querySelector(selector);

const els = {
  messages: $('#messages'),
  input: $('#input'),
  composer: $('#composer'),
  send: $('#send'),
  status: $('#status'),
  modelSwitch: $('#model-switch'),
  activeModel: $('#active-model'),
  activeProvider: $('#active-provider'),
  modelMenu: $('#model-menu'),
  openSettings: $('#open-settings'),
  mood: $('#mood'),
  turns: $('#turns'),
  memoryCount: $('#memory-count'),
  age: $('#age'),
  memories: $('#memories'),
  refreshMemory: $('#refresh-memory'),
  reset: $('#reset'),
  settingsModal: $('#settings-modal'),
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
  fetchModels: $('#fetch-models'),
  addModelRow: $('#add-model-row'),
  providerStatus: $('#provider-status'),
  deleteProvider: $('#delete-provider'),
  testProvider: $('#test-provider'),
  saveProvider: $('#save-provider'),
};

const SESSION_KEY = 'animus.session';
const PROTOCOL_LABELS = {
  'openai-completions': 'OpenAI Chat Completions',
};

let sessionId = localStorage.getItem(SESSION_KEY) || null;
let streaming = false;
let toastTimer = null;

const settings = {
  providers: [],
  default: null,
  protocols: [],
  editingId: null,
  creating: false,
  dirty: false,
  clearKey: false,
  defaultTouched: false,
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
    .map((m) => `<li>${escapeHtml(m.summary)}<time>${formatTime(m.ts)}</time></li>`)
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

/* ---------------- 模型切换 ---------------- */

function updateModelSwitcher(health) {
  if (!health) return;
  els.activeModel.textContent = health.model || '未配置模型';
  els.activeProvider.textContent = health.providerName
    ? `${health.providerName}${health.provider ? ' · ' + health.provider : ''}`
    : '';
  els.modelSwitch.title = `${health.providerName || ''} ${health.model || ''}`.trim();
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
  return `
    <div class="model-row">
      <input type="radio" name="default-model" ${checked ? 'checked' : ''} aria-label="设为默认模型" />
      <input class="m-id" type="text" placeholder="模型 ID" value="${escapeHtml(model?.id || '')}" spellcheck="false" />
      <input class="m-name" type="text" placeholder="显示名（可选）" value="${escapeHtml(model?.name || '')}" />
      <input class="m-ctx" type="number" min="1" placeholder="上下文" value="${model?.contextWindow || ''}" />
      <button type="button" class="row-remove" title="删除模型">×</button>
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
  els.pId.disabled = true;
  els.pIdHint.textContent = '创建后不可修改';
  els.pBaseurl.value = provider.baseURL;
  els.pProtocol.value = provider.api;
  els.pKey.value = '';
  els.pKey.placeholder = provider.hasKey ? `已保存 ${provider.keyPreview}，留空保持不变` : '输入 API Key';
  els.pKeyHint.textContent = provider.hasKey ? '密钥只保存在本机，接口只返回掩码。' : '尚未保存密钥。';
  els.clearKey.hidden = !provider.hasKey;
  els.deleteProvider.hidden = false;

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
  els.pIdHint.textContent = '留空将根据名称自动生成；创建后不可修改';
  els.pBaseurl.value = '';
  els.pProtocol.value = settings.protocols[0] || 'openai-completions';
  els.pKey.value = '';
  els.pKey.placeholder = '输入 API Key';
  els.pKeyHint.textContent = '密钥只保存在本机，接口只返回掩码。';
  els.clearKey.hidden = true;
  els.deleteProvider.hidden = true;
  renderModelRows([{ id: '', name: '' }], null);
  setProviderStatus('');
  renderProviderItems();
  els.pName.focus();
}

function collectModels() {
  return [...els.modelRows.querySelectorAll('.model-row')]
    .map((row) => {
      const id = row.querySelector('.m-id').value.trim();
      const name = row.querySelector('.m-name').value.trim();
      const contextWindow = Number(row.querySelector('.m-ctx').value);
      return {
        id,
        name: name || id,
        contextWindow: Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : null,
      };
    })
    .filter((model) => model.id);
}

function selectedModelId() {
  const rows = [...els.modelRows.querySelectorAll('.model-row')];
  const checked = rows.find((row) => row.querySelector('input[type="radio"]').checked);
  const target = checked || rows[0];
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

    const existing = new Set(collectModels().map((model) => model.id));
    const defaultId = selectedModelId();
    const merged = collectModels();
    for (const model of data.models) {
      if (!existing.has(model.id)) merged.push(model);
    }
    renderModelRows(merged, defaultId || merged[0]?.id);
    setProviderStatus(`发现 ${data.models.length} 个模型，已合并到列表；保存后生效。`, 'ok');
  } catch (err) {
    setProviderStatus(`${err.message}。可以手动填写模型 ID。`, 'err');
  } finally {
    els.fetchModels.disabled = false;
  }
}

function openSettings() {
  els.settingsModal.hidden = false;
  closeModelMenu();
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
  if (!els.modelMenu.hidden) closeModelMenu();
  else if (!els.settingsModal.hidden) closeSettings();
});

els.openSettings.addEventListener('click', openSettings);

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
  const remove = event.target.closest('.row-remove');
  if (!remove) return;
  const rows = els.modelRows.querySelectorAll('.model-row');
  if (rows.length <= 1) return setProviderStatus('至少保留一个模型', 'err');
  remove.closest('.model-row').remove();
  markDirty();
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
  await restoreSession();
  els.input.focus();
}

boot();
