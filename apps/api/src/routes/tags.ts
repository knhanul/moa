import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isValidUuid } from '@nuni-moa/core';
import { makeRequireSession } from '../security/auth.js';
import {
  cleanupEmptyAutoTags,
  createManualTag,
  deleteTag,
  getTagDeleteImpact,
  listUserTagTree,
  mergeTags,
  searchUserTags,
  updateTag,
} from '../services/tags.js';

export function registerTagRoutes(app: FastifyInstance, pool: pg.Pool) {
  const requireSession = makeRequireSession(pool);

  app.get('/api/v1/tags', { preHandler: requireSession }, async (req) => {
    const includeEmpty = (req.query as Record<string, string | undefined>).includeEmpty === 'true';
    return listUserTagTree(pool, req.auth!.user.id, includeEmpty);
  });

  app.get('/api/v1/tags/search', { preHandler: requireSession }, async (req) => {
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

  app.post('/api/v1/tags/cleanup', { preHandler: requireSession }, async (req) => {
    const deleted = await cleanupEmptyAutoTags(pool, req.auth!.user.id);
    return { deleted };
  });
}
