import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type AppBundle } from '../apps/api/src/app.js';
import { config } from '../apps/api/src/config.js';
import { sha256Hex } from '../apps/api/src/security/crypto.js';
import { LocalStorageProvider } from '../apps/api/src/storage/local.js';

interface UserRec {
  id: string;
  username: string;
  display_name: string | null;
  role: 'user' | 'admin';
  auth_provider: string;
  is_active: boolean;
  created_at: Date;
}

interface SessionRec {
  id: string;
  user_id: string;
  token_hash: string;
  csrf_token: string;
  expires_at: Date;
}

interface TagRec {
  id: string;
  user_id: string;
  parent_id: string | null;
  name: string;
  normalized_name: string;
  is_manual: boolean;
  is_favorite: boolean;
  sort_order: number;
  created_at: Date;
  updated_at: Date;
}

interface MemoRec {
  id: string;
  user_id: string;
  custom_title: string | null;
  auto_title: string;
  content_html: string;
  content_text: string;
  schema_version: number;
  revision: number;
  content_hash: string;
  source: string;
  is_imported: boolean;
  external_ai_allowed: boolean;
  created_at: Date;
  updated_at: Date;
  trashed_at: Date | null;
}

interface MemoTagRec {
  memo_id: string;
  tag_id: string;
  source: 'body' | 'manual' | 'folder' | 'import' | 'ingest';
  created_at: Date;
}

class InMemoryMoaDb {
  users = new Map<string, UserRec>();
  sessions = new Map<string, SessionRec>();
  tags = new Map<string, TagRec>();
  memos = new Map<string, MemoRec>();
  memoTags: MemoTagRec[] = [];

  private snapshot() {
    return {
      tags: new Map([...this.tags.entries()].map(([k, v]) => [k, { ...v }])),
      memos: new Map([...this.memos.entries()].map(([k, v]) => [k, { ...v }])),
      memoTags: this.memoTags.map((mt) => ({ ...mt })),
    };
  }

  private txStack: Array<ReturnType<InMemoryMoaDb['snapshot']>> = [];

