/**
 * 누니 ID(카카오) 로그인·계정 연결.
 *  GET  /auth/nuni/login              → 누니 ID 로 보냄 (PKCE·state·nonce 는 서명된 흐름 쿠키에)
 *  POST /api/v1/auth/nuni/link        → (로그인 상태 + CSRF) 지금 계정에 카카오 연결 시작, { url } 반환
 *  GET  /auth/nuni/callback           → state 확인 → 토큰 교환·id_token 검증 → 세션 → '/' 로 303 (URL 에 토큰 없음)
 *  GET  /api/v1/auth/nuni             → 연결 상태
 *  POST /api/v1/auth/nuni/unlink      → 연결 해제 (비밀번호가 있는 계정만)
 * 연결은 누니 회원 ID(sub) 로만 한다. 이메일·이름으로는 연결하지 않는다.
 */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { config } from '../config.js';
import { createSession, loadSessionAuth, makeRequireSession } from '../security/auth.js';
import { generateOpaqueToken, sha256Hex, timingSafeEqualStr } from '../security/crypto.js';
import { NO_PASSWORD, NuniError, readFlow, signFlow, type NuniIdClient } from '../security/nuni-id.js';

export const FLOW_COOKIE = 'nuni_moa_oidc';
const FLOW_PATH = '/auth/nuni';
const FLOW_TTL_SEC = 600;
const PROVIDER = 'nuni-id';

function setFlowCookie(reply: FastifyReply, value: string, maxAge: number) {
  reply.setCookie(FLOW_COOKIE, value, {
    path: FLOW_PATH,
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge,
  });
}

function home(reply: FastifyReply, params: Record<string, string>) {
  const q = new URLSearchParams(params).toString();
  setFlowCookie(reply, '', 0);
  return reply.header('cache-control', 'no-store').redirect('/' + (q ? '?' + q : ''), 303);
}

const hasPasswordSql = `(u.password_hash LIKE '$argon2%')`;

