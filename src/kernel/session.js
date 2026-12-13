import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class SessionStore {
  constructor(options = {}) {
    this.dir = options.dir || 'data';
    this.file = path.join(this.dir, 'sessions.json');
    this.maxMessages = options.maxMessages ?? 40;
    this.maxSessions = options.maxSessions ?? 100;
    this.clock = options.clock || Date.now;
    this.sessions = new Map();
    this._saveTimer = null;
    this._load();
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const session of raw?.sessions || []) {
        if (session?.id) this.sessions.set(session.id, session);
      }
    } catch {
      /* first run */
    }
  }

  _scheduleSave() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.flush(), 250);
    this._saveTimer.unref?.();
  }

  flush() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const list = [...this.sessions.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, this.maxSessions);
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions: list }, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[animus:sessions] 持久化失败:', err.message);
    }
  }

  get(id) {
    return id ? this.sessions.get(id) : undefined;
  }

  ensure(id) {
    let session = id ? this.sessions.get(id) : undefined;
    if (session) return session;
    const now = this.clock();
    session = {
      id: crypto.randomUUID(),
      title: '未命名对话',
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    this.sessions.set(session.id, session);
    this._scheduleSave();
    return session;
  }

  append(session, role, content, extra = {}) {
    session.messages.push({ role, content, ts: this.clock(), ...extra });
    if (session.messages.length > this.maxMessages) {
      session.messages = session.messages.slice(-this.maxMessages);
    }
    session.updatedAt = this.clock();
    if (session.title === '未命名对话' && role === 'user') {
      session.title = content.replace(/\s+/g, ' ').trim().slice(0, 24) || '未命名对话';
    }
    this._scheduleSave();
  }

  reset(id) {
    const session = this.sessions.get(id);
    if (!session) return null;
    session.messages = [];
    session.updatedAt = this.clock();
    this._scheduleSave();
    return session;
  }

  delete(id) {
    const removed = this.sessions.delete(id);
    if (removed) this._scheduleSave();
    return removed;
  }

  /** 清空所有会话，并立即落盘。 */
  clear() {
    const count = this.sessions.size;
    this.sessions.clear();
    this.flush();
    return count;
  }

  /** 厂商 ID 变更后，迁移历史消息里的引用。 */
  renameProvider(oldId, newId) {
    let changed = false;
    for (const session of this.sessions.values()) {
      for (const message of session.messages) {
        if (message.providerId === oldId) {
          message.providerId = newId;
          changed = true;
        }
      }
      if (changed) session.updatedAt = this.clock();
    }
    if (changed) this._scheduleSave();
    return changed;
  }

  list() {
    return [...this.sessions.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((session) => ({
        id: session.id,
        title: session.title,
        updatedAt: session.updatedAt,
        messages: session.messages.length,
      }));
  }
}
