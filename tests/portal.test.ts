import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MemoDTO, PortalStatusDTO, PortalTransferDTO } from '@nuni-moa/core';
import { buildApp, type AppBundle } from '../apps/api/src/app.js';
import { runMigrations } from '../apps/api/src/db/migrate.js';
import { createPool } from '../apps/api/src/db/pool.js';
import { decryptText, encryptText, hashPassword } from '../apps/api/src/security/crypto.js';
import { saveUploadedBuffer } from '../apps/api/src/services/attachments.js';
import { LocalStorageProvider } from '../apps/api/src/storage/local.js';

const KEY = `nuni_portal_${'k'.repeat(43)}`;
const SECRET = 'portal-test-secret-0123456789-abcdef';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

interface Transfer {
  id: string;
  body: { key: string; title: string; html: string; tags: string[]; cover: string | null; files: { ref: string; filename: string; sha256: string }[] };
  received: Map<string, Buffer>;
  errors: Map<string, string>;
}

/** 포탈의 /api/moa 대역. 약속은 포탈 저장소의 docs/moa-publish.md */
class FakePortal {
  url = '';
  key = KEY;
  transfers = new Map<string, Transfer>();
  calls: string[] = [];
  /** 요청을 가로채 다른 답을 보낸다. true 면 처리했다는 뜻 */
  intercept: ((req: http.IncomingMessage, res: http.ServerResponse) => boolean) | null = null;
  server = http.createServer((req, res) => void this.handle(req, res));

  async start() {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    this.calls.push(`${req.method} ${req.url}`);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const data = Buffer.concat(chunks);
    if (this.intercept?.(req, res)) return;
    const send = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.headers.authorization !== `Bearer ${this.key}`) return send(401, { error: 'key', message: '연결 키가 올바르지 않습니다.' });
    const [, , , kind, id, , ref] = req.url!.split('/');
    if (kind === 'me') return send(200, { nickname: '글쓴이' });
    const receipt = (t: Transfer) => ({
      id: t.id,
      ready: t.body.files.every((f) => t.received.has(f.ref)),
      editUrl: `${this.url}/admin/posts/${t.id}`,
      notes: ['본문의 해시태그 1개를 뺐습니다.'],
      files: t.body.files.map((f) => ({ ref: f.ref, filename: f.filename, state: t.received.has(f.ref) ? 'received' : t.errors.has(f.ref) ? 'failed' : 'waiting', error: t.errors.get(f.ref) })),
    });
    if (req.method === 'POST') {
      const body = JSON.parse(data.toString()) as Transfer['body'];
      const old = [...this.transfers.values()].find((t) => t.body.key === body.key);
      if (old) return send(200, receipt(old));
      const t: Transfer = { id: crypto.randomUUID(), body, received: new Map(), errors: new Map() };
      this.transfers.set(t.id, t);
      return send(201, receipt(t));
    }
    const t = this.transfers.get(id!);
    if (!t) return send(404, { error: 'not_found', message: '전송을 찾을 수 없습니다.' });
    if (req.method === 'PUT') {
      const f = t.body.files.find((x) => x.ref === ref)!;
      if (f.filename.endsWith('.zip')) {
        t.errors.set(f.ref, '받을 수 없는 형식입니다.');
        return send(422, { error: 'file_rejected', message: '받을 수 없는 형식입니다.' });
      }
      expect(crypto.createHash('sha256').update(data).digest('hex')).toBe(f.sha256);
      t.received.set(f.ref, data);
    }
    return send(200, receipt(t));
  }
}

