import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { isValidUuid } from '@nuni-moa/core';
import { config } from '../config.js';
import { makeRequireSession } from '../security/auth.js';
import type { StorageProvider } from '../storage/types.js';
import {
  deleteAttachmentPermanently,
  isSafeInlineMime,
  listUserAttachments,
  saveUploadedBuffer,
  type AttachmentRow,
} from '../services/attachments.js';

export function registerAttachmentRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  storage: StorageProvider,
) {
  const requireSession = makeRequireSession(pool);

  app.get('/api/v1/attachments', { preHandler: requireSession }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    return listUserAttachments(pool, req.auth!.user.id, {
      kind: (q.kind as 'all' | 'image' | 'file' | 'orphan') ?? 'all',
      limit: q.limit ? Number.parseInt(q.limit, 10) : undefined,
      offset: q.offset ? Number.parseInt(q.offset, 10) : undefined,
    });
  });

  app.post('/api/v1/attachments', { preHandler: requireSession }, async (req, reply) => {
    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: 'NO_FILE', message: '업로드할 파일을 선택해 주세요.' });
    }
    const settingsRes = await pool.query<{ max_upload_mb: number }>(
      `SELECT max_upload_mb FROM user_settings WHERE user_id = $1`,
      [req.auth!.user.id],
    );
    const maxMb = settingsRes.rows[0]?.max_upload_mb ?? config.maxUploadMb;
    const buffer = await file.toBuffer();

    const dto = await saveUploadedBuffer(pool, storage, req.auth!.user.id, {
      buffer,
      originalFilename: file.filename,
      declaredMime: file.mimetype,
      maxBytes: maxMb * 1024 * 1024,
    });
    return reply.code(201).send(dto);
  });

  app.get('/api/v1/attachments/:id/content', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });

    const res = await pool.query<AttachmentRow>(
      `SELECT * FROM attachments WHERE id = $1 AND user_id = $2 AND status = 'ready'`,
      [id, req.auth!.user.id],
    );
    const row = res.rows[0];
    if (!row) {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '파일을 찾을 수 없습니다.' });
    }

    const forceDownload = (req.query as Record<string, string | undefined>).download === 'true';
    const inline = !forceDownload && isSafeInlineMime(row.mime_type);
    const encodedName = encodeURIComponent(row.original_filename);

    reply.header('Content-Type', row.mime_type);
    reply.header('Content-Length', String(row.size_bytes));
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, max-age=3600');
    reply.header(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodedName}`,
    );

    const stream = await storage.getStream(row.storage_key);
    return reply.send(stream);
  });

  app.delete('/api/v1/attachments/:id', { preHandler: requireSession }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isValidUuid(id)) return reply.code(400).send({ error: 'INVALID_ID' });
    const ok = await deleteAttachmentPermanently(pool, storage, req.auth!.user.id, id);
    if (!ok) return reply.code(404).send({ error: 'NOT_FOUND', message: '파일을 찾을 수 없습니다.' });
    return { ok: true };
  });
}
