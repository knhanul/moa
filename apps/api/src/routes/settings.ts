import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isValidUuid, type UserSettingsDTO } from '@nuni-moa/core';
import { makeRequireSession } from '../security/auth.js';
import { generateOpaqueToken, sha256Hex } from '../security/crypto.js';
import { requestOcrJob, type OcrProvider } from '../services/ocr.js';

interface SettingsRow {
  share_mode: 'instant' | 'confirm';
  default_sort: UserSettingsDTO['defaultSort'];
  default_view: UserSettingsDTO['defaultView'];
  ai_enabled: boolean;
  ocr_enabled: boolean;
  external_ai_consent: boolean;
  max_upload_mb: number;
  max_files_per_memo: number;
  expanded_tag_ids: string[];
  ui_prefs: Record<string, unknown>;
  updated_at: Date;
}

function toSettingsDTO(r: SettingsRow): UserSettingsDTO {
  return {
    shareMode: r.share_mode,
    defaultSort: r.default_sort,
    defaultView: r.default_view,
    aiEnabled: r.ai_enabled,
    ocrEnabled: r.ocr_enabled,
    externalAiConsent: r.external_ai_consent,
    maxUploadMb: r.max_upload_mb,
    maxFilesPerMemo: r.max_files_per_memo,
    expandedTagIds: Array.isArray(r.expanded_tag_ids) ? r.expanded_tag_ids : [],
    uiPrefs: r.ui_prefs ?? {},
    updatedAt: r.updated_at.toISOString(),
  };
}

export function registerSettingsRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  ocrProvider: OcrProvider,
) {
  const requireSession = makeRequireSession(pool);

  app.get('/api/v1/settings', { preHandler: requireSession }, async (req) => {
    const userId = req.auth!.user.id;
    let res = await pool.query<SettingsRow>(`SELECT * FROM user_settings WHERE user_id = $1`, [userId]);
    if (!res.rows[0]) {
      res = await pool.query<SettingsRow>(
        `INSERT INTO user_settings (user_id) VALUES ($1) RETURNING *`,
        [userId],
      );
    }
    return toSettingsDTO(res.rows[0]!);
  });

  app.patch('/api/v1/settings', { preHandler: requireSession }, async (req, reply) => {
    const schema = z.object({
      shareMode: z.enum(['instant', 'confirm']).optional(),
      defaultSort: z.enum(['updated_desc', 'updated_asc', 'created_desc', 'created_asc', 'title_asc']).optional(),
      defaultView: z.enum(['list', 'card', 'gallery']).optional(),
      aiEnabled: z.boolean().optional(),
      ocrEnabled: z.boolean().optional(),
      externalAiConsent: z.boolean().optional(),
      maxUploadMb: z.number().int().min(1).max(500).optional(),
      maxFilesPerMemo: z.number().int().min(1).max(100).optional(),
      expandedTagIds: z.array(z.string().uuid()).max(2000).optional(),
      uiPrefs: z.record(z.string(), z.unknown()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });

    const d = parsed.data;
    const userId = req.auth!.user.id;
    await pool.query(`INSERT INTO user_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [userId]);

    const res = await pool.query<SettingsRow>(
      `UPDATE user_settings SET
         share_mode = COALESCE($1, share_mode),
         default_sort = COALESCE($2, default_sort),
         default_view = COALESCE($3, default_view),
         ai_enabled = COALESCE($4, ai_enabled),
         ocr_enabled = COALESCE($5, ocr_enabled),
         external_ai_consent = COALESCE($6, external_ai_consent),
         max_upload_mb = COALESCE($7, max_upload_mb),
         max_files_per_memo = COALESCE($8, max_files_per_memo),
         expanded_tag_ids = COALESCE($9::jsonb, expanded_tag_ids),
         ui_prefs = COALESCE($10::jsonb, ui_prefs),
         updated_at = now()
       WHERE user_id = $11
       RETURNING *`,
      [
        d.shareMode ?? null,
        d.defaultSort ?? null,
        d.defaultView ?? null,
        d.aiEnabled ?? null,
        d.ocrEnabled ?? null,
        d.externalAiConsent ?? null,
        d.maxUploadMb ?? null,
        d.maxFilesPerMemo ?? null,
        d.expandedTagIds ? JSON.stringify(d.expandedTagIds) : null,
        d.uiPrefs ? JSON.stringify(d.uiPrefs) : null,
        userId,
      ],
    );
    return toSettingsDTO(res.rows[0]!);
  });

  // Scoped API tokens (shown only once on creation; stored hashed)
  app.get('/api/v1/tokens', { preHandler: requireSession }, async (req) => {
    const res = await pool.query<{
      id: string;
      name: string;
      token_prefix: string;
      scopes: string[];
      last_used_at: Date | null;
      expires_at: Date | null;
      revoked_at: Date | null;
      created_at: Date;
    }>(
      `SELECT id, name, token_prefix, scopes, last_used_at, expires_at, revoked_at, created_at
         FROM api_tokens WHERE user_id = $1 ORDER BY created_at DESC`,
      [req.auth!.user.id],
    );
    return {
      items: res.rows.map((r) => ({
        id: r.id,
        name: r.name,
        tokenPrefix: r.token_prefix,
        scopes: r.scopes,
        lastUsedAt: r.last_used_at?.toISOString() ?? null,
        expiresAt: r.expires_at?.toISOString() ?? null,
        revokedAt: r.revoked_at?.toISOString() ?? null,
        createdAt: r.created_at.toISOString(),
      })),
    };
  });

  app.post('/api/v1/tokens', { preHandler: requireSession }, async (req, reply) => {
    const body = z
      .object({
        name: z.string().trim().min(1).max(80),
        scopes: z.array(z.enum(['ingest:write', 'tags:read'])).min(1).default(['ingest:write']),
        expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });

    const rawToken = `nmoa_${generateOpaqueToken(30)}`;
    const tokenHash = sha256Hex(rawToken);
    const tokenPrefix = rawToken.slice(0, 12);
    const expiresAt = body.data.expiresInDays
      ? new Date(Date.now() + body.data.expiresInDays * 24 * 60 * 60 * 1000)
      : null;

    const res = await pool.query<{ id: string; created_at: Date }>(
      `INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, scopes, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, created_at`,
      [req.auth!.user.id, body.data.name, tokenHash, tokenPrefix, body.data.scopes, expiresAt],
    );
    const row = res.rows[0]!;
    return reply.code(201).send({
      id: row.id,
      name: body.data.name,
      token: rawToken, // Shown ONCE
      tokenPrefix,
      scopes: body.data.scopes,
      expiresAt: expiresAt?.toISOString() ?? null,
      createdAt: row.created_at.toISOString(),
    });
  });

  app.delete('/api/v1/tokens/:id', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const res = await pool.query(
      `UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [id, req.auth!.user.id],
    );
    if (res.rowCount === 0) return reply.code(404).send({ error: 'NOT_FOUND' });
    return { ok: true };
  });

  // Optional OCR job request (503 when provider is not configured)
  app.post('/api/v1/memos/:id/ocr', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const body = z.object({ attachmentId: z.string().uuid() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
    const job = await requestOcrJob(pool, ocrProvider, req.auth!.user.id, id, body.data.attachmentId);
    return reply.code(202).send(job);
  });
}