  async query(rawSql: string, params: unknown[] = []): Promise<{ rows: unknown[]; rowCount: number }> {
    const sql = rawSql.replace(/\s+/g, ' ').trim();

    if (sql === 'BEGIN') {
      this.txStack.push(this.snapshot());
      return { rows: [], rowCount: 0 };
    }
    if (sql === 'COMMIT') {
      this.txStack.pop();
      return { rows: [], rowCount: 0 };
    }
    if (sql === 'ROLLBACK') {
      const prev = this.txStack.pop();
      if (prev) {
        this.tags = prev.tags;
        this.memos = prev.memos;
        this.memoTags = prev.memoTags;
      }
      return { rows: [], rowCount: 0 };
    }

    // Session lookup
    if (sql.includes('FROM sessions s JOIN users u')) {
      const tokenHash = String(params[0]);
      const sess = [...this.sessions.values()].find(
        (s) => s.token_hash === tokenHash && s.expires_at > new Date(),
      );
      if (!sess) return { rows: [], rowCount: 0 };
      const u = this.users.get(sess.user_id);
      if (!u) return { rows: [], rowCount: 0 };
      return {
        rows: [
          {
            session_id: sess.id,
            csrf_token: sess.csrf_token,
            user_id: u.id,
            username: u.username,
            display_name: u.display_name,
            role: u.role,
            auth_provider: u.auth_provider,
            is_active: u.is_active,
            created_at: u.created_at,
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.startsWith('UPDATE sessions SET last_seen_at')) {
      return { rows: [], rowCount: 0 };
    }

    // Tags: listUserTagsFlat
    if (sql.startsWith('SELECT id, user_id, parent_id, name, normalized_name, is_manual')) {
      const userId = String(params[0]);
      const rows = [...this.tags.values()]
        .filter((t) => t.user_id === userId)
        .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'ko'));
      return { rows, rowCount: rows.length };
    }

    if (sql === 'SELECT id, parent_id, name FROM tags WHERE user_id = $1') {
      const userId = String(params[0]);
      const rows = [...this.tags.values()]
        .filter((t) => t.user_id === userId)
        .map((t) => ({ id: t.id, parent_id: t.parent_id, name: t.name }));
      return { rows, rowCount: rows.length };
    }

    if (sql === 'SELECT id, name, is_manual FROM tags WHERE user_id = $1 AND parent_id IS NULL AND normalized_name = $2') {
      const [userId, norm] = [String(params[0]), String(params[1])];
      const found = [...this.tags.values()].find(
        (t) => t.user_id === userId && t.parent_id === null && t.normalized_name === norm,
      );
      return found ? { rows: [{ id: found.id, name: found.name, is_manual: found.is_manual }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    if (sql === 'SELECT id, name, is_manual FROM tags WHERE user_id = $1 AND parent_id = $2 AND normalized_name = $3') {
      const [userId, parentId, norm] = [String(params[0]), String(params[1]), String(params[2])];
      const found = [...this.tags.values()].find(
        (t) => t.user_id === userId && t.parent_id === parentId && t.normalized_name === norm,
      );
      return found ? { rows: [{ id: found.id, name: found.name, is_manual: found.is_manual }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    if (sql === 'UPDATE tags SET is_manual = true, updated_at = now() WHERE id = $1') {
      const t = this.tags.get(String(params[0]));
      if (t) {
        t.is_manual = true;
        t.updated_at = new Date();
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('INSERT INTO tags (user_id, parent_id, name, normalized_name, is_manual)')) {
      const [userId, parentId, name, norm, isManual] = [
        String(params[0]),
        params[1] === null ? null : String(params[1]),
        String(params[2]),
        String(params[3]),
        Boolean(params[4]),
      ];
      const existing = [...this.tags.values()].find(
        (t) => t.user_id === userId && t.parent_id === parentId && t.normalized_name === norm,
      );
      if (existing) {
        existing.is_manual = existing.is_manual || isManual;
        existing.updated_at = new Date();
        return { rows: [{ id: existing.id, name: existing.name }], rowCount: 1 };
      }
      const now = new Date();
      const created: TagRec = {
        id: crypto.randomUUID(),
        user_id: userId,
        parent_id: parentId,
        name,
        normalized_name: norm,
        is_manual: isManual,
        is_favorite: false,
        sort_order: 0,
        created_at: now,
        updated_at: now,
      };
      this.tags.set(created.id, created);
      return { rows: [{ id: created.id, name: created.name }], rowCount: 1 };
    }

    if (sql.startsWith('WITH RECURSIVE sub AS')) {
      const [rootId, userId] = [String(params[0]), String(params[1])];
      const root = this.tags.get(rootId);
      if (!root || root.user_id !== userId) return { rows: [], rowCount: 0 };
      const out: string[] = [];
      const queue = [rootId];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        out.push(cur);
        for (const t of this.tags.values()) {
          if (t.user_id === userId && t.parent_id === cur) queue.push(t.id);
        }
      }
      return { rows: out.map((id) => ({ id })), rowCount: out.length };
    }

    if (
      sql === 'SELECT id FROM tags WHERE id = $1 AND user_id = $2' ||
      sql === 'SELECT 1 FROM tags WHERE id = $1 AND user_id = $2'
    ) {
      const [id, userId] = [String(params[0]), String(params[1])];
      const t = this.tags.get(id);
      if (t && t.user_id === userId) return { rows: [{ id: t.id }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }

    if (sql === 'UPDATE tags SET is_manual = false, updated_at = now() WHERE user_id = $1 AND id = ANY($2::uuid[])') {
      const userId = String(params[0]);
      const ids = new Set(params[1] as string[]);
      let count = 0;
      for (const id of ids) {
        const t = this.tags.get(id);
        if (t && t.user_id === userId) {
          t.is_manual = false;
          t.updated_at = new Date();
          count += 1;
        }
      }
      return { rows: [], rowCount: count };
    }

    if (sql.startsWith('DELETE FROM tags t WHERE t.user_id = $1 AND t.is_manual = false')) {
      const userId = String(params[0]);
      const toDelete: string[] = [];
      for (const t of this.tags.values()) {
        if (t.user_id !== userId || t.is_manual) continue;
        const hasMemo = this.memoTags.some((mt) => mt.tag_id === t.id);
        const hasChild = [...this.tags.values()].some((c) => c.parent_id === t.id);
        if (!hasMemo && !hasChild) toDelete.push(t.id);
      }
      for (const id of toDelete) this.tags.delete(id);
      return { rows: [], rowCount: toDelete.length };
    }

    if (sql === 'DELETE FROM tags WHERE id = ANY($1::uuid[]) AND user_id = $2') {
      const ids = new Set(params[0] as string[]);
      const userId = String(params[1]);
      let count = 0;
      for (const id of ids) {
        const t = this.tags.get(id);
        if (t && t.user_id === userId) {
          this.tags.delete(id);
          count += 1;
        }
      }
      return { rows: [], rowCount: count };
    }

    // Memo_tags queries
    if (sql.startsWith('SELECT mt.tag_id, mt.memo_id FROM memo_tags mt JOIN memos m')) {
      const userId = String(params[0]);
      const rows = this.memoTags.filter((mt) => {
        const m = this.memos.get(mt.memo_id);
        return m && m.user_id === userId && m.trashed_at === null;
      });
      return { rows: rows.map((r) => ({ tag_id: r.tag_id, memo_id: r.memo_id })), rowCount: rows.length };
    }

    if (sql.startsWith('SELECT mt.tag_id FROM memo_tags mt JOIN memos m')) {
      const userId = String(params[0]);
      const rows = this.memoTags
        .filter((mt) => {
          const m = this.memos.get(mt.memo_id);
          return m && m.user_id === userId && m.trashed_at === null;
        })
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
        .slice(0, 30);
      return { rows: rows.map((r) => ({ tag_id: r.tag_id })), rowCount: rows.length };
    }

    if (sql.startsWith('SELECT mt.tag_id, t.name, mt.source FROM memo_tags mt JOIN tags t')) {
      const [memoId, userId] = [String(params[0]), String(params[1])];
      const rows = this.memoTags
        .filter((mt) => mt.memo_id === memoId && this.tags.get(mt.tag_id)?.user_id === userId)
        .map((mt) => ({
          tag_id: mt.tag_id,
          name: this.tags.get(mt.tag_id)!.name,
          source: mt.source,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('INSERT INTO memo_tags (memo_id, tag_id, source) VALUES')) {
      const [memoId, tagId, source] = [
        String(params[0]),
        String(params[1]),
        params[2] as MemoTagRec['source'],
      ];
      if (!this.memoTags.some((mt) => mt.memo_id === memoId && mt.tag_id === tagId)) {
        this.memoTags.push({ memo_id: memoId, tag_id: tagId, source, created_at: new Date() });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('INSERT INTO memo_tags (memo_id, tag_id, source) SELECT unnest')) {
      const memoIds = params[0] as string[];
      const tagId = String(params[1]);
      let count = 0;
      for (const memoId of memoIds) {
        if (!this.memoTags.some((mt) => mt.memo_id === memoId && mt.tag_id === tagId)) {
          this.memoTags.push({ memo_id: memoId, tag_id: tagId, source: 'folder', created_at: new Date() });
          count += 1;
        }
      }
      return { rows: [], rowCount: count };
    }

    if (sql === 'DELETE FROM memo_tags WHERE memo_id = $1') {
      const memoId = String(params[0]);
      const before = this.memoTags.length;
      this.memoTags = this.memoTags.filter((mt) => mt.memo_id !== memoId);
      return { rows: [], rowCount: before - this.memoTags.length };
    }

    if (sql === 'DELETE FROM memo_tags WHERE memo_id = ANY($1::uuid[]) AND tag_id = $2') {
      const memoIds = new Set(params[0] as string[]);
      const tagId = String(params[1]);
      const before = this.memoTags.length;
      this.memoTags = this.memoTags.filter((mt) => !(memoIds.has(mt.memo_id) && mt.tag_id === tagId));
      return { rows: [], rowCount: before - this.memoTags.length };
    }

    if (sql === 'DELETE FROM memo_tags WHERE memo_id = ANY($1::uuid[]) AND tag_id = ANY($2::uuid[])') {
      const memoIds = new Set(params[0] as string[]);
      const tagIds = new Set(params[1] as string[]);
      const before = this.memoTags.length;
      this.memoTags = this.memoTags.filter((mt) => !(memoIds.has(mt.memo_id) && tagIds.has(mt.tag_id)));
      return { rows: [], rowCount: before - this.memoTags.length };
    }

    if (sql === 'DELETE FROM memo_tags WHERE tag_id = ANY($1::uuid[])') {
      const tagIds = new Set(params[0] as string[]);
      const before = this.memoTags.length;
      this.memoTags = this.memoTags.filter((mt) => !tagIds.has(mt.tag_id));
      return { rows: [], rowCount: before - this.memoTags.length };
    }

    if (sql === 'SELECT memo_id, tag_id FROM memo_tags WHERE memo_id = ANY($1::uuid[])') {
      const memoIds = new Set(params[0] as string[]);
      const rows = this.memoTags
        .filter((mt) => memoIds.has(mt.memo_id))
        .map((mt) => ({ memo_id: mt.memo_id, tag_id: mt.tag_id }));
      return { rows, rowCount: rows.length };
    }

    // Memos queries
    if (sql.startsWith('INSERT INTO memos (')) {
      const id = crypto.randomUUID();
      const now = params[10] as Date;
      const rec: MemoRec = {
        id,
        user_id: String(params[0]),
        custom_title: params[1] === null ? null : String(params[1]),
        auto_title: String(params[2]),
        content_html: String(params[3]),
        content_text: String(params[4]),
        schema_version: Number(params[5]),
        revision: 1,
        content_hash: String(params[6]),
        source: String(params[7]),
        is_imported: Boolean(params[8]),
        external_ai_allowed: Boolean(params[9]),
        created_at: now,
        updated_at: now,
        trashed_at: null,
      };
      this.memos.set(id, rec);
      return { rows: [{ id }], rowCount: 1 };
    }

    if (sql.includes('FROM memos m LEFT JOIN memo_user_meta um') && sql.includes('WHERE m.id = $1 AND m.user_id = $2')) {
      const [memoId, userId] = [String(params[0]), String(params[1])];
      const m = this.memos.get(memoId);
      if (!m || m.user_id !== userId) return { rows: [], rowCount: 0 };
      return { rows: [{ ...m, is_favorite: false, last_viewed_at: null }], rowCount: 1 };
    }

    if (sql === 'SELECT * FROM memos WHERE id = $1 AND user_id = $2 FOR UPDATE') {
      const [memoId, userId] = [String(params[0]), String(params[1])];
      const m = this.memos.get(memoId);
      return m && m.user_id === userId ? { rows: [{ ...m }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('UPDATE memos SET custom_title = $1')) {
      const memoId = String(params[7]);
      const userId = String(params[8]);
      const m = this.memos.get(memoId);
      if (!m || m.user_id !== userId) return { rows: [], rowCount: 0 };
      m.custom_title = params[0] === null ? null : String(params[0]);
      m.auto_title = String(params[1]);
      m.content_html = String(params[2]);
      m.content_text = String(params[3]);
      m.revision += 1;
      m.content_hash = String(params[4]);
      if (params[5] !== null && params[5] !== undefined) m.external_ai_allowed = Boolean(params[5]);
      m.updated_at = params[6] as Date;
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE memos SET content_html = $1, content_text = $2, content_hash = $3')) {
      const memoId = String(params[3]);
      const userId = String(params[4]);
      const m = this.memos.get(memoId);
      if (!m || m.user_id !== userId) return { rows: [], rowCount: 0 };
      m.content_html = String(params[0]);
      m.content_text = String(params[1]);
      m.content_hash = String(params[2]);
      m.revision += 1;
      m.updated_at = new Date();
      return { rows: [], rowCount: 1 };
    }

    if (sql === 'UPDATE memos SET trashed_at = now(), updated_at = now() WHERE id = $1 AND user_id = $2 AND trashed_at IS NULL') {
      const m = this.memos.get(String(params[0]));
      if (m && m.user_id === String(params[1]) && m.trashed_at === null) {
        m.trashed_at = new Date();
        m.updated_at = new Date();
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql === 'UPDATE memos SET trashed_at = NULL, updated_at = now() WHERE id = $1 AND user_id = $2 AND trashed_at IS NOT NULL') {
      const m = this.memos.get(String(params[0]));
      if (m && m.user_id === String(params[1]) && m.trashed_at !== null) {
        m.trashed_at = null;
        m.updated_at = new Date();
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql === 'DELETE FROM memos WHERE id = $1 AND user_id = $2') {
      const [memoId, userId] = [String(params[0]), String(params[1])];
      const m = this.memos.get(memoId);
      if (m && m.user_id === userId) {
        this.memos.delete(memoId);
        this.memoTags = this.memoTags.filter((mt) => mt.memo_id !== memoId);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql === 'DELETE FROM memos WHERE user_id = $1 AND id = ANY($2::uuid[])') {
      const userId = String(params[0]);
      const ids = new Set(params[1] as string[]);
      let count = 0;
      for (const id of ids) {
        const m = this.memos.get(id);
        if (m && m.user_id === userId) {
          this.memos.delete(id);
          this.memoTags = this.memoTags.filter((mt) => mt.memo_id !== id);
          count += 1;
        }
      }
      return { rows: [], rowCount: count };
    }

    if (sql.startsWith('SELECT DISTINCT m.id FROM memos m JOIN memo_tags mt')) {
      const userId = String(params[0]);
      const includeTrashed = Boolean(params[1]);
      const tagIds = new Set(params[2] as string[]);
      const matched = new Set<string>();
      for (const mt of this.memoTags) {
        if (!tagIds.has(mt.tag_id)) continue;
        const m = this.memos.get(mt.memo_id);
        if (!m || m.user_id !== userId) continue;
        if (!includeTrashed && m.trashed_at !== null) continue;
        matched.add(m.id);
      }
      const rows = [...matched].map((id) => ({ id }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('SELECT m.id FROM memos m WHERE m.user_id = $1 AND ($2::boolean OR m.trashed_at IS NULL) AND NOT EXISTS')) {
      const userId = String(params[0]);
      const includeTrashed = Boolean(params[1]);
      const rows = [...this.memos.values()]
        .filter((m) => {
          if (m.user_id !== userId) return false;
          if (!includeTrashed && m.trashed_at !== null) return false;
          return !this.memoTags.some((mt) => mt.memo_id === m.id);
        })
        .map((m) => ({ id: m.id }));
      return { rows, rowCount: rows.length };
    }

    if (sql === 'SELECT id FROM memos WHERE user_id = $1 AND id = ANY($2::uuid[])') {
      const userId = String(params[0]);
      const ids = new Set(params[1] as string[]);
      const rows = [...this.memos.values()]
        .filter((m) => m.user_id === userId && ids.has(m.id))
        .map((m) => ({ id: m.id }));
      return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('SELECT id, custom_title, content_html, content_text, schema_version FROM memos')) {
      const userId = String(params[0]);
      const ids = new Set(params[1] as string[]);
      const rows = [...this.memos.values()].filter((m) => m.user_id === userId && ids.has(m.id));
      return { rows, rowCount: rows.length };
    }

    if (
      sql.startsWith('INSERT INTO memo_user_meta') ||
      sql.includes('FROM memo_attachments') ||
      sql === 'DELETE FROM memo_attachments WHERE memo_id = $1' ||
      sql.includes('FROM memo_ocr_results')
    ) {
      return { rows: [], rowCount: 0 };
    }

    throw new Error(`Unhandled SQL in InMemoryMoaDb: ${sql}`);
  }

  asPool(): pg.Pool {
    const self = this;
    const client = {
      query: (s: string, p?: unknown[]) => self.query(s, p),
      release: () => {},
    };
    return {
      query: (s: string, p?: unknown[]) => self.query(s, p),
      connect: async () => client,
      end: async () => {},
    } as unknown as pg.Pool;
  }
}

describe('Folder presets, unregistered folder auto-cleanup, and bulk folder change', () => {
  let db: InMemoryMoaDb;
  let bundle: AppBundle;
  let tmpDir: string;
  const rawToken = 'test-session-token-presets';
  const csrfToken = 'test-csrf-token-presets';
  const userId = crypto.randomUUID();

  const headers = () => ({
    cookie: `${config.sessionCookieName}=${rawToken}`,
    'x-csrf-token': csrfToken,
  });

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'moa-preset-test-'));
    db = new InMemoryMoaDb();
    db.users.set(userId, {
      id: userId,
      username: 'tester',
      display_name: '테스터',
      role: 'user',
      auth_provider: 'local',
      is_active: true,
      created_at: new Date(),
    });
    db.sessions.set(crypto.randomUUID(), {
      id: crypto.randomUUID(),
      user_id: userId,
      token_hash: sha256Hex(rawToken),
      csrf_token: csrfToken,
      expires_at: new Date(Date.now() + 86_400_000),
    });

    bundle = await buildApp({
      pool: db.asPool(),
      storage: new LocalStorageProvider(tmpDir),
      logger: false,
      disableRateLimit: true,
    });
  });

  afterAll(async () => {
    await bundle.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('pre-creates folder hierarchy with 0 memos when hierarchical hashtags are registered in settings', async () => {
    // Reject invalid 9-level path
    const invalidRes = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/tags/presets',
      headers: headers(),
      payload: { paths: '#a/b/c/d/e/f/g/h/i' },
    });
    expect(invalidRes.statusCode).toBe(400);

    // Register multi-line / comma-separated presets with 0 memos
    const regRes = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/tags/presets',
      headers: headers(),
      payload: {
        paths: '#업무/기획\n#업무/회의록, 생활/부동산/201호',
      },
    });
    expect(regRes.statusCode).toBe(201);
    const regBody = regRes.json() as {
      registeredCount: number;
      flat: Array<{ id: string; fullPath: string; isManual: boolean; isRegistered?: boolean; memoCount: number }>;
      tree: Array<{ name: string; children: Array<{ name: string }> }>;
    };
    expect(regBody.registeredCount).toBe(3);

    // All segments exist immediately with memoCount === 0 and isRegistered === true
    const paths = regBody.flat.map((t) => t.fullPath);
    expect(paths).toContain('업무');
    expect(paths).toContain('업무/기획');
    expect(paths).toContain('업무/회의록');
    expect(paths).toContain('생활');
    expect(paths).toContain('생활/부동산');
    expect(paths).toContain('생활/부동산/201호');
    expect(regBody.flat.every((t) => t.isRegistered === true && t.memoCount === 0)).toBe(true);

    // Search autocomplete & taxonomy also include 0-memo pre-registered ancestor & leaf folders
    const searchRes = await bundle.app.inject({
      method: 'GET',
      url: `/api/v1/tags/search?q=${encodeURIComponent('부동산')}`,
      headers: headers(),
    });
    expect(
      (searchRes.json() as { items: Array<{ fullPath: string }> }).items.map((i) => i.fullPath),
    ).toContain('생활/부동산/201호');

    const taxRes = await bundle.app.inject({
      method: 'GET',
      url: '/api/v1/tags/taxonomy',
      headers: headers(),
    });
    const folderPaths = (taxRes.json() as { folders: Array<{ path: string }> }).folders.map((f) => f.path);
    expect(folderPaths).toContain('생활/부동산');
    expect(folderPaths).toContain('생활/부동산/201호');
  });

  it('auto-creates unregistered hierarchical folders on memo save and auto-deletes them on trash or permanent delete', async () => {
    // 1. Memo with completely unregistered tree (#임시/테스트/초안) + unregistered child under registered parent (#업무/임시TF)
    const mRes = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos',
      headers: headers(),
      payload: {
        contentHtml: '<p>긴급 검토 #임시/테스트/초안 및 #업무/임시TF</p>',
      },
    });
    expect(mRes.statusCode).toBe(201);
    const memo = mRes.json() as { id: string };

    // Both unregistered folders appear while memo is active
    const duringActive = (
      await bundle.app.inject({ method: 'GET', url: '/api/v1/tags', headers: headers() })
    ).json() as { flat: Array<{ fullPath: string; isRegistered?: boolean }> };
    expect(duringActive.flat.find((t) => t.fullPath === '임시/테스트/초안')?.isRegistered).toBe(false);
    expect(duringActive.flat.find((t) => t.fullPath === '업무/임시TF')?.isRegistered).toBe(false);

    // 2. Soft-delete (move to trash) -> unregistered folders immediately disappear from folder structure & search, registered folders stay
    const trashRes = await bundle.app.inject({
      method: 'DELETE',
      url: `/api/v1/memos/${memo.id}`,
      headers: headers(),
    });
    expect(trashRes.statusCode).toBe(200);

    const afterTrash = (
      await bundle.app.inject({ method: 'GET', url: '/api/v1/tags', headers: headers() })
    ).json() as { flat: Array<{ fullPath: string }> };
    expect(afterTrash.flat.some((t) => t.fullPath.startsWith('임시'))).toBe(false);
    expect(afterTrash.flat.some((t) => t.fullPath === '업무/임시TF')).toBe(false);
    // Registered structure remains intact even at 0 memos!
    expect(afterTrash.flat.some((t) => t.fullPath === '업무/기획')).toBe(true);
    expect(afterTrash.flat.some((t) => t.fullPath === '생활/부동산/201호')).toBe(true);

    const searchAfterTrash = (
      await bundle.app.inject({
        method: 'GET',
        url: `/api/v1/tags/search?q=${encodeURIComponent('임시')}`,
        headers: headers(),
      })
    ).json() as { items: Array<{ fullPath: string }> };
    expect(searchAfterTrash.items).toHaveLength(0);

    // 3. Restore from trash -> unregistered folders reappear with the restored memo
    await bundle.app.inject({
      method: 'POST',
      url: `/api/v1/memos/${memo.id}/restore`,
      headers: headers(),
    });
    const afterRestore = (
      await bundle.app.inject({ method: 'GET', url: '/api/v1/tags', headers: headers() })
    ).json() as { flat: Array<{ fullPath: string }> };
    expect(afterRestore.flat.some((t) => t.fullPath === '임시/테스트/초안')).toBe(true);

    // 4. Permanent delete -> unregistered folders are physically purged from DB while registered folders stay
    const delPerm = await bundle.app.inject({
      method: 'DELETE',
      url: `/api/v1/memos/${memo.id}?permanent=true`,
      headers: headers(),
    });
    expect(delPerm.statusCode).toBe(200);

    const rawDbTags = (
      await bundle.app.inject({ method: 'GET', url: '/api/v1/tags?includeEmpty=true', headers: headers() })
    ).json() as { flat: Array<{ fullPath: string }> };
    expect(rawDbTags.flat.some((t) => t.fullPath.startsWith('임시'))).toBe(false);
    expect(rawDbTags.flat.some((t) => t.fullPath === '업무/임시TF')).toBe(false);
    expect(rawDbTags.flat.some((t) => t.fullPath === '업무')).toBe(true);
    expect(rawDbTags.flat.some((t) => t.fullPath === '업무/기획')).toBe(true);
    expect(rawDbTags.flat.some((t) => t.fullPath === '생활/부동산/201호')).toBe(true);
  });

  it('bulk-changes folders across memos (updating inline HTML hashtags, preserving topic tags, and auto-deleting emptied unregistered folders)', async () => {
    // Create two memos inside unregistered folder hierarchy + one inline topic tag #중요 + one uncategorized memo
    const m1 = (
      await bundle.app.inject({
        method: 'POST',
        url: '/api/v1/memos',
        headers: headers(),
        payload: { contentHtml: '<p>일정 조율 #외부협업/A사/1차 #중요 메모</p>' },
      })
    ).json() as { id: string };

    const m2 = (
      await bundle.app.inject({
        method: 'POST',
        url: '/api/v1/memos',
        headers: headers(),
        payload: { contentHtml: '<p>#외부협업/A사/2차</p><p>회의 요약 본문</p>' },
      })
    ).json() as { id: string };

    const mUncat = (
      await bundle.app.inject({
        method: 'POST',
        url: '/api/v1/memos',
        headers: headers(),
        payload: { contentHtml: '<p>아직 폴더 없는 메모</p>' },
      })
    ).json() as { id: string };

    const beforeTags = (
      await bundle.app.inject({ method: 'GET', url: '/api/v1/tags', headers: headers() })
    ).json() as { flat: Array<{ id: string; fullPath: string }> };
    const oldRoot = beforeTags.flat.find((t) => t.fullPath === '외부협업')!;
    const targetPlan = beforeTags.flat.find((t) => t.fullPath === '업무/기획')!;
    expect(oldRoot).toBeTruthy();

    // 1. Bulk change entire #외부협업 subtree -> #업무/기획
    const bulkRes = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos/bulk-folder',
      headers: headers(),
      payload: {
        source: { type: 'tag', tagId: oldRoot.id, includeDescendants: true },
        target: { type: 'tag', tagId: targetPlan.id },
      },
    });
    expect(bulkRes.statusCode).toBe(200);
    const bulkBody = bulkRes.json() as { affected: number; deletedAutoFolderCount: number };
    expect(bulkBody.affected).toBe(2);
    expect(bulkBody.deletedAutoFolderCount).toBe(4); // 외부협업, A사, 1차, 2차 all auto-deleted!

    // Verify unregistered folder tree is completely deleted
    const afterBulkTags = (
      await bundle.app.inject({ method: 'GET', url: '/api/v1/tags?includeEmpty=true', headers: headers() })
    ).json() as { flat: Array<{ fullPath: string }> };
    expect(afterBulkTags.flat.some((t) => t.fullPath.startsWith('외부협업'))).toBe(false);

    // Verify m1 inline hashtag updated in HTML and #중요 topic tag preserved
    const m1Reloaded = (
      await bundle.app.inject({ method: 'GET', url: `/api/v1/memos/${m1.id}`, headers: headers() })
    ).json() as { contentHtml: string; revision: number; tags: Array<{ fullPath: string }> };
    expect(m1Reloaded.tags.map((t) => t.fullPath).sort()).toEqual(['업무/기획', '중요']);
    expect(m1Reloaded.contentHtml).toContain('#업무/기획');
    expect(m1Reloaded.contentHtml).not.toContain('외부협업');

    // Re-saving m1 must NOT resurrect #외부협업/A사/1차
    const resaveM1 = await bundle.app.inject({
      method: 'PUT',
      url: `/api/v1/memos/${m1.id}`,
      headers: headers(),
      payload: {
        contentHtml: m1Reloaded.contentHtml,
        tagIds: [],
        revision: m1Reloaded.revision,
      },
    });
    expect(resaveM1.statusCode).toBe(200);
    expect((resaveM1.json() as { tags: Array<{ fullPath: string }> }).tags.map((t) => t.fullPath).sort()).toEqual([
      '업무/기획',
      '중요',
    ]);

    // 2. Bulk change uncategorized memos -> brand-new registered folder path #자료/보관함
    const uncatMove = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos/bulk-folder',
      headers: headers(),
      payload: {
        source: { type: 'uncategorized' },
        target: { type: 'path', tagPath: '#자료/보관함', registerPreset: true },
      },
    });
    expect(uncatMove.statusCode).toBe(200);
    expect((uncatMove.json() as { affected: number }).affected).toBe(1);

    const mUncatReloaded = (
      await bundle.app.inject({ method: 'GET', url: `/api/v1/memos/${mUncat.id}`, headers: headers() })
    ).json() as { tags: Array<{ fullPath: string }> };
    expect(mUncatReloaded.tags.map((t) => t.fullPath)).toEqual(['자료/보관함']);

    // 3. Multi-select replace_folder via POST /api/v1/memos/bulk (clear folders -> uncategorized while keeping single topic tags)
    const clearFolders = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos/bulk',
      headers: headers(),
      payload: {
        memoIds: [m1.id, m2.id],
        action: 'replace_folder',
        tagId: null,
      },
    });
    expect(clearFolders.statusCode).toBe(200);

    const m1Cleared = (
      await bundle.app.inject({ method: 'GET', url: `/api/v1/memos/${m1.id}`, headers: headers() })
    ).json() as { contentHtml: string; tags: Array<{ fullPath: string }> };
    expect(m1Cleared.tags.map((t) => t.fullPath)).toEqual(['중요']);
    expect(m1Cleared.contentHtml).not.toContain('업무/기획');

    // 4. Unregistering an empty preset (#생활/부동산/201호) immediately cleans up its entire empty branch
    const tagsBeforeUnreg = (
      await bundle.app.inject({ method: 'GET', url: '/api/v1/tags', headers: headers() })
    ).json() as { flat: Array<{ id: string; fullPath: string }> };
    const room201 = tagsBeforeUnreg.flat.find((t) => t.fullPath === '생활/부동산/201호')!;
    const unregRes = await bundle.app.inject({
      method: 'DELETE',
      url: `/api/v1/tags/${room201.id}/preset`,
      headers: headers(),
    });
    expect(unregRes.statusCode).toBe(200);
    expect((unregRes.json() as { deletedEmptyCount: number }).deletedEmptyCount).toBe(3); // 201호, 부동산, 생활
    expect(
      (unregRes.json() as { flat: Array<{ fullPath: string }> }).flat.some((t) => t.fullPath.startsWith('생활')),
    ).toBe(false);
  });
});