export function registerNuniAuthRoutes(app: FastifyInstance, pool: pg.Pool, client: NuniIdClient) {
  const requireSession = makeRequireSession(pool);
  const rl = { rateLimit: { max: config.loginRateLimitMax * 3, timeWindow: config.loginRateLimitWindowMs } };

  async function startFlow(mode: 'login' | 'link', uid?: string) {
    const state = generateOpaqueToken(24);
    const nonce = generateOpaqueToken(24);
    const verifier = generateOpaqueToken(48);
    const url = await client.authorizeUrl(state, nonce, verifier);
    const cookie = signFlow({ state, nonce, verifier, mode, uid, exp: Math.floor(Date.now() / 1000) + FLOW_TTL_SEC }, client.cfg);
    return { url, cookie };
  }

  app.get('/auth/nuni/login', { config: rl }, async (_req, reply) => {
    if (!client.configured) return home(reply, { nuni_error: 'not_configured' });
    try {
      const { url, cookie } = await startFlow('login');
      setFlowCookie(reply, cookie, FLOW_TTL_SEC);
      return reply.header('cache-control', 'no-store').redirect(url, 303);
    } catch {
      return home(reply, { nuni_error: 'nuni_unavailable' });
    }
  });

  app.post('/api/v1/auth/nuni/link', { preHandler: requireSession, config: rl }, async (req, reply) => {
    if (!client.configured) {
      return reply.code(503).send({ error: 'NUNI_NOT_CONFIGURED', message: '카카오 로그인이 아직 설정되지 않았습니다.' });
    }
    const existing = await pool.query('SELECT 1 FROM user_identities WHERE user_id = $1 AND provider = $2', [
      req.auth!.user.id,
      PROVIDER,
    ]);
    if (existing.rowCount) {
      return reply.code(409).send({ error: 'ALREADY_LINKED', message: '이미 카카오 계정이 연결되어 있습니다.' });
    }
    try {
      const { url, cookie } = await startFlow('link', req.auth!.user.id);
      setFlowCookie(reply, cookie, FLOW_TTL_SEC);
      reply.header('cache-control', 'no-store');
      return { url };
    } catch {
      return reply.code(502).send({ error: 'NUNI_UNAVAILABLE', message: '누니 ID 에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.' });
    }
  });

  app.get('/auth/nuni/callback', { config: rl }, async (req, reply) => {
    if (!client.configured) return home(reply, { nuni_error: 'not_configured' });
    const q = req.query as Record<string, string | undefined>;
    const flow = readFlow(req.cookies[FLOW_COOKIE], client.cfg);
    if (q.error) return home(reply, { nuni_error: q.error === 'access_denied' ? 'access_denied' : 'nuni_error' });
    const code = typeof q.code === 'string' ? q.code : '';
    const state = typeof q.state === 'string' ? q.state : '';
    if (!flow || !code || !state || !timingSafeEqualStr(state, flow.state)) return home(reply, { nuni_error: 'state' });
    if (q.iss !== undefined && q.iss !== client.cfg.issuer) return home(reply, { nuni_error: 'state' });

    let claims;
    try {
      claims = await client.exchange(code, flow.verifier, flow.nonce);
    } catch (err) {
      const e = err instanceof NuniError ? err : new NuniError('nuni_unavailable');
      req.log.warn({ code: e.code, detail: e.detail }, 'nuni-id login failed');
      return home(reply, { nuni_error: e.code === 'brand' ? 'brand' : e.code === 'nuni_unavailable' ? 'nuni_unavailable' : 'token' });
    }

    if (flow.mode === 'link') {
      const current = await loadSessionAuth(pool, req.cookies[config.sessionCookieName]);
      if (!current || !flow.uid || current.user.id !== flow.uid) return home(reply, { nuni_error: 'link_session' });
      const other = await pool.query<{ user_id: string }>(
        'SELECT user_id FROM user_identities WHERE provider = $1 AND subject = $2',
        [PROVIDER, claims.sub],
      );
      if (other.rows[0]) {
        return home(reply, { nuni_error: other.rows[0].user_id === current.user.id ? 'already_linked' : 'linked_elsewhere' });
      }
      try {
        await pool.query(
          `INSERT INTO user_identities (user_id, provider, subject, nickname, last_login_at) VALUES ($1, $2, $3, $4, now())`,
          [current.user.id, PROVIDER, claims.sub, claims.nickname],
        );
      } catch (err) {
        if ((err as { code?: string }).code === '23505') return home(reply, { nuni_error: 'linked_elsewhere' });
        throw err;
      }
      // 이 세션에도 id_token 을 기억해 두어 로그아웃 때 누니 ID 세션도 끝낸다
      if (current.sessionId) {
        await pool.query('UPDATE sessions SET nuni_id_token = $2 WHERE id = $1', [current.sessionId, claims.idToken]);
      }
      return home(reply, { nuni: 'linked' });
    }

    // 로그인: 누니 회원 ID 로 찾고, 없으면 일반 계정을 새로 만든다
    let userId: string | null = null;
    const found = await pool.query<{ user_id: string; is_active: boolean }>(
      `SELECT i.user_id, u.is_active FROM user_identities i JOIN users u ON u.id = i.user_id
        WHERE i.provider = $1 AND i.subject = $2`,
      [PROVIDER, claims.sub],
    );
    if (found.rows[0]) {
      if (!found.rows[0].is_active) return home(reply, { nuni_error: 'inactive' });
      userId = found.rows[0].user_id;
      await pool.query(
        'UPDATE user_identities SET last_login_at = now(), nickname = COALESCE($3, nickname) WHERE provider = $1 AND subject = $2',
        [PROVIDER, claims.sub, claims.nickname],
      );
    } else {
      userId = await createNuniUser(pool, claims.sub, claims.nickname);
    }

    // 이미 이 브라우저에 다른 세션이 있으면 지운다
    const old = req.cookies[config.sessionCookieName];
    if (old) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [sha256Hex(old)]);
    await createSession(pool, req, reply, userId, { nuniIdToken: claims.idToken });
    return home(reply, {});
  });

  app.get('/api/v1/auth/nuni', { preHandler: requireSession }, async (req) => {
    const r = await pool.query<{ has_password: boolean; nickname: string | null; created_at: Date | null; last_login_at: Date | null }>(
      `SELECT ${hasPasswordSql} AS has_password, i.nickname, i.created_at, i.last_login_at
         FROM users u LEFT JOIN user_identities i ON i.user_id = u.id AND i.provider = $2
        WHERE u.id = $1`,
      [req.auth!.user.id, PROVIDER],
    );
    const row = r.rows[0];
    return {
      available: client.configured,
      linked: Boolean(row?.created_at),
      nickname: row?.nickname ?? null,
      linkedAt: row?.created_at ? row.created_at.toISOString() : null,
      lastLoginAt: row?.last_login_at ? row.last_login_at.toISOString() : null,
      hasPassword: Boolean(row?.has_password),
    };
  });

  app.post('/api/v1/auth/nuni/unlink', { preHandler: requireSession }, async (req, reply) => {
    const r = await pool.query<{ has_password: boolean }>(`SELECT ${hasPasswordSql} AS has_password FROM users u WHERE u.id = $1`, [
      req.auth!.user.id,
    ]);
    if (!r.rows[0]?.has_password) {
      return reply
        .code(409)
        .send({ error: 'NO_PASSWORD', message: '비밀번호가 없는 계정은 카카오 연결을 해제할 수 없습니다. 해제하면 로그인할 방법이 없어집니다.' });
    }
    const del = await pool.query('DELETE FROM user_identities WHERE user_id = $1 AND provider = $2', [req.auth!.user.id, PROVIDER]);
    return { ok: true, unlinked: (del.rowCount ?? 0) > 0 };
  });
}

