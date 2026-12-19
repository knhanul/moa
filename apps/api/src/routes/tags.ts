import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isValidUuid, MAX_TAG_DEPTH } from '@nuni-moa/core';
import { makeRequireScope, makeRequireSession } from '../security/auth.js';
import { sha256Hex } from '../security/crypto.js';
import {
  cleanupEmptyAutoTags,
  createManualTag,
  deleteTag,
  getTagDeleteImpact,
  listUserTagTree,
  mergeTags,
  registerTagPresets,
  searchUserTags,
  unregisterTagPreset,
  updateTag,
} from '../services/tags.js';

export function registerTagRoutes(app: FastifyInstance, pool: pg.Pool) {
  const requireSession = makeRequireSession(pool);
  const requireTagsRead = makeRequireScope(pool, 'tags:read');

  app.get('/api/v1/tags', { preHandler: requireTagsRead }, async (req) => {
    const includeEmpty = (req.query as Record<string, string | undefined>).includeEmpty === 'true';
    return listUserTagTree(pool, req.auth!.user.id, includeEmpty);
  });

  /**
   * Lightweight, cache-friendly taxonomy endpoint for external bots / LLM classifiers.
   * Requires `tags:read` scope (Bearer token) or an authenticated session.
   */
  app.get('/api/v1/tags/taxonomy', { preHandler: requireTagsRead }, async (req, reply) => {
    const includeEmpty = (req.query as Record<string, string | undefined>).includeEmpty === 'true';
    const { flat: visible } = await listUserTagTree(pool, req.auth!.user.id, includeEmpty);

    const parentIds = new Set<string>();
    for (const t of visible) {
      if (t.parentId) parentIds.add(t.parentId);
    }

    const folders = visible
      .filter((t) => Boolean(t.isRegistered) || t.isManual || t.fullPath.includes('/') || parentIds.has(t.id))
      .map((t) => ({
        path: t.fullPath,
        name: t.name,
        memoCount: t.memoCount ?? 0,
        isFavorite: t.isFavorite,
      }))
      .sort(
        (a, b) =>
          Number(b.isFavorite) - Number(a.isFavorite) ||
          b.memoCount - a.memoCount ||
          a.path.localeCompare(b.path, 'ko'),
      );

    const topics = visible
      .filter((t) => !t.isRegistered && !t.isManual && !t.fullPath.includes('/') && !parentIds.has(t.id))
      .map((t) => ({
        name: t.name,
        memoCount: t.memoCount ?? 0,
      }))
      .sort((a, b) => b.memoCount - a.memoCount || a.name.localeCompare(b.name, 'ko'));

    let updatedAt: string | null = null;
    for (const t of visible) {
      if (!updatedAt || t.updatedAt > updatedAt) updatedAt = t.updatedAt;
    }

    const payload = {
      folders,
      topics,
      rules: {
        maxDepth: MAX_TAG_DEPTH,
        separator: '/',
      },
      updatedAt,
    };

    const etag = `W/"${sha256Hex(JSON.stringify(payload)).slice(0, 24)}"`;
    reply.header('ETag', etag);
    reply.header('Cache-Control', 'private, max-age=60');
    const ifNoneMatch = req.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string' && ifNoneMatch.trim() === etag) {
      return reply.code(304).send();
    }
    return payload;
  });

  app.get('/api/v1/tags/search', { preHandler: requireTagsRead }, async (req) => {
    const q = (req.query as Record<string, string | undefined>).q ?? '';
    const items = await searchUserTags(pool, req.auth!.user.id, q);
    return { items };
  });

  app.post('/api/v1/tags', { preHandler: requireSession }, async (req, reply) => {
    const body = z
      .object({
        name: z.string().min(1).max(520).optional(),
        path: z.string().min(1).max(520).optional(),
        parentId: z.string().uuid().nullable().optional(),
      })
      .safeParse(req.body);
    if (!body.success || (!body.data.name && !body.data.path)) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '폴더 이름을 입력해 주세요.' });
    }
    const tag = await createManualTag(pool, req.auth!.user.id, body.data);
    return reply.code(201).send(tag);
  });

  app.patch('/api/v1/tags/:id', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const body = z
      .object({
        name: z.string().min(1).max(64).optional(),
        parentId: z.string().uuid().nullable().optional(),
        isFavorite: z.boolean().optional(),
        isManual: z.boolean().optional(),
        sortOrder: z.number().int().optional(),
      })
      .safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
    return updateTag(pool, req.auth!.user.id, id, body.data);
  });

  app.post('/api/v1/tags/:id/merge', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const body = z.object({ targetTagId: z.string().uuid() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
    return mergeTags(pool, req.auth!.user.id, id, body.data.targetTagId);
  });

  app.get('/api/v1/tags/:id/impact', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    return getTagDeleteImpact(pool, req.auth!.user.id, id);
  });

  app.delete('/api/v1/tags/:id', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const mode = (req.query as Record<string, string | undefined>).mode === 'reparent' ? 'reparent' : 'cascade';
    return deleteTag(pool, req.auth!.user.id, id, mode);
  });

  app.post('/api/v1/tags/presets', { preHandler: requireSession }, async (req, reply) => {
    const body = z
      .object({
        paths: z.union([
          z.string().min(1).max(50_000),
          z.array(z.string().min(1).max(520)).min(1).max(200),
        ]),
      })
      .safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '등록할 계층형 해시태그를 입력해 주세요.' });
    }
    const res = await registerTagPresets(pool, req.auth!.user.id, body.data.paths);
    return reply.code(201).send(res);
  });

  app.delete('/api/v1/tags/:id/preset', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const cascade = (req.query as Record<string, string | undefined>).cascade !== 'false';
    return unregisterTagPreset(pool, req.auth!.user.id, id, cascade);
  });

  app.post('/api/v1/tags/cleanup', { preHandler: requireSession }, async (req) => {
    const deleted = await cleanupEmptyAutoTags(pool, req.auth!.user.id);
    return { deleted };
  });
}
