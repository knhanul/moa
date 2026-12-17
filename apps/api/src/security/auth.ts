import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { UserDTO } from '@nuni-moa/core';
import { config } from '../config.js';
import { generateOpaqueToken, sha256Hex, timingSafeEqualStr } from './crypto.js';

export interface AuthContext {
  user: UserDTO;
  sessionId: string | null;
  csrfToken: string | null;
  authMethod: 'session' | 'token';
  scopes: string[];
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

export async function loadSessionAuth(
  pool: pg.Pool,
  rawCookie: string | undefined,
): Promise<AuthContext | null> {
  if (!rawCookie) return null;
  const tokenHash = sha256Hex(rawCookie);
  const res = await pool.query<{
    session_id: string;
    csrf_token: string;
    user_id: string;
    username: string;
    display_name: string | null;
    role: 'user' | 'admin';
    auth_provider: string;
    is_active: boolean;
    created_at: Date;
  }>(
    `SELECT s.id AS session_id, s.csrf_token, u.id AS user_id, u.username, u.display_name,
            u.role, u.auth_provider, u.is_active, u.created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash],
  );
  const row = res.rows[0];
  if (!row || !row.is_active) return null;

  // Touch last_seen_at asynchronously (non-blocking)
  pool
    .query('UPDATE sessions SET last_seen_at = now() WHERE id = $1 AND last_seen_at < now() - interval \'5 minutes\'', [
      row.session_id,
    ])
    .catch(() => {});

  return {
    user: {
      id: row.user_id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
      authProvider: row.auth_provider,
      createdAt: row.created_at.toISOString(),
    },
    sessionId: row.session_id,
    csrfToken: row.csrf_token,
    authMethod: 'session',
    scopes: ['*'],
  };
}

export async function loadApiTokenAuth(
  pool: pg.Pool,
  authHeader: string | undefined,
): Promise<AuthContext | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const rawToken = authHeader.slice(7).trim();
  if (!rawToken) return null;
  const tokenHash = sha256Hex(rawToken);
  const res = await pool.query<{
    token_id: string;
    scopes: string[];
    user_id: string;
    username: string;
    display_name: string | null;
    role: 'user' | 'admin';
    auth_provider: string;
    is_active: boolean;
    created_at: Date;
  }>(
    `SELECT t.id AS token_id, t.scopes, u.id AS user_id, u.username, u.display_name,
            u.role, u.auth_provider, u.is_active, u.created_at
       FROM api_tokens t
       JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1
        AND t.revoked_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at > now())`,
    [tokenHash],
  );
  const row = res.rows[0];
  if (!row || !row.is_active) return null;

  pool
    .query('UPDATE api_tokens SET last_used_at = now() WHERE id = $1', [row.token_id])
    .catch(() => {});

  return {
    user: {
      id: row.user_id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
      authProvider: row.auth_provider,
      createdAt: row.created_at.toISOString(),
    },
    sessionId: null,
    csrfToken: null,
    authMethod: 'token',
    scopes: row.scopes,
  };
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function makeRequireSession(pool: pg.Pool, opts?: { skipCsrf?: boolean }) {
  return async function requireSession(req: FastifyRequest, reply: FastifyReply) {
    const rawCookie = req.cookies[config.sessionCookieName];
    const auth = await loadSessionAuth(pool, rawCookie);
    if (!auth) {
      return reply.code(401).send({ error: 'UNAUTHORIZED', message: '로그인이 필요합니다.' });
    }
    if (!opts?.skipCsrf && MUTATING_METHODS.has(req.method)) {
      const headerToken = req.headers['x-csrf-token'];
      const supplied = typeof headerToken === 'string' ? headerToken : '';
      if (!auth.csrfToken || !supplied || !timingSafeEqualStr(auth.csrfToken, supplied)) {
        return reply.code(403).send({ error: 'CSRF_INVALID', message: 'CSRF 토큰이 유효하지 않습니다.' });
      }
    }
    req.auth = auth;
  };
}

export function makeRequireScope(pool: pg.Pool, requiredScope: string) {
  return async function requireScope(req: FastifyRequest, reply: FastifyReply) {
    const tokenAuth = await loadApiTokenAuth(pool, req.headers.authorization);
    if (tokenAuth) {
      if (!tokenAuth.scopes.includes('*') && !tokenAuth.scopes.includes(requiredScope)) {
        return reply.code(403).send({ error: 'FORBIDDEN', message: '필요한 토큰 권한이 없습니다.' });
      }
      req.auth = tokenAuth;
      return;
    }

    // Also allow authenticated session with CSRF
    const rawCookie = req.cookies[config.sessionCookieName];
    const sessionAuth = await loadSessionAuth(pool, rawCookie);
    if (!sessionAuth) {
      return reply.code(401).send({ error: 'UNAUTHORIZED', message: '인증이 필요합니다.' });
    }
    if (MUTATING_METHODS.has(req.method)) {
      const headerToken = req.headers['x-csrf-token'];
      const supplied = typeof headerToken === 'string' ? headerToken : '';
      if (!sessionAuth.csrfToken || !supplied || !timingSafeEqualStr(sessionAuth.csrfToken, supplied)) {
        return reply.code(403).send({ error: 'CSRF_INVALID', message: 'CSRF 토큰이 유효하지 않습니다.' });
      }
    }
    req.auth = sessionAuth;
  };
}

export function setSessionCookie(reply: FastifyReply, rawToken: string, expiresAt: Date) {
  reply.setCookie(config.sessionCookieName, rawToken, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    expires: expiresAt,
  });
}

export function clearSessionCookie(reply: FastifyReply) {
  reply.clearCookie(config.sessionCookieName, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
  });
}

/** 서버 세션을 만들고 쿠키를 심는다 (비밀번호 로그인·누니 ID 로그인 공통). */
export async function createSession(
  pool: pg.Pool,
  req: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  opts?: { nuniIdToken?: string | null },
): Promise<{ csrfToken: string }> {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const csrfToken = generateOpaqueToken(24);
  const expiresAt = new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000);
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, csrf_token, user_agent, ip_address, expires_at, nuni_id_token)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      userId,
      tokenHash,
      csrfToken,
      typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 300) : null,
      req.ip,
      expiresAt,
      opts?.nuniIdToken ?? null,
    ],
  );
  setSessionCookie(reply, rawToken, expiresAt);
  return { csrfToken };
}