/** 처음 온 누니 회원 → 일반(user) 계정 자동 생성. 비밀번호 없음(누니 ID 전용). */
export async function createNuniUser(pool: pg.Pool, sub: string, nickname: string | null): Promise<string> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const existing = await c.query<{ user_id: string }>(
      'SELECT user_id FROM user_identities WHERE provider = $1 AND subject = $2 FOR UPDATE',
      [PROVIDER, sub],
    );
    if (existing.rows[0]) {
      await c.query('COMMIT');
      return existing.rows[0].user_id;
    }
    const hex = sub.replace(/-/g, '');
    let username = 'nuni_' + hex.slice(0, 12);
    const taken = await c.query('SELECT 1 FROM users WHERE username = $1', [username]);
    if (taken.rowCount) username = 'nuni_' + hex;
    if ((await c.query('SELECT 1 FROM users WHERE username = $1', [username])).rowCount) {
      username = 'nuni_' + hex.slice(0, 12) + '_' + crypto.randomBytes(3).toString('hex');
    }
    const u = await c.query<{ id: string }>(
      `INSERT INTO users (username, display_name, password_hash, role, auth_provider, auth_subject)
       VALUES ($1, $2, $3, 'user', $4, $5) RETURNING id`,
      [username, nickname || '누니 회원', NO_PASSWORD, PROVIDER, sub],
    );
    const userId = u.rows[0]!.id;
    await c.query('INSERT INTO user_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
    await c.query(
      'INSERT INTO user_identities (user_id, provider, subject, nickname, last_login_at) VALUES ($1, $2, $3, $4, now())',
      [userId, PROVIDER, sub, nickname],
    );
    await c.query('COMMIT');
    return userId;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    if ((err as { code?: string }).code === '23505') {
      const again = await pool.query<{ user_id: string }>('SELECT user_id FROM user_identities WHERE provider = $1 AND subject = $2', [
        PROVIDER,
        sub,
      ]);
      if (again.rows[0]) return again.rows[0].user_id;
    }
    throw err;
  } finally {
    c.release();
  }
}
