import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type AppBundle } from '../apps/api/src/app.js';
import { runMigrations } from '../apps/api/src/db/migrate.js';
import { createPool } from '../apps/api/src/db/pool.js';
import { hashPassword } from '../apps/api/src/security/crypto.js';
import { LocalStorageProvider } from '../apps/api/src/storage/local.js';

const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function buildMultipart(fieldName: string, filename: string, contentType: string, data: Buffer) {
  const boundary = `----moatest${crypto.randomBytes(8).toString('hex')}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    payload: Buffer.concat([head, data, tail]),
  };
}

function extractCookie(setCookieHeader: string | string[] | undefined): string {
  const arr = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  return arr.map((c) => c.split(';')[0]).join('; ');
}

describe('NUNI MOA 2.0 API integration (PostgreSQL)', () => {
  let bundle: AppBundle;
  let tmpDir: string;
  let userACookie = '';
  let userACsrf = '';
  let userBCookie = '';
  let userBCsrf = '';
  const suffix = crypto.randomBytes(4).toString('hex');
  const userAName = `alice_${suffix}`;
  const userBName = `bob_${suffix}`;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'moa-test-'));
    const pool = createPool();
    await runMigrations(pool);

    const pwHash = await hashPassword('StrongPass1234!');
    for (const uname of [userAName, userBName]) {
      const r = await pool.query<{ id: string }>(
        `INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $1, $2, 'user') RETURNING id`,
        [uname, pwHash],
      );
      await pool.query(`INSERT INTO user_settings (user_id) VALUES ($1)`, [r.rows[0]!.id]);
    }

    const storage = new LocalStorageProvider(tmpDir);
    bundle = await buildApp({ pool, storage, logger: false, disableRateLimit: true });

    const loginA = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: userAName, password: 'StrongPass1234!' },
    });
    expect(loginA.statusCode).toBe(200);
    userACookie = extractCookie(loginA.headers['set-cookie']);
    userACsrf = (loginA.json() as { csrfToken: string }).csrfToken;

    const loginB = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: userBName, password: 'StrongPass1234!' },
    });
    expect(loginB.statusCode).toBe(200);
    userBCookie = extractCookie(loginB.headers['set-cookie']);
    userBCsrf = (loginB.json() as { csrfToken: string }).csrfToken;
  });

  afterAll(async () => {
    await bundle.pool.query(`DELETE FROM users WHERE username IN ($1, $2)`, [userAName, userBName]);
    await bundle.close();
    await bundle.pool.end();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const headersA = () => ({ cookie: userACookie, 'x-csrf-token': userACsrf });
  const headersB = () => ({ cookie: userBCookie, 'x-csrf-token': userBCsrf });

  it('rejects missing CSRF token and invalid login', async () => {
    const badLogin = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: userAName, password: 'wrong' },
    });
    expect(badLogin.statusCode).toBe(401);

    const noCsrf = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos',
      headers: { cookie: userACookie },
      payload: { contentHtml: '<p>csrf test</p>' },
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it('supports core flow 1: one-line memo -> uncategorized, idempotency, conflict, trash & restore', async () => {
    // Reject empty formatting-only memo
    const empty = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos',
      headers: headersA(),
      payload: { contentHtml: '<p><br></p>' },
    });
    expect(empty.statusCode).toBe(400);

    // Idempotent create
    const idem = crypto.randomUUID();
    const c1 = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos',
      headers: { ...headersA(), 'idempotency-key': idem },
      payload: { contentHtml: '<p>장보기 목록 우유 달걀</p>' },
    });
    const c2 = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos',
      headers: { ...headersA(), 'idempotency-key': idem },
      payload: { contentHtml: '<p>장보기 목록 우유 달걀</p>' },
    });
    expect(c1.statusCode).toBe(201);
    const memo = c1.json() as { id: string; revision: number; title: string };
    expect(memo.id).toBe((c2.json() as { id: string }).id);
    expect(memo.title).toBe('장보기 목록 우유 달걀');

    // Visible in uncategorized
    const uncat = await bundle.app.inject({
      method: 'GET',
      url: '/api/v1/memos?scope=uncategorized',
      headers: headersA(),
    });
    expect((uncat.json() as { items: Array<{ id: string }> }).items.some((m) => m.id === memo.id)).toBe(true);

    // Update with stale revision -> 409 conflict
    const u1 = await bundle.app.inject({
      method: 'PUT',
      url: `/api/v1/memos/${memo.id}`,
      headers: { ...headersA(), 'if-match': '"1"' },
      payload: { contentHtml: '<p>장보기 목록 우유 달걀 빵</p>' },
    });
    expect(u1.statusCode).toBe(200);
    expect((u1.json() as { revision: number }).revision).toBe(2);

    const conflict = await bundle.app.inject({
      method: 'PUT',
      url: `/api/v1/memos/${memo.id}`,
      headers: { ...headersA(), 'if-match': '"1"' },
      payload: { contentHtml: '<p>오래된 수정</p>' },
    });
    expect(conflict.statusCode).toBe(409);

    // Trash & restore
    await bundle.app.inject({ method: 'DELETE', url: `/api/v1/memos/${memo.id}`, headers: headersA() });
    const listActive = await bundle.app.inject({ method: 'GET', url: '/api/v1/memos?scope=all', headers: headersA() });
    expect((listActive.json() as { items: Array<{ id: string }> }).items.some((m) => m.id === memo.id)).toBe(false);

    await bundle.app.inject({ method: 'POST', url: `/api/v1/memos/${memo.id}/restore`, headers: headersA() });
    const listRestored = await bundle.app.inject({ method: 'GET', url: '/api/v1/memos?scope=all', headers: headersA() });
    expect((listRestored.json() as { items: Array<{ id: string }> }).items.some((m) => m.id === memo.id)).toBe(true);
  });

  it('supports core flow 2 & 3: 4-level hashtag folder, photo-only memo, multi-folder, delete folder keeps memo', async () => {
    const res = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos',
      headers: headersA(),
      payload: { contentHtml: '<p>관리비 납부 #생활/부동산/트라움/201호 #생활</p>' },
    });
    expect(res.statusCode).toBe(201);
    const memo = res.json() as { id: string; tags: Array<{ id: string; fullPath: string }> };
    const tag201 = memo.tags.find((t) => t.fullPath === '생활/부동산/트라움/201호');
    const tagLife = memo.tags.find((t) => t.fullPath === '생활');
    expect(tag201).toBeTruthy();
    expect(tagLife).toBeTruthy();

    // Parent folder count must be deduplicated (1, not 2)
    const tagsRes = await bundle.app.inject({ method: 'GET', url: '/api/v1/tags', headers: headersA() });
    const flat = (tagsRes.json() as { flat: Array<{ id: string; fullPath: string; memoCount: number }> }).flat;
    expect(flat.find((t) => t.id === tagLife!.id)?.memoCount).toBe(1);

    // Upload PNG & create photo-only memo inside 201호
    const mp = buildMultipart('file', 'meter.png', 'image/png', SAMPLE_PNG);
    const up = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/attachments',
      headers: { ...headersA(), 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(up.statusCode).toBe(201);
    const att = up.json() as { id: string };

    const photoMemo = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos',
      headers: headersA(),
      payload: { contentHtml: '', attachmentIds: [att.id], tagIds: [tag201!.id] },
    });
    expect(photoMemo.statusCode).toBe(201);
    expect((photoMemo.json() as { title: string }).title).toBe('meter.png');

    // Rename 201호 -> 201호실 and verify memo HTML reflects new path
    const ren = await bundle.app.inject({
      method: 'PATCH',
      url: `/api/v1/tags/${tag201!.id}`,
      headers: headersA(),
      payload: { name: '201호실' },
    });
    expect(ren.statusCode).toBe(200);
    const reloaded = await bundle.app.inject({ method: 'GET', url: `/api/v1/memos/${memo.id}`, headers: headersA() });
    expect((reloaded.json() as { contentHtml: string }).contentHtml).toContain('생활/부동산/트라움/201호실');

    // Delete tag -> original memo survives and re-saving does NOT resurrect tag
    const delTag = await bundle.app.inject({ method: 'DELETE', url: `/api/v1/tags/${tag201!.id}`, headers: headersA() });
    expect(delTag.statusCode).toBe(200);
    const afterDel = (await bundle.app.inject({ method: 'GET', url: `/api/v1/memos/${memo.id}`, headers: headersA() })).json() as {
      contentHtml: string;
      revision: number;
      tags: Array<{ id: string; fullPath: string }>;
    };
    expect(afterDel.tags.some((t) => t.id === tag201!.id)).toBe(false);
    expect(afterDel.contentHtml).not.toContain('201호실');

    // 9-level tag rejected
    const tooDeep = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/tags',
      headers: headersA(),
      payload: { path: '1/2/3/4/5/6/7/8/9' },
    });
    expect(tooDeep.statusCode).toBe(400);

    // Cycle move rejected
    const budongsan = flat.find((t) => t.fullPath === '생활/부동산')!;
    const cycle = await bundle.app.inject({
      method: 'PATCH',
      url: `/api/v1/tags/${tagLife!.id}`,
      headers: headersA(),
      payload: { parentId: budongsan.id },
    });
    expect(cycle.statusCode).toBe(400);
  });

  it('autosave: leaves half-typed #tags alone, accepts a repeated request, keeps and restores versions', async () => {
    type Memo = { id: string; revision: number; contentHtml: string; contentText: string; tags: Array<{ fullPath: string }> };
    const put = async (id: string, payload: Record<string, unknown>) => {
      const r = await bundle.app.inject({ method: 'PUT', url: `/api/v1/memos/${id}`, headers: headersA(), payload });
      return { status: r.statusCode, memo: r.json() as Memo };
    };
    const versions = async (id: string, headers = headersA()) => {
      const r = await bundle.app.inject({ method: 'GET', url: `/api/v1/memos/${id}/versions`, headers });
      return (r.json() as { items: Array<{ id: string; preview: string }> }).items;
    };
    const original = '처음에 적어 둔 긴 내용입니다. 실수로 지우면 되돌릴 수 있어야 합니다.';
    const created = await bundle.app.inject({
      method: 'POST', url: '/api/v1/memos', headers: headersA(),
      payload: { contentHtml: `<p>${original}</p>`, autosave: true },
    });
    const { id } = created.json() as Memo;

    // Half-typed tag stays plain text in the background, and becomes a folder on a real save
    const typing = `<p>${original} 끝 #자동저장중</p>`;
    const saveId = crypto.randomUUID();
    const auto = await put(id, { contentHtml: typing, revision: 1, autosave: true, saveId });
    expect(auto.memo).toMatchObject({ revision: 2, contentHtml: typing, tags: [] });

    // The same request again (its answer was lost) is not a conflict; another one is
    expect(await put(id, { contentHtml: typing, revision: 1, autosave: true, saveId })).toMatchObject({
      status: 200, memo: { revision: 2 },
    });
    expect((await put(id, { contentHtml: '<p>다른 기기</p>', revision: 1, saveId: crypto.randomUUID() })).status).toBe(409);

    const final = await put(id, { contentHtml: typing, revision: 2 });
    expect(final.memo.tags.map((t) => t.fullPath)).toEqual(['자동저장중']);

    // One version for the session so far, and another before a large deletion
    expect(await versions(id)).toHaveLength(1);
    expect((await put(id, { contentHtml: '<p>앗</p>', revision: 3, autosave: true })).memo.revision).toBe(4);
    const kept = await versions(id);
    expect(kept).toHaveLength(2);
    expect(kept[0]!.preview).toContain(original);

    // Other users see nothing
    expect(await versions(id, headersB())).toEqual([]);
    const url = `/api/v1/memos/${id}/versions/${kept[0]!.id}`;
    expect((await bundle.app.inject({ method: 'GET', url, headers: headersB() })).statusCode).toBe(404);
    expect((await bundle.app.inject({ method: 'POST', url: `${url}/restore`, headers: headersB() })).statusCode).toBe(404);

    const stale = await bundle.app.inject({
      method: 'POST', url: `${url}/restore`, headers: { ...headersA(), 'if-match': '"1"' },
    });
    expect(stale.statusCode).toBe(409);
    const restored = await bundle.app.inject({
      method: 'POST', url: `${url}/restore`, headers: { ...headersA(), 'if-match': '"4"' },
    });
    expect((restored.json() as Memo).contentText).toContain(original);
    expect((await versions(id))[0]!.preview).toBe('앗');
  });

  it('enforces strict isolation between User A and User B', async () => {
    const mp = buildMultipart('file', 'secret.png', 'image/png', SAMPLE_PNG);
    const attA = (
      await bundle.app.inject({
        method: 'POST',
        url: '/api/v1/attachments',
        headers: { ...headersA(), 'content-type': mp.contentType },
        payload: mp.payload,
      })
    ).json() as { id: string };

    const memoA = (
      await bundle.app.inject({
        method: 'POST',
        url: '/api/v1/memos',
        headers: headersA(),
        payload: { contentHtml: `<p>비밀문서_A_ONLY</p><p><img data-attachment-id="${attA.id}"/></p>` },
      })
    ).json() as { id: string };

    // User B cannot read User A's memo or attachment
    expect((await bundle.app.inject({ method: 'GET', url: `/api/v1/memos/${memoA.id}`, headers: headersB() })).statusCode).toBe(404);
    expect((await bundle.app.inject({ method: 'GET', url: `/api/v1/attachments/${attA.id}/content`, headers: headersB() })).statusCode).toBe(404);

    // User B search cannot see User A's memo
    const searchB = (await bundle.app.inject({ method: 'GET', url: '/api/v1/memos?q=비밀문서_A_ONLY', headers: headersB() })).json() as { items: unknown[] };
    expect(searchB.items).toHaveLength(0);

    // User B cannot embed User A's attachment ID in their own memo
    const memoB = (
      await bundle.app.inject({
        method: 'POST',
        url: '/api/v1/memos',
        headers: headersB(),
        payload: { contentHtml: `<p>시도</p><p><img data-attachment-id="${attA.id}"/></p>`, attachmentIds: [attA.id] },
      })
    ).json() as { contentHtml: string; attachments: unknown[] };
    expect(memoB.attachments).toHaveLength(0);
    expect(memoB.contentHtml).not.toContain(attA.id);
  });

  it('supports external ingest API with scoped token, dedup, revocation, and OCR 503', async () => {
    const tokRes = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/tokens',
      headers: headersA(),
      payload: { name: 'Telegram', scopes: ['ingest:write'] },
    });
    expect(tokRes.statusCode).toBe(201);
    const { id: tokId, token } = tokRes.json() as { id: string; token: string };

    const ing1 = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/ingest',
      headers: { authorization: `Bearer ${token}` },
      payload: { text: '텔레그램 메모', tags: ['수집/텔레그램'], source: 'telegram', external_event_id: 'evt-1' },
    });
    expect(ing1.statusCode).toBe(201);

    const ing2 = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/ingest',
      headers: { authorization: `Bearer ${token}` },
      payload: { text: '텔레그램 메모', tags: ['수집/텔레그램'], source: 'telegram', external_event_id: 'evt-1' },
    });
    expect(ing2.statusCode).toBe(200);
    expect((ing2.json() as { deduplicated: boolean }).deduplicated).toBe(true);

    // Revoke token
    await bundle.app.inject({ method: 'DELETE', url: `/api/v1/tokens/${tokId}`, headers: headersA() });
    const ing3 = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/ingest',
      headers: { authorization: `Bearer ${token}` },
      payload: { text: '차단돼야 함' },
    });
    expect(ing3.statusCode).toBe(401);

    // OCR unconfigured -> 503
    const ocr = await bundle.app.inject({
      method: 'POST',
      url: `/api/v1/memos/${crypto.randomUUID()}/ocr`,
      headers: headersA(),
      payload: { attachmentId: crypto.randomUUID() },
    });
    expect(ocr.statusCode).toBe(503);
  });

  it('exposes taxonomy with tags:read scope (ETag 304) and enforces ingest tag_policy', async () => {
    // Seed a folder and a topic tag for User A
    await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos',
      headers: headersA(),
      payload: { contentHtml: '<p>기존 폴더 메모 #자료/웃긴이야기/생활</p><p>오늘의 #연애 이야기</p>' },
    });

    // Token with ingest:write ONLY -> 403 on taxonomy
    const writeOnly = (
      await bundle.app.inject({
        method: 'POST',
        url: '/api/v1/tokens',
        headers: headersA(),
        payload: { name: 'WriteOnly', scopes: ['ingest:write'] },
      })
    ).json() as { token: string };

    const denied = await bundle.app.inject({
      method: 'GET',
      url: '/api/v1/tags/taxonomy',
      headers: { authorization: `Bearer ${writeOnly.token}` },
    });
    expect(denied.statusCode).toBe(403);

    // Token with ingest:write + tags:read -> 200 & 304 on ETag
    const fullTok = (
      await bundle.app.inject({
        method: 'POST',
        url: '/api/v1/tokens',
        headers: headersA(),
        payload: { name: 'Bot', scopes: ['ingest:write', 'tags:read'] },
      })
    ).json() as { token: string };

    const taxRes = await bundle.app.inject({
      method: 'GET',
      url: '/api/v1/tags/taxonomy',
      headers: { authorization: `Bearer ${fullTok.token}` },
    });
    expect(taxRes.statusCode).toBe(200);
    const etag = taxRes.headers.etag as string;
    expect(etag).toMatch(/^W\/"/);
    const tax = taxRes.json() as {
      folders: Array<{ path: string }>;
      topics: Array<{ name: string }>;
      rules: { maxDepth: number; separator: string };
    };
    expect(tax.folders.some((f) => f.path === '자료/웃긴이야기/생활')).toBe(true);
    expect(tax.topics.some((t) => t.name === '연애')).toBe(true);
    expect(tax.rules).toEqual({ maxDepth: 8, separator: '/' });

    const notMod = await bundle.app.inject({
      method: 'GET',
      url: '/api/v1/tags/taxonomy',
      headers: { authorization: `Bearer ${fullTok.token}`, 'if-none-match': etag },
    });
    expect(notMod.statusCode).toBe(304);

    // User B cannot see User A's taxonomy
    const taxB = (
      await bundle.app.inject({
        method: 'GET',
        url: '/api/v1/tags/taxonomy',
        headers: headersB(),
      })
    ).json() as { folders: Array<{ path: string }> };
    expect(taxB.folders.some((f) => f.path === '자료/웃긴이야기/생활')).toBe(false);

    // Ingest with existing_or_inbox + allow_new_topics + unknown folder -> fallback applied, new topic allowed, unknown folder NOT created
    const ingFb = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/ingest',
      headers: { authorization: `Bearer ${fullTok.token}` },
      payload: {
        title: '봇 수집 테스트',
        text: '임의 폴더 차단 확인',
        tags: ['없는폴더/하위', '신규주제'],
        tag_policy: 'existing_or_inbox',
        allow_new_topics: true,
        fallback_tag: '수집/검토',
      },
    });
    expect(ingFb.statusCode).toBe(201);
    const fbBody = ingFb.json() as {
      memo: { customTitle: string | null; tags: Array<{ fullPath: string }> };
      matched_tags: string[];
      unmatched_tags: string[];
      fallback_applied: boolean;
    };
    expect(fbBody.memo.customTitle).toBe('봇 수집 테스트');
    expect(fbBody.unmatched_tags).toEqual(['없는폴더/하위']);
    expect(fbBody.matched_tags).toEqual(['신규주제']);
    expect(fbBody.fallback_applied).toBe(true);
    expect(fbBody.memo.tags.map((t) => t.fullPath)).toContain('수집/검토');
    expect(fbBody.memo.tags.map((t) => t.fullPath)).not.toContain('없는폴더/하위');

    // Ingest with existing_only -> ignores unknown tags without fallback
    const ingOnly = (
      await bundle.app.inject({
        method: 'POST',
        url: '/api/v1/ingest',
        headers: { authorization: `Bearer ${fullTok.token}` },
        payload: {
          text: '기존 폴더만 허용',
          tags: ['자료/웃긴이야기/생활', '무시될폴더/테스트'],
          tag_policy: 'existing_only',
        },
      })
    ).json() as { matched_tags: string[]; unmatched_tags: string[]; fallback_applied: boolean };
    expect(ingOnly.matched_tags).toEqual(['자료/웃긴이야기/생활']);
    expect(ingOnly.unmatched_tags).toEqual(['무시될폴더/테스트']);
    expect(ingOnly.fallback_applied).toBe(false);
  });

  it('validates ZIP v2 independent sample import, re-import dedup, selective export, and tamper rejection', async () => {
    const sampleZip = await fs.readFile(path.resolve(process.cwd(), 'fixtures', 'windows-offline-sample.zip'));

    // 1. Preview independent Windows sample ZIP
    const mp1 = buildMultipart('file', 'windows-offline-sample.zip', 'application/zip', sampleZip);
    const prev1 = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/import/preview',
      headers: { ...headersB(), 'content-type': mp1.contentType },
      payload: mp1.payload,
    });
    expect(prev1.statusCode).toBe(200);
    const p1 = prev1.json() as { jobId: string; items: Array<{ status: string; sourceMemoId: string }> };
    expect(p1.items).toHaveLength(2);
    expect(p1.items.every((i) => i.status === 'new')).toBe(true);

    // User A cannot confirm User B's import job
    const hijack = await bundle.app.inject({
      method: 'POST',
      url: `/api/v1/import/${p1.jobId}/confirm`,
      headers: headersA(),
      payload: { decisions: {} },
    });
    expect(hijack.statusCode).toBe(404);

    // Confirm as User B
    const conf1 = await bundle.app.inject({
      method: 'POST',
      url: `/api/v1/import/${p1.jobId}/confirm`,
      headers: headersB(),
      payload: { decisions: {} },
    });
    expect(conf1.statusCode).toBe(200);
    expect((conf1.json() as { summary: { created: number } }).summary.created).toBe(2);

    // 2. Re-import same ZIP -> unchanged (no duplicates)
    const mp2 = buildMultipart('file', 'windows-offline-sample.zip', 'application/zip', sampleZip);
    const prev2 = (
      await bundle.app.inject({
        method: 'POST',
        url: '/api/v1/import/preview',
        headers: { ...headersB(), 'content-type': mp2.contentType },
        payload: mp2.payload,
      })
    ).json() as { items: Array<{ status: string }> };
    expect(prev2.items.every((i) => i.status === 'unchanged')).toBe(true);

    // 3. Selective export excludes unselected memos/attachments
    const tagsB = (await bundle.app.inject({ method: 'GET', url: '/api/v1/tags', headers: headersB() })).json() as {
      flat: Array<{ id: string; fullPath: string }>;
    };
    const secTag = tagsB.flat.find((t) => t.fullPath === '업무/보안')!;
    const expRes = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/export',
      headers: headersB(),
      payload: { format: 'zip_v2', scope: 'tag', tagId: secTag.id, includeAttachments: true },
    });
    expect(expRes.statusCode).toBe(200);
    const expZip = await JSZip.loadAsync(expRes.rawPayload);
    const manifest = JSON.parse(await expZip.file('manifest.json')!.async('string')) as {
      memos: unknown[];
      attachments: unknown[];
      is_partial: boolean;
    };
    expect(manifest.is_partial).toBe(true);
    expect(manifest.memos).toHaveLength(1);
    expect(manifest.attachments).toHaveLength(0); // Only memo 1 had the PNG

    // 4. Tampered checksum rejected
    const badZip = await JSZip.loadAsync(sampleZip);
    badZip.file('tags.json', '[]');
    const badBuf = await badZip.generateAsync({ type: 'nodebuffer' });
    const mpBad = buildMultipart('file', 'tampered.zip', 'application/zip', badBuf);
    const prevBad = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/import/preview',
      headers: { ...headersB(), 'content-type': mpBad.contentType },
      payload: mpBad.payload,
    });
    expect(prevBad.statusCode).toBe(400);

    // 5. Unknown format rejected
    const mpRar = buildMultipart('file', 'old.rar', 'application/octet-stream', Buffer.from('Rar!'));
    const prevRar = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/import/preview',
      headers: { ...headersB(), 'content-type': mpRar.contentType },
      payload: mpRar.payload,
    });
    expect(prevRar.statusCode).toBe(400);
  });

  it('pre-registers folder presets when empty, auto-deletes unregistered folders on memo deletion, and bulk-changes memo folders', async () => {
    // 1. Pre-register hierarchical folder presets for User B
    const reg = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/tags/presets',
      headers: headersB(),
      payload: { paths: '#프리셋/업무/기획\n#프리셋/생활/201호' },
    });
    expect(reg.statusCode).toBe(201);
    const regBody = reg.json() as { registeredCount: number; flat: Array<{ fullPath: string; isRegistered?: boolean }> };
    expect(regBody.registeredCount).toBe(2);
    expect(regBody.flat.some((t) => t.fullPath === '프리셋/업무/기획' && t.isRegistered)).toBe(true);
    expect(regBody.flat.some((t) => t.fullPath === '프리셋/생활' && t.isRegistered)).toBe(true);

    // 2. Create memo with unregistered hierarchical folder hashtag -> folder is auto-created
    const tempMemoRes = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos',
      headers: headersB(),
      payload: { contentHtml: '<p>임시 프로젝트 기록 #미등록임시/하위폴더/초안 #단일주제</p>' },
    });
    expect(tempMemoRes.statusCode).toBe(201);
    const tempMemo = tempMemoRes.json() as { id: string };

    const tagsWithTemp = (
      await bundle.app.inject({ method: 'GET', url: '/api/v1/tags', headers: headersB() })
    ).json() as { flat: Array<{ id: string; fullPath: string; isRegistered?: boolean }> };
    const tempRoot = tagsWithTemp.flat.find((t) => t.fullPath === '미등록임시');
    const presetTarget = tagsWithTemp.flat.find((t) => t.fullPath === '프리셋/업무/기획')!;
    expect(tempRoot).toBeTruthy();
    expect(tempRoot?.isRegistered).toBe(false);

    // 3. Bulk-change memos from unregistered folder subtree -> registered preset folder
    const bulkMove = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/memos/bulk-folder',
      headers: headersB(),
      payload: {
        source: { type: 'tag', tagId: tempRoot!.id, includeDescendants: true },
        target: { type: 'tag', tagId: presetTarget.id },
      },
    });
    expect(bulkMove.statusCode).toBe(200);
    expect((bulkMove.json() as { affected: number }).affected).toBe(1);

    // Unregistered folder structure must be auto-deleted now that it is empty, while topic tag & preset remain
    const afterBulkTags = (
      await bundle.app.inject({ method: 'GET', url: '/api/v1/tags?includeEmpty=true', headers: headersB() })
    ).json() as { flat: Array<{ fullPath: string }> };
    expect(afterBulkTags.flat.some((t) => t.fullPath.startsWith('미등록임시'))).toBe(false);
    expect(afterBulkTags.flat.some((t) => t.fullPath === '프리셋/업무/기획')).toBe(true);

    const updatedMemo = (
      await bundle.app.inject({ method: 'GET', url: `/api/v1/memos/${tempMemo.id}`, headers: headersB() })
    ).json() as { contentHtml: string; tags: Array<{ fullPath: string }> };
    expect(updatedMemo.tags.map((t) => t.fullPath)).toContain('프리셋/업무/기획');
    expect(updatedMemo.tags.map((t) => t.fullPath)).toContain('단일주제');
    expect(updatedMemo.contentHtml).toContain('프리셋/업무/기획');
    expect(updatedMemo.contentHtml).not.toContain('미등록임시');

    // 4. Create another memo with an unregistered folder and delete the memo -> unregistered folder auto-deletes
    const m2 = (
      await bundle.app.inject({
        method: 'POST',
        url: '/api/v1/memos',
        headers: headersB(),
        payload: { contentHtml: '<p>삭제 테스트 #일회용폴더/하위1</p>' },
      })
    ).json() as { id: string };
    await bundle.app.inject({ method: 'DELETE', url: `/api/v1/memos/${m2.id}?permanent=true`, headers: headersB() });

    const afterDelTags = (
      await bundle.app.inject({ method: 'GET', url: '/api/v1/tags?includeEmpty=true', headers: headersB() })
    ).json() as { flat: Array<{ fullPath: string }> };
    expect(afterDelTags.flat.some((t) => t.fullPath.startsWith('일회용폴더'))).toBe(false);
    expect(afterDelTags.flat.some((t) => t.fullPath === '프리셋/생활/201호')).toBe(true);
  });
});
