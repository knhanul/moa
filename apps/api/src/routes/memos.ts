import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isValidUuid } from '@nuni-moa/core';
import { makeRequireSession } from '../security/auth.js';
import {
  addOrMoveMemoTag,
  bulkChangeMemoFolders,
  bulkMemoAction,
  createMemo,
  deleteMemoPermanently,
  getSidebarCounts,
  listMemos,
  loadMemoById,
  restoreMemo,
  restoreMemoVersion,
  setMemoFavorite,
  touchMemoViewed,
  trashMemo,
  updateMemo,
} from '../services/memos.js';
import { listMemoVersions, loadMemoVersion } from '../services/memo-versions.js';

const saveMemoSchema = z.object({
  contentHtml: z.string().max(2_000_000).default(''),
  customTitle: z.string().max(200).nullable().optional(),
  tagIds: z.array(z.string().uuid()).max(100).optional(),
  tagPaths: z.array(z.string().min(1).max(520)).max(100).optional(),
  attachmentIds: z.array(z.string().uuid()).max(100).optional(),
  revision: z.number().int().positive().optional(),
  externalAiAllowed: z.boolean().optional(),
  autosave: z.boolean().optional(),
  saveId: z.string().uuid().optional(),
  keepVersion: z.boolean().optional(),
});

const bulkSchema = z.object({
  memoIds: z.array(z.string().uuid()).min(1).max(500),
  action: z.enum([
    'trash',
    'restore',
    'delete',
    'add_tag',
    'remove_tag',
    'move_tag',
    'replace_folder',
    'favorite',
    'unfavorite',
  ]),
  tagId: z.string().uuid().nullable().optional(),
  tagPath: z.string().min(1).max(520).optional(),
  fromTagId: z.string().uuid().optional(),
  includeDescendants: z.boolean().optional(),
});

const bulkFolderChangeSchema = z.object({
  source: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('tag'),
      tagId: z.string().uuid(),
      includeDescendants: z.boolean().default(true),
    }),
    z.object({
      type: z.literal('uncategorized'),
    }),
    z.object({
      type: z.literal('memos'),
      memoIds: z.array(z.string().uuid()).min(1).max(2000),
      fromTagId: z.string().uuid().optional(),
      includeDescendants: z.boolean().default(true),
    }),
  ]),
  target: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('tag'),
      tagId: z.string().uuid(),
    }),
    z.object({
      type: z.literal('path'),
      tagPath: z.string().min(1).max(520),
      registerPreset: z.boolean().default(false),
    }),
    z.object({
      type: z.literal('none'),
    }),
  ]),
  includeTrashed: z.boolean().default(false),
});

