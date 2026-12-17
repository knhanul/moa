import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type AppBundle } from '../apps/api/src/app.js';
import { runMigrations } from '../apps/api/src/db/migrate.js';
import { createPool } from '../apps/api/src/db/pool.js';
import { hashPassword } from '../apps/api/src/security/crypto.js';
import { NuniIdClient, pkceChallenge, readFlow, signFlow, type HttpFn, type NuniIdConfig } from '../apps/api/src/security/nuni-id.js';
import { LocalStorageProvider } from '../apps/api/src/storage/local.js';

const ISSUER = 'https://id.example.test';
const CFG: NuniIdConfig = {
  issuer: ISSUER,
  clientId: 'nuni-moa-web',
  clientSecret: 'test-secret-' + crypto.randomBytes(8).toString('hex'),
  redirectUri: 'https://moa.example.test/auth/nuni/callback',
  postLogoutUri: 'https://moa.example.test/',
  brand: 'nuni',
  idpHint: 'kakao',
  logoutSso: true,
};

/** 가짜 누니 ID — 디스커버리·JWKS·토큰·폐기 엔드포인트 */
class FakeNuniId {
  key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  rogue = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  codes = new Map<string, { challenge: string; nonce: string; sub: string; redirectUri: string; brand: string; nonceOverride?: string; signWithRogue?: boolean }>();
  revoked: string[] = [];
  tokenCalls = 0;

  issueCode(authUrl: string, sub: string, opts: { brand?: string; nonceOverride?: string; signWithRogue?: boolean } = {}) {
    const u = new URL(authUrl);
    const code = crypto.randomBytes(16).toString('hex');
    this.codes.set(code, {
      challenge: u.searchParams.get('code_challenge')!,
      nonce: u.searchParams.get('nonce')!,
      redirectUri: u.searchParams.get('redirect_uri')!,
      sub,
      brand: opts.brand ?? 'nuni',
      nonceOverride: opts.nonceOverride,
      signWithRogue: opts.signWithRogue,
    });
    return { code, state: u.searchParams.get('state')! };
  }

  sign(payload: Record<string, unknown>, rogue = false) {
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'k1' })).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.sign('RSA-SHA256', Buffer.from(h + '.' + p), (rogue ? this.rogue : this.key).privateKey).toString('base64url');
    return h + '.' + p + '.' + sig;
  }

  http: HttpFn = async (url, init) => {
    if (url === ISSUER + '/.well-known/openid-configuration') {
      return {
        status: 200,
        json: {
          issuer: ISSUER,
          authorization_endpoint: ISSUER + '/oauth/authorize',
          token_endpoint: ISSUER + '/oauth/token',
          jwks_uri: ISSUER + '/.well-known/jwks.json',
          end_session_endpoint: ISSUER + '/oauth/end_session',
          revocation_endpoint: ISSUER + '/oauth/revoke',
        },
      };
    }
    if (url === ISSUER + '/.well-known/jwks.json') {
      const jwk = this.key.publicKey.export({ format: 'jwk' });
      return { status: 200, json: { keys: [{ ...jwk, kid: 'k1', use: 'sig', alg: 'RS256' }] } };
    }
    if (url === ISSUER + '/oauth/token') {
      this.tokenCalls++;
      const expectAuth = 'Basic ' + Buffer.from(CFG.clientId + ':' + CFG.clientSecret).toString('base64');
      if (init?.headers?.Authorization !== expectAuth) return { status: 401, json: { error: 'invalid_client' } };
      const f = new URLSearchParams(init?.body ?? '');
      const c = this.codes.get(f.get('code') ?? '');
      if (!c) return { status: 400, json: { error: 'invalid_grant' } };
      this.codes.delete(f.get('code')!);
      if (f.get('redirect_uri') !== c.redirectUri || pkceChallenge(f.get('code_verifier') ?? '') !== c.challenge) {
        return { status: 400, json: { error: 'invalid_grant' } };
      }
      const access = 'at_' + crypto.randomBytes(8).toString('hex');
      const now = Math.floor(Date.now() / 1000);
      const idToken = this.sign(
        {
          iss: ISSUER,
          aud: CFG.clientId,
          sub: c.sub,
          exp: now + 900,
          iat: now,
          nonce: c.nonceOverride ?? c.nonce,
          brand_id: c.brand,
          nickname: '승희',
          at_hash: crypto.createHash('sha256').update(access).digest().subarray(0, 16).toString('base64url'),
        },
        c.signWithRogue,
      );
      return { status: 200, json: { access_token: access, id_token: idToken, refresh_token: 'rt_x', token_type: 'Bearer' } };
    }
    if (url === ISSUER + '/oauth/revoke') {
      this.revoked.push(new URLSearchParams(init?.body ?? '').get('token') ?? '');
      return { status: 200, json: {} };
    }
    return { status: 404, json: {} };
  };
}

