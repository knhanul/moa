import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { config } from '../config.js';
import {
  clearSessionCookie,
  loadSessionAuth,
  makeRequireSession,
  setSessionCookie,
} from '../security/auth.js';
import { generateOpaqueToken, sha256Hex, verifyPassword } from '../security/crypto.js';
import type { AiProvider, OcrProvider } from '../services/ocr.js';

const loginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
});

export function registerAuthRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  ocrProvider: OcrProvider,
  aiProvider: AiProvider,
) {
  const requireSession = makeRequireSession(pool);

  const getCapabilities = () => ({
    ocrAvailable: ocrProvider.isAvailable,
    aiAvailable: aiProvider.isAvailable,
    ocrProvider: ocrProvider.name,
    aiProvider: aiProvider.name,
    storageBackend: config.storageBackend,
    registrationOpen: false,
  });

  app.get('/api/v1/auth/me', async (req) => {
    const auth = await loadSessionAuth(pool, req.cookies[config.sessionCookieName]);
    if (!auth) {
      return { user: null, csrfToken: null, capabilities: getCapabilities() };
    }
    return {
      user: auth.user,
      csrfToken: auth.csrfToken,
      capabilities: getCapabilities(),
    };
  });

  app.post(
    '/api/v1/auth/login',
    {
      config: {
        rateLimit: {
          max: config.loginRateLimitMax,
          timeWindow: config.loginRateLimitWindowMs,
        },
      },
    },
    async (req, reply) => {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '아이디와 비밀번호를 입력해 주세요.' });
      }
      const { username, password } = parsed.data;
      const res = await pool.query<{
        id: string;
        username: string;
        display_name: string | null;
        password_hash: string;
        role: 'user' | 'admin';
        auth_provider: string;
        is_active: boolean;
        created_at: Date;
      }>(
        `SELECT id, username, display_name, password_hash, role, auth_provider, is_active, created_at
           FROM users WHERE username = $1`,
        [username],
      );
      const user = res.rows[0];
      if (!user || !user.is_active) {
        return reply.code(401).send({ error: 'INVALID_CREDENTIALS', message: '아이디 또는 비밀번호가 올바르지 않습니다.' });
      }

      const ok = await verifyPassword(user.password_hash, password);
      if (!ok) {
        return reply.code(401).send({ error: 'INVALID_CREDENTIALS', message: '아이디 또는 비밀번호가 올바르지 않습니다.' });
      }

      const rawToken = generateOpaqueToken(32);
      const tokenHash = sha256Hex(rawToken);
      const csrfToken = generateOpaqueToken(24);
      const expiresAt = new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000);

      await pool.query(
        `INSERT INTO sessions (user_id, token_hash, csrf_token, user_agent, ip_address, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          user.id,
          tokenHash,
          csrfToken,
          typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 300) : null,
          req.ip,
          expiresAt,
        ],
      );

      setSessionCookie(reply, rawToken, expiresAt);
      return {
        user: {
          id: user.id,
          username: user.username,
          displayName: user.display_name,
          role: user.role,
          authProvider: user.auth_provider,
          createdAt: user.created_at.toISOString(),
        },
        csrfToken,
        capabilities: getCapabilities(),
      };
    },
  );

  app.post('/api/v1/auth/logout', { preHandler: requireSession }, async (req, reply) => {
    if (req.auth?.sessionId) {
      await pool.query('DELETE FROM sessions WHERE id = $1', [req.auth.sessionId]);
    }
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.get('/api/v1/auth/sessions', { preHandler: requireSession }, async (req) => {
    const res = await pool.query<{
      id: string;
      user_agent: string | null;
      ip_address: string | null;
      created_at: Date;
      last_seen_at: Date;
      expires_at: Date;
    }>(
      `SELECT id, user_agent, ip_address, created_at, last_seen_at, expires_at
         FROM sessions
        WHERE user_id = $1 AND expires_at > now()
        ORDER BY last_seen_at DESC`,
      [req.auth!.user.id],
    );
    return {
      sessions: res.rows.map((s) => ({
        id: s.id,
        userAgent: s.user_agent,
        ipAddress: s.ip_address,
        isCurrent: s.id === req.auth!.sessionId,
        createdAt: s.created_at.toISOString(),
        lastSeenAt: s.last_seen_at.toISOString(),
        expiresAt: s.expires_at.toISOString(),
      })),
    };
  });
}
