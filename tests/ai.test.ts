import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AiOrganizeSuggestionDTO, AiSkippedMemoDTO, AiSummaryDTO, MemoDTO } from '@nuni-moa/core';
import { buildApp, type AppBundle } from '../apps/api/src/app.js';
import { runMigrations } from '../apps/api/src/db/migrate.js';
import { createPool } from '../apps/api/src/db/pool.js';
import { hashPassword } from '../apps/api/src/security/crypto.js';
import { createAiProvider, OpenClawProvider } from '../apps/api/src/services/ai.js';
import { LocalStorageProvider } from '../apps/api/src/storage/local.js';

interface Call {
  auth?: string;
  model: string;
  input: { folders: string[]; topics: string[]; memos: { n: number; text: string }[]; text: string };
}

/** 오픈클로 Gateway의 /v1/chat/completions 대역 */
class FakeOpenClaw {
  url = '';
  calls: Call[] = [];
  status = 200;
  delayMs = 0;
  answer: (input: Call['input']) => string = () => '{"items":[]}';
  server = http.createServer((req, res) => {
    void (async () => {
      let raw = '';
      for await (const c of req) raw += String(c);
      const body = JSON.parse(raw) as { model: string; messages: { role: string; content: string }[] };
      const input = JSON.parse(body.messages[1]!.content) as Call['input'];
      this.calls.push({ auth: req.headers.authorization, model: body.model, input });
      await new Promise((r) => setTimeout(r, this.delayMs));
      res.writeHead(this.status, { 'content-type': 'application/json' });
      res.end(this.status === 200 ? JSON.stringify({ choices: [{ message: { content: this.answer(input) } }] }) : '{"error":"secret detail"}');
    })();
  });
  async start() {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
}

describe('AI 미분류 정리와 요약', () => {
  const claw = new FakeOpenClaw();
  const suffix = crypto.randomBytes(4).toString('hex');
  const names = [`aia_${suffix}`, `aib_${suffix}`];
  let bundle: AppBundle;
  let tmpDir: string;
  let a: ReturnType<typeof client>;
  let b: ReturnType<typeof client>;

  function client(cookie: string, csrf: string) {
    return async <T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object) => {
      const res = await bundle.app.inject({ method, url: `/api/v1${url}`, headers: { cookie, 'x-csrf-token': csrf }, payload });
      return { status: res.statusCode, body: res.json() as T & { error?: string; message?: string }, raw: res.body };
    };
  }
  async function login(username: string) {
    const res = await bundle.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password: 'StrongPass1234!' } });
    const body = res.json() as { csrfToken: string; capabilities: { aiAvailable: boolean } };
    expect(body.capabilities.aiAvailable).toBe(true);
    return client(String(res.headers['set-cookie']).split(';')[0]!, body.csrfToken);
  }
  const memo = async (text: string, extra: object = {}) =>
    (await a<MemoDTO>('POST', '/memos', { contentHtml: `<p>${text}</p>`, ...extra })).body;
  const organize = (ids: string[], as = a) =>
    as<{ items: AiOrganizeSuggestionDTO[]; skipped: AiSkippedMemoDTO[] }>('POST', '/ai/organize', { memoIds: ids });

  beforeAll(async () => {
    await claw.start();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'moa-ai-'));
    const pool = createPool();
    await runMigrations(pool);
    const hash = await hashPassword('StrongPass1234!');
    for (const n of names) {
      await pool.query(`INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $1, $2, 'user')`, [n, hash]);
    }
    bundle = await buildApp({
      pool,
      storage: new LocalStorageProvider(tmpDir),
      logger: false,
      disableRateLimit: true,
      aiProvider: new OpenClawProvider({ url: claw.url, token: 'claw-token', agent: 'moa', timeoutMs: 400 }),
    });
    a = await login(names[0]!);
    b = await login(names[1]!);
  });
  beforeEach(() => {
    claw.calls = [];
    claw.status = 200;
    claw.delayMs = 0;
    claw.answer = () => '{"items":[]}';
  });
  afterAll(async () => {
    await bundle.pool.query(`DELETE FROM users WHERE username = ANY($1)`, [names]);
    await bundle.close();
    await bundle.pool.end();
    claw.server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('주소와 토큰이 모두 있을 때만 켜진다', () => {
    const cfg = { url: 'http://x', token: 't', agent: 'moa', timeoutMs: 1 };
    expect(createAiProvider('openclaw', cfg).isAvailable).toBe(true);
    expect(createAiProvider('openclaw', { ...cfg, token: '' }).isAvailable).toBe(false);
    expect(createAiProvider('none', cfg).isAvailable).toBe(false);
  });

  it('동의하기 전에는 아무것도 보내지 않는다', async () => {
    const m = await memo('동의 전 메모');
    expect((await organize([m.id])).body.error).toBe('AI_CONSENT_REQUIRED');
    expect((await a('POST', `/memos/${m.id}/ai/summary`)).status).toBe(403);
    expect(claw.calls).toHaveLength(0);
    for (const c of [a, b]) await c('PATCH', '/settings', { aiEnabled: true, externalAiConsent: true });
  });

  it('있는 폴더와 한 단계 태그만 제안하고, 메모는 바꾸지 않는다', async () => {
    await a('POST', '/tags', { path: '생활/부동산' });
    const plain = await memo('201호 월세 계약 만료');
    const titled = await memo('회의 내용', { customTitle: '내가 붙인 제목' });
    claw.answer = () =>
      '```json\n' +
      JSON.stringify({
        items: [
          { n: 1, title: '201호 계약', folder: '#생활/부동산', tags: ['#계약', '가/나', '월 세', '계약', '하나', '둘'] },
          { n: 2, title: 'AI 제목', folder: '없는/폴더', tags: 'x' },
        ],
      }) +
      '\n```';
    const res = await organize([plain.id, titled.id]);
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ memoId: plain.id, revision: 1, title: '201호 계약', folder: '생활/부동산', tags: ['계약', '월세', '하나'] });
    expect(res.body.items[1]).toMatchObject({ memoId: titled.id, title: null, folder: null, tags: [] });
    expect(claw.calls[0]).toMatchObject({ auth: 'Bearer claw-token', model: 'openclaw/moa' });
    expect(claw.calls[0]!.input.folders).toContain('생활/부동산');
    const after = await a<MemoDTO>('GET', `/memos/${plain.id}`);
    expect(after.body).toMatchObject({ revision: 1, tags: [], customTitle: null });
  });

  it('허용하지 않은 메모, 이미 분류한 메모, 남의 메모는 보내지 않는다', async () => {
    const blocked = await memo('비공개 자료', { externalAiAllowed: false });
    const sorted = await memo('분류된 자료', { tagPaths: ['정리됨'] });
    const res = await organize([blocked.id, sorted.id]);
    expect(res.body).toEqual({ items: [], skipped: [{ memoId: blocked.id, title: '비공개 자료', reason: 'not_allowed' }] });
    expect((await a('POST', `/memos/${blocked.id}/ai/summary`)).body.error).toBe('AI_MEMO_NOT_ALLOWED');
    expect((await organize([blocked.id], b)).body).toEqual({ items: [], skipped: [] });
    expect((await b('POST', `/memos/${sorted.id}/ai/summary`)).status).toBe(404);
    expect((await b('PATCH', `/memos/${blocked.id}/ai-access`, { allowed: true })).status).toBe(404);
    expect(claw.calls).toHaveLength(0);

    expect((await a('PATCH', `/memos/${blocked.id}/ai-access`, { allowed: true })).status).toBe(200);
    const again = await organize([blocked.id]);
    expect(again.body.skipped).toEqual([{ memoId: blocked.id, title: '비공개 자료', reason: 'no_answer' }]);
    expect(claw.calls).toHaveLength(1);
  });

  it('요약은 글만 돌려주고, 저장할 때 태그가 될 #은 뺀다', async () => {
    const m = await memo('긴 글입니다');
    claw.answer = (input) => `요약: ${input.text}\n#1 할 일`;
    const res = await a<AiSummaryDTO>('POST', `/memos/${m.id}/ai/summary`);
    expect(res.body).toEqual({ summary: '요약: 긴 글입니다\n1 할 일', truncated: false });
    expect((await a<MemoDTO>('GET', `/memos/${m.id}`)).body.revision).toBe(1);
  });

  it('오픈클로가 실패하면 이유를 알리되 내부 내용은 드러내지 않는다', async () => {
    const m = await memo('오류 확인');
    const summary = () => a('POST', `/memos/${m.id}/ai/summary`);
    for (const [status, code] of [[401, 'AI_AUTH'], [429, 'AI_LIMIT'], [500, 'AI_FAILED']] as const) {
      claw.status = status;
      const res = await summary();
      expect(res.body.error).toBe(code);
      expect(res.raw).not.toContain('secret detail');
    }
    claw.status = 200;
    claw.answer = () => 'JSON이 아닌 답';
    expect((await organize([m.id])).body.error).toBe('AI_BAD_RESPONSE');
    claw.delayMs = 700;
    expect((await summary()).body.error).toBe('AI_TIMEOUT');
  });
});