function cookiesOf(h: string | string[] | undefined): Record<string, string> {
  const arr = Array.isArray(h) ? h : h ? [h] : [];
  const out: Record<string, string> = {};
  for (const c of arr) {
    const [kv] = c.split(';');
    const i = kv!.indexOf('=');
    out[kv!.slice(0, i)] = kv!.slice(i + 1);
  }
  return out;
}

describe('누니 ID(카카오) 로그인', () => {
  let bundle: AppBundle;
  let tmpDir: string;
  const idp = new FakeNuniId();
  const suffix = crypto.randomBytes(4).toString('hex');
  const pwUser = `carol_${suffix}`;
  const subA = crypto.randomUUID();
  const subB = crypto.randomUUID();

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'moa-nuni-'));
    const pool = createPool();
    await runMigrations(pool);
    const r = await pool.query<{ id: string }>(
      `INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $1, $2, 'admin') RETURNING id`,
      [pwUser, await hashPassword('StrongPass1234!')],
    );
    await pool.query('INSERT INTO user_settings (user_id) VALUES ($1)', [r.rows[0]!.id]);
    bundle = await buildApp({
      pool,
      storage: new LocalStorageProvider(tmpDir),
      logger: false,
      disableRateLimit: true,
      nuniClient: new NuniIdClient(CFG, idp.http),
    });
  });

  afterAll(async () => {
    await bundle.pool.query(
      `DELETE FROM users WHERE username = $1 OR id IN (SELECT user_id FROM user_identities WHERE subject = ANY($2::text[]))`,
      [pwUser, [subA, subB]],
    );
    await bundle.close();
    await bundle.pool.end();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function startLogin() {
    const res = await bundle.app.inject({ method: 'GET', url: '/auth/nuni/login' });
    expect(res.statusCode).toBe(303);
    const flow = cookiesOf(res.headers['set-cookie']).nuni_moa_oidc!;
    return { location: String(res.headers.location), flow };
  }

  async function callback(flow: string | null, query: Record<string, string>, extraCookie = '') {
    const cookie = [flow ? `nuni_moa_oidc=${flow}` : '', extraCookie].filter(Boolean).join('; ');
    return bundle.app.inject({
      method: 'GET',
      url: '/auth/nuni/callback?' + new URLSearchParams(query).toString(),
      headers: cookie ? { cookie } : {},
    });
  }

  async function kakaoLogin(sub: string) {
    const { location, flow } = await startLogin();
    const { code, state } = idp.issueCode(location, sub);
    const res = await callback(flow, { code, state, iss: ISSUER });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/');
    const sid = cookiesOf(res.headers['set-cookie']).nuni_moa_sid;
    expect(sid).toBeTruthy();
    const me = await bundle.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: `nuni_moa_sid=${sid}` } });
    const body = me.json() as { user: { id: string; role: string; username: string }; csrfToken: string };
    return { sid: sid!, user: body.user, csrf: body.csrfToken };
  }

  it('로그인 시작: 누니 ID 로 PKCE(S256)·state·nonce 와 함께 보낸다', async () => {
    const res = await bundle.app.inject({ method: 'GET', url: '/auth/nuni/login' });
    expect(res.statusCode).toBe(303);
    const u = new URL(String(res.headers.location));
    expect(u.origin + u.pathname).toBe(ISSUER + '/oauth/authorize');
    expect(u.searchParams.get('client_id')).toBe('nuni-moa-web');
    expect(u.searchParams.get('redirect_uri')).toBe(CFG.redirectUri);
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get('state')!.length).toBeGreaterThanOrEqual(32);
    expect(u.searchParams.get('nonce')).toBeTruthy();
    expect(u.searchParams.get('idp_hint')).toBe('kakao');
    const sc = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('nuni_moa_oidc='))!;
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/Path=\/auth\/nuni/);
    expect(sc).toMatch(/SameSite=Lax/i);
    // verifier 는 URL 에 나가지 않는다
    const flow = readFlow(cookiesOf(res.headers['set-cookie']).nuni_moa_oidc, CFG)!;
    expect(u.searchParams.get('code_challenge')).toBe(pkceChallenge(flow.verifier));
    expect(String(res.headers.location)).not.toContain(flow.verifier);
  });

  it('콜백: state 가 틀리거나 흐름 쿠키가 없으면 거절한다', async () => {
    const { location, flow } = await startLogin();
    const { code } = idp.issueCode(location, subA);
    const bad = await callback(flow, { code, state: 'wrong-state' });
    expect(bad.statusCode).toBe(303);
    expect(bad.headers.location).toBe('/?nuni_error=state');
    expect(cookiesOf(bad.headers['set-cookie']).nuni_moa_sid).toBeUndefined();

    const noFlow = await callback(null, { code, state: 'x' });
    expect(noFlow.headers.location).toBe('/?nuni_error=state');

    const forged = signFlow({ state: 's', nonce: 'n', verifier: 'v', mode: 'login', exp: Date.now() / 1000 + 60 }, { ...CFG, clientSecret: 'other' });
    const forgedRes = await callback(forged, { code, state: 's' });
    expect(forgedRes.headers.location).toBe('/?nuni_error=state');

    const expired = signFlow({ state: 's', nonce: 'n', verifier: 'v', mode: 'login', exp: Date.now() / 1000 - 1 }, CFG);
    expect((await callback(expired, { code, state: 's' })).headers.location).toBe('/?nuni_error=state');

    const denied = await callback(flow, { error: 'access_denied' });
    expect(denied.headers.location).toBe('/?nuni_error=access_denied');
    expect(idp.tokenCalls).toBe(0);
  });

  it('id_token 검증: 서명·nonce·브랜드가 틀리면 거절한다', async () => {
    for (const [opts, expected] of [
      [{ signWithRogue: true }, 'token'],
      [{ nonceOverride: 'evil' }, 'token'],
      [{ brand: 'gildam' }, 'brand'],
    ] as const) {
      const { location, flow } = await startLogin();
      const { code, state } = idp.issueCode(location, subA, opts);
      const res = await callback(flow, { code, state });
      expect(res.headers.location).toBe(`/?nuni_error=${expected}`);
      expect(cookiesOf(res.headers['set-cookie']).nuni_moa_sid).toBeUndefined();
    }
    const cnt = await bundle.pool.query('SELECT 1 FROM user_identities WHERE subject = $1', [subA]);
    expect(cnt.rowCount).toBe(0);
  });

  it('처음 온 누니 회원은 일반 계정이 자동으로 생기고, 다음에도 같은 계정으로 들어온다', async () => {
    const first = await kakaoLogin(subA);
    expect(first.user.role).toBe('user');
    expect(first.user.username).toMatch(/^nuni_[0-9a-f]{12}/);
    expect(idp.revoked).toContain('rt_x');

    const row = await bundle.pool.query<{ password_hash: string; display_name: string }>(
      'SELECT u.password_hash, u.display_name FROM users u JOIN user_identities i ON i.user_id = u.id WHERE i.subject = $1',
      [subA],
    );
    expect(row.rows[0]!.password_hash).toBe('!nuni-id');
    expect(row.rows[0]!.display_name).toBe('승희');

    // 비밀번호로는 들어올 수 없다
    const pw = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: first.user.username, password: '!nuni-id' },
    });
    expect(pw.statusCode).toBe(401);

    const second = await kakaoLogin(subA);
    expect(second.user.id).toBe(first.user.id);

    // 비밀번호 없는 계정은 연결 해제 불가
    const st = await bundle.app.inject({ method: 'GET', url: '/api/v1/auth/nuni', headers: { cookie: `nuni_moa_sid=${second.sid}` } });
    expect(st.json()).toMatchObject({ available: true, linked: true, hasPassword: false });
    const unlink = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/auth/nuni/unlink',
      headers: { cookie: `nuni_moa_sid=${second.sid}`, 'x-csrf-token': second.csrf },
    });
    expect(unlink.statusCode).toBe(409);

    // 로그아웃: 모아 세션 삭제 + 누니 ID 통합 로그아웃 주소
    const out = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie: `nuni_moa_sid=${second.sid}`, 'x-csrf-token': second.csrf },
    });
    expect(out.statusCode).toBe(200);
    const redirectUrl = new URL((out.json() as { redirectUrl: string }).redirectUrl);
    expect(redirectUrl.origin + redirectUrl.pathname).toBe(ISSUER + '/oauth/end_session');
    expect(redirectUrl.searchParams.get('client_id')).toBe('nuni-moa-web');
    expect(redirectUrl.searchParams.get('post_logout_redirect_uri')).toBe(CFG.postLogoutUri);
    expect(redirectUrl.searchParams.get('id_token_hint')).toBeTruthy();
    const after = await bundle.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: `nuni_moa_sid=${second.sid}` } });
    expect((after.json() as { user: unknown }).user).toBeNull();
  });

  it('비밀번호 계정에 카카오를 연결하면 카카오 로그인으로 같은 계정에 들어오고, 해제할 수 있다', async () => {
    const login = await bundle.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: pwUser, password: 'StrongPass1234!' } });
    expect(login.statusCode).toBe(200);
    const sid = cookiesOf(login.headers['set-cookie']).nuni_moa_sid!;
    const { csrfToken, user } = login.json() as { csrfToken: string; user: { id: string } };
    const sess = `nuni_moa_sid=${sid}`;

    // 비밀번호 로그인은 통합 로그아웃 주소를 주지 않음 (아래에서 연결 후 확인)
    const noCsrf = await bundle.app.inject({ method: 'POST', url: '/api/v1/auth/nuni/link', headers: { cookie: sess } });
    expect(noCsrf.statusCode).toBe(403);

    const start = await bundle.app.inject({ method: 'POST', url: '/api/v1/auth/nuni/link', headers: { cookie: sess, 'x-csrf-token': csrfToken } });
    expect(start.statusCode).toBe(200);
    const flow = cookiesOf(start.headers['set-cookie']).nuni_moa_oidc!;
    const linkUrl = (start.json() as { url: string }).url;

    // 다른 사람 세션으로 콜백을 받으면 거절
    {
      const { code, state } = idp.issueCode(linkUrl, subB);
      const res = await callback(flow, { code, state });
      expect(res.headers.location).toBe('/?nuni_error=link_session');
    }

    const start2 = await bundle.app.inject({ method: 'POST', url: '/api/v1/auth/nuni/link', headers: { cookie: sess, 'x-csrf-token': csrfToken } });
    const flow2 = cookiesOf(start2.headers['set-cookie']).nuni_moa_oidc!;
    // 이미 다른 계정에 연결된 카카오(subA)는 연결 불가
    {
      const { code, state } = idp.issueCode((start2.json() as { url: string }).url, subA);
      const res = await callback(flow2, { code, state }, sess);
      expect(res.headers.location).toBe('/?nuni_error=linked_elsewhere');
    }

    const start3 = await bundle.app.inject({ method: 'POST', url: '/api/v1/auth/nuni/link', headers: { cookie: sess, 'x-csrf-token': csrfToken } });
    const flow3 = cookiesOf(start3.headers['set-cookie']).nuni_moa_oidc!;
    const { code, state } = idp.issueCode((start3.json() as { url: string }).url, subB);
    const linked = await callback(flow3, { code, state }, sess);
    expect(linked.headers.location).toBe('/?nuni=linked');

    const st = await bundle.app.inject({ method: 'GET', url: '/api/v1/auth/nuni', headers: { cookie: sess } });
    expect(st.json()).toMatchObject({ linked: true, hasPassword: true, nickname: '승희' });

    // 연결 후 카카오 로그인 → 같은 계정, 역할 유지
    const viaKakao = await kakaoLogin(subB);
    expect(viaKakao.user.id).toBe(user.id);
    expect(viaKakao.user.role).toBe('admin');

    const again = await bundle.app.inject({ method: 'POST', url: '/api/v1/auth/nuni/link', headers: { cookie: sess, 'x-csrf-token': csrfToken } });
    expect(again.statusCode).toBe(409);

    const unlink = await bundle.app.inject({ method: 'POST', url: '/api/v1/auth/nuni/unlink', headers: { cookie: sess, 'x-csrf-token': csrfToken } });
    expect(unlink.json()).toMatchObject({ ok: true, unlinked: true });
    const st2 = await bundle.app.inject({ method: 'GET', url: '/api/v1/auth/nuni', headers: { cookie: sess } });
    expect(st2.json()).toMatchObject({ linked: false, hasPassword: true });

    // 해제 후 같은 카카오로 로그인하면 관리자 계정이 아니라 새 일반 계정
    const fresh = await kakaoLogin(subB);
    expect(fresh.user.id).not.toBe(user.id);
    expect(fresh.user.role).toBe('user');
  });

  it('설정되지 않으면 카카오 버튼을 숨기고 시작을 막는다', async () => {
    const off = await buildApp({
      pool: bundle.pool,
      storage: new LocalStorageProvider(tmpDir),
      logger: false,
      disableRateLimit: true,
      nuniClient: new NuniIdClient({ ...CFG, clientId: '', clientSecret: '' }, idp.http),
    });
    const me = await off.app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect((me.json() as { capabilities: { nuniLoginAvailable: boolean } }).capabilities.nuniLoginAvailable).toBe(false);
    const res = await off.app.inject({ method: 'GET', url: '/auth/nuni/login' });
    expect(res.headers.location).toBe('/?nuni_error=not_configured');
    await off.app.close();
  });
});
