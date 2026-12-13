import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

export class SessionStore {
  constructor(dir = config.dataDir) {
    this.dir = dir;
    this.file = path.join(dir, 'sessions.json');
    this.sessions = new Map();
    this._saveTimer = null;
    this._load();
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const s of raw?.sessions || []) {
        if (s?.id) this.sessions.set(s.id, s);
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
        .slice(0, config.session.maxSessions);
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions: list }, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[sessions] 持久化失败:', err.message);
    }
  }

  get(id) {
    return id ? this.sessions.get(id) : undefined;
  }

  ensure(id) {
    let session = id ? this.sessions.get(id) : undefined;
    if (session) return session;
    session = {
      id: crypto.randomUUID(),
      title: '未命名对话',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
    };
    this.sessions.set(session.id, session);
    this._scheduleSave();
    return session;
  }

  append(session, role, content, extra = {}) {
    session.messages.push({ role, content, ts: Date.now(), ...extra });
    if (session.messages.length > config.session.maxMessages) {
      session.messages = session.messages.slice(-config.session.maxMessages);
    }
    session.updatedAt = Date.now();
    if (session.title === '未命名对话' && role === 'user') {
      session.title = content.replace(/\s+/g, ' ').trim().slice(0, 24) || '未命名对话';
    }
    this._scheduleSave();
  }

  reset(id) {
    const session = this.sessions.get(id);
    if (!session) return null;
    session.messages = [];
    session.updatedAt = Date.now();
    this._scheduleSave();
    return session;
  }

  list() {
    return [...this.sessions.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => ({
        id: s.id,
        title: s.title,
        updatedAt: s.updatedAt,
        messages: s.messages.length,
      }));
  }
}