function parseIfMatch(header: string | undefined): number | undefined {
  if (!header) return undefined;
  const cleaned = header.replace(/^W\//i, '').replace(/^"+|"+$/g, '').trim();
  const num = Number.parseInt(cleaned, 10);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

export function registerMemoRoutes(app: FastifyInstance, pool: pg.Pool) {
  const requireSession = makeRequireSession(pool);

  app.get('/api/v1/counts', { preHandler: requireSession }, async (req) => {
    return getSidebarCounts(pool, req.auth!.user.id);
  });

  app.get('/api/v1/memos', { preHandler: requireSession }, async (req) => {
    const q = req.query as Record<string, string | string[] | undefined>;
    const str = (k: string) => (typeof q[k] === 'string' ? q[k] : undefined);
    const bool = (k: string) => str(k) === 'true' || str(k) === '1';
    const rawTagIds = q.tagIds ?? q.tagIdList;
    const tagIds = Array.isArray(rawTagIds)
      ? rawTagIds
      : typeof rawTagIds === 'string'
        ? rawTagIds.split(',').filter(Boolean)
        : undefined;

    return listMemos(pool, req.auth!.user.id, {
      scope: (str('scope') as 'all' | 'uncategorized' | 'favorites' | 'recent' | 'trash' | 'tag') ?? 'all',
      tagId: str('tagId'),
      includeDescendants: str('includeDescendants') !== 'false',
      tagIds,
      tagMode: str('tagMode') === 'and' ? 'and' : 'or',
      q: str('q'),
      hasImage: bool('hasImage'),
      hasFile: bool('hasFile'),
      hasLink: bool('hasLink'),
      favorite: bool('favorite'),
      from: str('from'),
      to: str('to'),
      sort: str('sort') as 'updated_desc' | 'updated_asc' | 'created_desc' | 'created_asc' | 'title_asc' | undefined,
      cursor: str('cursor'),
      limit: str('limit') ? Number.parseInt(str('limit')!, 10) : undefined,
    });
  });

  app.get('/api/v1/memos/:id', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) {
      return reply.code(400).send({ error: 'INVALID_ID', message: '유효하지 않은 메모 ID입니다.' });
    }
    const memo = await loadMemoById(pool, req.auth!.user.id, id);
    if (!memo) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '메모를 찾을 수 없습니다.' });
    }
    const skipTouch = (req.query as Record<string, string | undefined>).touch === 'false';
    if (!skipTouch) {
      touchMemoViewed(pool, req.auth!.user.id, id).catch(() => {});
    }
    reply.header('ETag', `"${memo.revision}"`);
    return memo;
  });

  app.post('/api/v1/memos', { preHandler: requireSession }, async (req, reply) => {
    const userId = req.auth!.user.id;
    const idemKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : '';

    if (idemKey) {
      const cached = await pool.query<{ status_code: number; response_body: unknown }>(
        `SELECT status_code, response_body FROM idempotency_keys
          WHERE user_id = $1 AND key = $2 AND method = 'POST' AND path = '/api/v1/memos' AND expires_at > now()`,
        [userId, idemKey],
      );
      if (cached.rows[0]) {
        return reply.code(cached.rows[0].status_code).send(cached.rows[0].response_body);
      }
    }

    const parsed = saveMemoSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? '입력값이 올바르지 않습니다.' });
    }

    const memo = await createMemo(pool, userId, {
      ...parsed.data,
      source: 'web',
    });
    // The person is looking at it, so it belongs in "최근 열람" right away
    await touchMemoViewed(pool, userId, memo.id).catch(() => {});

    if (idemKey) {
      await pool
        .query(
          `INSERT INTO idempotency_keys (user_id, key, method, path, status_code, response_body)
           VALUES ($1, $2, 'POST', '/api/v1/memos', 201, $3::jsonb)
           ON CONFLICT DO NOTHING`,
          [userId, idemKey, JSON.stringify(memo)],
        )
        .catch(() => {});
    }

    reply.header('ETag', `"${memo.revision}"`);
    return reply.code(201).send(memo);
  });

  app.put('/api/v1/memos/:id', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) {
      return reply.code(400).send({ error: 'INVALID_ID', message: '유효하지 않은 메모 ID입니다.' });
    }
    const parsed = saveMemoSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? '입력값이 올바르지 않습니다.' });
    }
    const expectedRevision = parseIfMatch(req.headers['if-match']) ?? parsed.data.revision;

    try {
      const memo = await updateMemo(pool, req.auth!.user.id, id, {
        ...parsed.data,
        expectedRevision,
      });
      reply.header('ETag', `"${memo.revision}"`);
      return memo;
    } catch (err: unknown) {
      const e = err as { statusCode?: number; code?: string; current?: unknown; message?: string };
      if (e.statusCode === 409 && e.code === 'CONFLICT') {
        return reply.code(409).send({
          error: 'CONFLICT',
          message: e.message,
          current: e.current,
        });
      }
      throw err;
    }
  });

  app.get('/api/v1/memos/:id/versions', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    return { items: await listMemoVersions(pool, req.auth!.user.id, id) };
  });

  app.get('/api/v1/memos/:id/versions/:versionId', { preHandler: requireSession }, async (req, reply) => {
    const { id, versionId } = req.params as { id: string; versionId: string };
    if (!isValidUuid(id) || !isValidUuid(versionId)) return reply.code(400).send({ error: 'INVALID_ID' });
    const version = await loadMemoVersion(pool, req.auth!.user.id, id, versionId);
    if (!version) return reply.code(404).send({ error: 'NOT_FOUND', message: '수정 기록을 찾을 수 없습니다.' });
    return version;
  });

  app.post('/api/v1/memos/:id/versions/:versionId/restore', { preHandler: requireSession }, async (req, reply) => {
    const { id, versionId } = req.params as { id: string; versionId: string };
    if (!isValidUuid(id) || !isValidUuid(versionId)) return reply.code(400).send({ error: 'INVALID_ID' });
    try {
      const memo = await restoreMemoVersion(
        pool, req.auth!.user.id, id, versionId, parseIfMatch(req.headers['if-match']),
      );
      if (!memo) return reply.code(404).send({ error: 'NOT_FOUND', message: '수정 기록을 찾을 수 없습니다.' });
      reply.header('ETag', `"${memo.revision}"`);
      return memo;
    } catch (err: unknown) {
      const e = err as { statusCode?: number; code?: string; current?: unknown; message?: string };
      if (e.statusCode === 409 && e.code === 'CONFLICT') {
        return reply.code(409).send({ error: 'CONFLICT', message: e.message, current: e.current });
      }
      throw err;
    }
  });

  app.patch('/api/v1/memos/:id/favorite', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const body = z.object({ isFavorite: z.boolean() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
    const ok = await setMemoFavorite(pool, req.auth!.user.id, id, body.data.isFavorite);
    if (!ok) return reply.code(404).send({ error: 'NOT_FOUND' });
    return { ok: true, isFavorite: body.data.isFavorite };
  });

  app.post('/api/v1/memos/:id/tags', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const body = z
      .object({
        tagId: z.string().uuid(),
        mode: z.enum(['add', 'move']).default('add'),
        fromTagId: z.string().uuid().optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
    const memo = await addOrMoveMemoTag(pool, req.auth!.user.id, id, body.data.tagId, {
      mode: body.data.mode,
      fromTagId: body.data.fromTagId,
    });
    if (!memo) return reply.code(404).send({ error: 'NOT_FOUND' });
    return memo;
  });

  app.delete('/api/v1/memos/:id', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const permanent = (req.query as Record<string, string | undefined>).permanent === 'true';
    const ok = permanent
      ? await deleteMemoPermanently(pool, req.auth!.user.id, id)
      : await trashMemo(pool, req.auth!.user.id, id);
    if (!ok) return reply.code(404).send({ error: 'NOT_FOUND', message: '메모를 찾을 수 없습니다.' });
    return { ok: true, permanent };
  });

  app.post('/api/v1/memos/:id/restore', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const ok = await restoreMemo(pool, req.auth!.user.id, id);
    if (!ok) return reply.code(404).send({ error: 'NOT_FOUND', message: '휴지통에서 메모를 찾을 수 없습니다.' });
    return { ok: true };
  });

  app.post('/api/v1/memos/bulk', { preHandler: requireSession }, async (req, reply) => {
    const parsed = bulkSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '잘못된 일괄 작업 요청입니다.' });
    }
    return bulkMemoAction(pool, req.auth!.user.id, parsed.data);
  });

  app.post('/api/v1/memos/bulk-folder', { preHandler: requireSession }, async (req, reply) => {
    const parsed = bulkFolderChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '폴더 일괄 변경 요청값이 올바르지 않습니다.' });
    }
    return bulkChangeMemoFolders(pool, req.auth!.user.id, parsed.data);
  });
}