describe('누니 포탈에 게시', () => {
  const portal = new FakePortal();
  const suffix = crypto.randomBytes(4).toString('hex');
  const names = [`pa_${suffix}`, `pb_${suffix}`];
  let bundle: AppBundle;
  let tmpDir: string;
  let userA = '';
  let a: ReturnType<typeof client>;
  let b: ReturnType<typeof client>;

  function client(cookie: string, csrf: string) {
    return async <T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
      const res = await bundle.app.inject({ method, url: `/api/v1${url}`, headers: { cookie, 'x-csrf-token': csrf }, payload });
      return { status: res.statusCode, body: res.json() as T & { code?: string; message?: string }, raw: res.body };
    };
  }
  async function login(username: string) {
    const res = await bundle.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password: 'StrongPass1234!' } });
    const body = res.json() as { csrfToken: string; capabilities: { portalAvailable: boolean } };
    expect(body.capabilities.portalAvailable).toBe(true);
    return client(String(res.headers['set-cookie']).split(';')[0]!, body.csrfToken);
  }
  const upload = (filename: string, data: Buffer, declaredMime: string) =>
    saveUploadedBuffer(bundle.pool, bundle.storage, userA, { buffer: data, originalFilename: filename, declaredMime });

  async function makeMemo(title: string, zip = false) {
    const img1 = await upload('하나.png', PNG, 'image/png');
    const img2 = await upload('둘.png', PNG, 'image/png');
    const file = await upload(zip ? '자료.zip' : '메모.txt', zip ? Buffer.from('PK\x03\x04') : Buffer.from('첨부 내용'), 'text/plain');
    const res = await a<MemoDTO>('POST', '/memos', {
      customTitle: title,
      contentHtml: `<p>본문</p><img data-attachment-id="${img1.id}"><img data-attachment-id="${img2.id}">`,
      tagPaths: ['여행', '생활/비밀폴더'],
      attachmentIds: [img1.id, img2.id, file.id],
    });
    expect(res.status).toBe(201);
    return { memo: res.body, img1, img2, file, all: [img1.id, img2.id, file.id] };
  }
  const input = (memo: MemoDTO, attachmentIds: string[], extra = {}) => ({ id: crypto.randomUUID(), revision: memo.revision, title: memo.title, tags: [], attachmentIds, coverId: null, ...extra });
  async function finished(id: string): Promise<PortalTransferDTO> {
    for (let i = 0; i < 200; i++) {
      const { body } = await a<PortalTransferDTO>('GET', `/portal/transfers/${id}`);
      if (body.status !== 'sending') return body;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('전송이 끝나지 않음');
  }

  beforeAll(async () => {
    await portal.start();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'moa-portal-'));
    const pool = createPool();
    await runMigrations(pool);
    const hash = await hashPassword('StrongPass1234!');
    for (const n of names) {
      const r = await pool.query<{ id: string }>(`INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $1, $2, 'user') RETURNING id`, [n, hash]);
      await pool.query('INSERT INTO user_settings (user_id) VALUES ($1)', [r.rows[0]!.id]);
      userA ||= r.rows[0]!.id;
    }
    bundle = await buildApp({ pool, storage: new LocalStorageProvider(tmpDir), logger: false, disableRateLimit: true, portal: { url: portal.url, keySecret: SECRET } });
    a = await login(names[0]!);
    b = await login(names[1]!);
    expect((await a('PUT', '/portal/connection', { key: KEY })).status).toBe(200);
  });
  beforeEach(() => {
    portal.intercept = null;
    portal.key = KEY;
  });
  afterAll(async () => {
    await bundle.pool.query('DELETE FROM users WHERE username = ANY($1::text[])', [names]);
    await bundle.close();
    await bundle.pool.end();
    portal.server.closeAllConnections();
    portal.server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('연결 키를 확인한 뒤 암호화해 저장하고, 화면에는 돌려주지 않는다', async () => {
    const wrong = await b('PUT', '/portal/connection', { key: `nuni_portal_${'x'.repeat(43)}` });
    expect([wrong.status, wrong.body.message]).toEqual([400, '연결 키가 올바르지 않습니다.']);
    expect((await b('PUT', '/portal/connection', { key: 'https://evil.example' })).status).toBe(400);
    expect((await b<PortalStatusDTO>('GET', '/portal')).body.connected).toBe(false);
    const mine = await a<PortalStatusDTO>('GET', '/portal');
    expect(mine.body).toMatchObject({ available: true, connected: true, nickname: '글쓴이' });
    expect(mine.raw).not.toContain(KEY);
    const row = (await bundle.pool.query('SELECT key_enc FROM portal_connections WHERE user_id = $1', [userA])).rows[0] as { key_enc: string };
    expect(row.key_enc).not.toContain(KEY);
    expect(decryptText(row.key_enc, SECRET, userA)).toBe(KEY);
    expect(decryptText(row.key_enc, SECRET, 'other-user')).toBeNull();
    expect(decryptText(encryptText('x', SECRET, 'u'), 'other-secret', 'u')).toBeNull();
    expect((await bundle.app.inject({ method: 'GET', url: '/api/v1/portal' })).statusCode).toBe(401);
  });

  it('고른 내용과 파일만 보내고, 같은 요청을 다시 보내도 한 번만 만든다', async () => {
    const { memo, img1, img2, file } = await makeMemo('고른 것만');
    const req = input(memo, [img1.id, file.id], { tags: ['여행'], coverId: img1.id });
    const before = portal.transfers.size;
    const rs = await Promise.all([1, 2, 3].map(() => a('POST', `/memos/${memo.id}/portal`, req)));
    expect(rs.map((r) => r.status)).toEqual([202, 202, 202]);
    const done = await finished(req.id);
    expect(done).toMatchObject({ status: 'ready', message: null, notes: ['본문의 해시태그 1개를 뺐습니다.'] });
    expect(done.editUrl).toContain(portal.url);
    expect(portal.transfers.size).toBe(before + 1);
    const t = [...portal.transfers.values()].at(-1)!;
    expect(t.body).toMatchObject({ key: req.id, title: '고른 것만', tags: ['여행'], cover: img1.id });
    expect(t.body.html).toContain(img1.id);
    expect(JSON.stringify(t.body)).not.toContain(img2.id);
    expect(t.received.get(file.id)!.toString()).toBe('첨부 내용');
    // 다 보낸 뒤에는 복사본을 남기지 않는다
    expect((await bundle.pool.query('SELECT payload FROM portal_transfers WHERE id = $1', [req.id])).rows[0]).toEqual({ payload: null });
    expect((await a<{ items: PortalTransferDTO[] }>('GET', `/memos/${memo.id}/portal`)).body.items).toHaveLength(1);
  });

  it('다른 사람의 메모와 전송, 바뀐 메모, 폴더 태그, 메모에 없는 파일은 거부한다', async () => {
    const { memo, all } = await makeMemo('거부');
    const calls = portal.calls.length;
    expect((await b('POST', `/memos/${memo.id}/portal`, input(memo, []))).body.code).toBe('PORTAL_NOT_CONNECTED');
    expect((await a('POST', `/memos/${memo.id}/portal`, input(memo, all, { revision: memo.revision + 1 }))).body.code).toBe('MEMO_CHANGED');
    expect((await a('POST', `/memos/${memo.id}/portal`, input(memo, all, { tags: ['생활/비밀폴더'] }))).status).toBe(400);
    expect((await a('POST', `/memos/${memo.id}/portal`, input(memo, [crypto.randomUUID()]))).status).toBe(400);
    expect((await a('POST', `/memos/${memo.id}/portal`, input(memo, [], { title: ' ' }))).status).toBe(400);
    expect(portal.calls.length).toBe(calls);
    const req = input(memo, []);
    await a('POST', `/memos/${memo.id}/portal`, req);
    await finished(req.id);
    expect((await b('GET', `/portal/transfers/${req.id}`)).status).toBe(404);
    expect((await b('POST', `/portal/transfers/${req.id}/resume`)).status).toBe(404);
    expect((await b<{ items: unknown[] }>('GET', `/memos/${memo.id}/portal`)).body.items).toEqual([]);
    // b 가 연결했더라도 남의 메모는 보낼 수 없다
    await b('PUT', '/portal/connection', { key: KEY });
    expect((await b('POST', `/memos/${memo.id}/portal`, input(memo, []))).status).toBe(404);
    expect((await b('POST', `/memos/${memo.id}/portal`, { ...req })).status).toBe(404);
    await a('DELETE', `/memos/${memo.id}`);
    expect((await a('POST', `/memos/${memo.id}/portal`, input(memo, []))).status).toBe(404);
  });

  it('도중에 끊기면 실패로 알리고, 이어서 보내면 남은 파일만 보낸다', async () => {
    const { memo, img1, img2, all } = await makeMemo('끊긴 글');
    const req = input(memo, all);
    portal.intercept = (r, res) => r.method === 'PUT' && r.url!.includes(img2.id) && (res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"server","message":"잠시 후"}'), true);
    await a('POST', `/memos/${memo.id}/portal`, req);
    const failed = await finished(req.id);
    expect(failed.status).toBe('failed');
    expect(failed.message).toBe('잠시 후');
    // 이어 보내기 전에 메모를 고쳐도 처음 확인한 내용으로 간다
    await a('PUT', `/memos/${memo.id}`, { contentHtml: '<p>고친 본문</p>', attachmentIds: all, revision: memo.revision });
    portal.intercept = null;
    portal.calls.length = 0;
    expect((await a<PortalTransferDTO>('POST', `/portal/transfers/${req.id}/resume`)).body.status).toBe('sending');
    expect((await finished(req.id)).status).toBe('ready');
    expect(portal.calls.some((c) => c.startsWith('PUT') && c.includes(img1.id))).toBe(false);
    expect([...portal.transfers.values()].filter((t) => t.body.key === req.id)).toHaveLength(1);
    expect([...portal.transfers.values()].at(-1)!.body.html).toContain('본문');
  });

  it('포탈이 받지 않는 파일과 모아에서 사라진 파일을 이유와 함께 알린다', async () => {
    const { memo, img1, file, all } = await makeMemo('빠진 파일', true);
    const row = (await bundle.pool.query('SELECT storage_key FROM attachments WHERE id = $1', [img1.id])).rows[0] as { storage_key: string };
    await bundle.storage.delete(row.storage_key);
    const req = input(memo, all);
    await a('POST', `/memos/${memo.id}/portal`, req);
    const r = await finished(req.id);
    expect(r.status).toBe('incomplete');
    expect(r.files.find((f) => f.id === file.id)).toMatchObject({ state: 'failed', error: '받을 수 없는 형식입니다.' });
    expect(r.files.find((f) => f.id === img1.id)!.error).toMatch(/읽지 못했습니다/);
    expect(r.files.filter((f) => f.state === 'received')).toHaveLength(1);
  });

  it('포탈이 키를 막거나 다른 주소로 넘기거나 글을 지웠으면 성공으로 보이지 않는다', async () => {
    const { memo } = await makeMemo('막힘');
    const send = async () => {
      const req = input(memo, []);
      await a('POST', `/memos/${memo.id}/portal`, req);
      return finished(req.id);
    };
    portal.key = 'revoked';
    expect(await send()).toMatchObject({ status: 'failed', message: '연결 키가 올바르지 않습니다.' });
    portal.key = KEY;
    portal.intercept = (_r, res) => (res.writeHead(410, { 'content-type': 'application/json' }).end('{"error":"deleted","message":"포탈에서 지운 글입니다."}'), true);
    expect(await send()).toMatchObject({ status: 'closed', message: '포탈에서 지운 글입니다.' });
    let leaked = false;
    const other = http.createServer((_q, r) => ((leaked = true), r.end('{}')));
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    portal.intercept = (_r, res) => (res.writeHead(307, { location: `http://127.0.0.1:${(other.address() as AddressInfo).port}/` }).end(), true);
    expect((await send()).status).toBe('failed');
    expect(leaked).toBe(false);
    other.close();
  });

  it('서버가 다시 시작돼 멈춘 전송을 이어 보낼 수 있고, 메모를 지우면 기록도 지우며 포탈에는 요청하지 않는다', async () => {
    const { memo } = await makeMemo('멈춘 글');
    const req = input(memo, []);
    await a('POST', `/memos/${memo.id}/portal`, req);
    await finished(req.id);
    await bundle.pool.query(`UPDATE portal_transfers SET status = 'sending' WHERE id = $1`, [req.id]);
    expect((await a<PortalTransferDTO>('GET', `/portal/transfers/${req.id}`)).body).toMatchObject({ status: 'failed', message: expect.stringMatching(/멈췄습니다/) as string });
    portal.calls.length = 0;
    await a('DELETE', `/memos/${memo.id}?permanent=true`);
    expect((await a('GET', `/portal/transfers/${req.id}`)).status).toBe(404);
    expect(portal.calls).toEqual([]);
    expect((await a('DELETE', '/portal/connection')).status).toBe(200);
    expect((await a<PortalStatusDTO>('GET', '/portal')).body.connected).toBe(false);
  });

  it('비밀값이 없으면 꺼진다', async () => {
    const off = await buildApp({ pool: bundle.pool, storage: bundle.storage, logger: false, disableRateLimit: true, portal: { url: portal.url, keySecret: 'short' } });
    const me = await off.app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect((me.json() as { capabilities: { portalAvailable: boolean } }).capabilities.portalAvailable).toBe(false);
    await off.close();
  });
});
