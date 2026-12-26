import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isValidUuid } from '@nuni-moa/core';
import { makeRequireSession } from '../security/auth.js';
import {
  AI_ORGANIZE_BATCH,
  AiError,
  requireAiConsent,
  suggestOrganization,
  summarizeMemo,
  type AiProvider,
} from '../services/ai.js';

/** AI는 제안만 만든다. 메모를 바꾸는 일은 사용자가 확인한 뒤 일반 저장 API로 한다. */
export function registerAiRoutes(app: FastifyInstance, pool: pg.Pool, provider: AiProvider) {
  const requireSession = makeRequireSession(pool);

  const run = async (reply: FastifyReply, userId: string, action: () => Promise<unknown>) => {
    try {
      await requireAiConsent(pool, provider, userId);
      return await action();
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
      if (err.detail) app.log.warn({ code: err.code, detail: err.detail }, 'AI request failed');
      return reply.code(err.statusCode).send({ error: err.code, message: err.message });
    }
  };

  app.post('/api/v1/ai/organize', { preHandler: requireSession }, async (req, reply) => {
    const body = z.object({ memoIds: z.array(z.string().uuid()).min(1).max(AI_ORGANIZE_BATCH) }).safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'VALIDATION_ERROR', message: `메모는 한 번에 ${AI_ORGANIZE_BATCH}개까지 정리할 수 있습니다.` });
    }
    const userId = req.auth!.user.id;
    return run(reply, userId, () => suggestOrganization(pool, provider, userId, body.data.memoIds));
  });

  app.post('/api/v1/memos/:id/ai/summary', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const userId = req.auth!.user.id;
    return run(reply, userId, () => summarizeMemo(pool, provider, userId, id));
  });

  // 메모별 AI 전송 허용. 내용이 바뀌는 것이 아니므로 버전을 올리지 않는다.
  app.patch('/api/v1/memos/:id/ai-access', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const body = z.object({ allowed: z.boolean() }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
    const res = await pool.query(`UPDATE memos SET external_ai_allowed = $1 WHERE id = $2 AND user_id = $3`, [
      body.data.allowed,
      id,
      req.auth!.user.id,
    ]);
    if (res.rowCount === 0) return reply.code(404).send({ error: 'NOT_FOUND', message: '메모를 찾을 수 없습니다.' });
    return { ok: true, allowed: body.data.allowed };
  });
}
