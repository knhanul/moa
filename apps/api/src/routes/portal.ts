import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isValidUuid } from '@nuni-moa/core';
import { makeRequireSession } from '../security/auth.js';
import type { PortalPublisher } from '../services/portal.js';

const publishSchema = z.object({
  id: z.string().uuid(),
  revision: z.number().int().positive(),
  title: z.string().trim().min(1).max(150),
  tags: z.array(z.string().min(1).max(520)).max(50).default([]),
  attachmentIds: z.array(z.string().uuid()).max(40).default([]),
  coverId: z.string().uuid().nullable().default(null),
});

export function registerPortalRoutes(app: FastifyInstance, pool: pg.Pool, portal: PortalPublisher) {
  const preHandler = makeRequireSession(pool);
  const notFound = { error: 'NOT_FOUND', message: '전송 기록을 찾을 수 없습니다.' };

  app.get('/api/v1/portal', { preHandler }, async (req) => portal.status(req.auth!.user.id));

  app.put(
    '/api/v1/portal/connection',
    { preHandler, config: { rateLimit: { max: 10, timeWindow: 60_000 } } },
    async (req, reply) => {
      const body = z.object({ key: z.string().trim().regex(/^nuni_portal_[\w-]{20,180}$/) }).safeParse(req.body);
      if (!body.success) {
        return reply.code(400).send({ error: 'PORTAL_KEY', message: '포탈의 관리 > 모아 연결에서 만든 키를 그대로 붙여 넣어 주세요.' });
      }
      return portal.connect(req.auth!.user.id, body.data.key);
    },
  );

  app.delete('/api/v1/portal/connection', { preHandler }, async (req) => {
    await portal.disconnect(req.auth!.user.id);
    return { ok: true };
  });

  app.get('/api/v1/memos/:id/portal', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    return { items: await portal.transfersOf(req.auth!.user.id, id) };
  });

  app.post('/api/v1/memos/:id/portal', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const body = publishSchema.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR', message: '제목은 1자에서 150자까지 적어 주세요.' });
    return reply.code(202).send(await portal.publish(req.auth!.user.id, id, body.data));
  });

  app.get('/api/v1/portal/transfers/:id', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    return (await portal.transfer(req.auth!.user.id, id)) ?? reply.code(404).send(notFound);
  });

  app.post('/api/v1/portal/transfers/:id/resume', { preHandler }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    return reply.code(202).send(await portal.resume(req.auth!.user.id, id));
  });
}
