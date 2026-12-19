import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { parseTagPath } from '@nuni-moa/core';
import { config } from '../config.js';
import { loadSessionAuth, makeRequireScope, makeRequireSession } from '../security/auth.js';
import { generateOpaqueToken, sha256Hex } from '../security/crypto.js';
import { saveUploadedBuffer } from '../services/attachments.js';
import { createMemo, loadMemoById } from '../services/memos.js';
import { listUserTagTree } from '../services/tags.js';
import type { StorageProvider } from '../storage/types.js';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildHtmlFromIngest(input: { text?: string; url?: string; inlineImageIds?: string[] }): string {
  const parts: string[] = [];
  if (input.text && input.text.trim()) {
    for (const line of input.text.replace(/\r\n?/g, '\n').split('\n')) {
      parts.push(line.trim() ? `<p>${escapeHtml(line)}</p>` : '<p></p>');
    }
  }
  if (input.url && input.url.trim()) {
    const u = input.url.trim();
    if (/^https?:\/\//i.test(u)) {
      parts.push(`<p><a href="${escapeHtml(u)}">${escapeHtml(u)}</a></p>`);
    }
  }
  for (const imgId of input.inlineImageIds ?? []) {
    parts.push(`<p><img data-attachment-id="${escapeHtml(imgId)}" /></p>`);
  }
  return parts.join('');
}

const tagPolicyEnum = z.enum(['create', 'existing_or_inbox', 'existing_only']);
type TagPolicy = z.infer<typeof tagPolicyEnum>;

const ingestJsonSchema = z.object({
  text: z.string().max(200_000).optional(),
  url: z.string().max(4000).optional(),
  title: z.string().max(200).optional(),
  tags: z.array(z.string().min(1).max(520)).max(50).optional(),
  tag_policy: tagPolicyEnum.default('create'),
  allow_new_topics: z.boolean().default(false),
  fallback_tag: z.string().trim().min(1).max(520).optional(),
  source: z.string().trim().min(1).max(64).default('external'),
  external_event_id: z.string().trim().min(1).max(200).optional(),
});

export function registerIngestRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  storage: StorageProvider,
) {
  const requireIngest = makeRequireScope(pool, 'ingest:write');
  const requireSession = makeRequireSession(pool);

  /**
   * External ingest API (Telegram, OpenClaw, scripts)
   * Supports JSON or multipart/form-data (with files[]).
   */
  app.post('/api/v1/ingest', { preHandler: requireIngest }, async (req, reply) => {
    const userId = req.auth!.user.id;
    let text: string | undefined;
    let url: string | undefined;
    let title: string | undefined;
    let tags: string[] = [];
    let tagPolicy: TagPolicy = 'create';
    let allowNewTopics = false;
    let fallbackTag: string | undefined;
    let source = 'external';
    let externalEventId: string | undefined;
    const uploadedIds: string[] = [];
    const inlineImageIds: string[] = [];

    if (req.isMultipart()) {
      const parts = req.parts();
      for await (const part of parts) {
        if (part.type === 'file') {
          const buf = await part.toBuffer();
          if (buf.length > 0) {
            const att = await saveUploadedBuffer(pool, storage, userId, {
              buffer: buf,
              originalFilename: part.filename,
              declaredMime: part.mimetype,
            });
            uploadedIds.push(att.id);
            if (att.mimeType.startsWith('image/')) inlineImageIds.push(att.id);
          }
        } else {
          const val = typeof part.value === 'string' ? part.value : '';
          if (part.fieldname === 'text') text = val;
          else if (part.fieldname === 'url') url = val;
          else if (part.fieldname === 'title') title = val;
          else if (part.fieldname === 'source' && val.trim()) source = val.trim().slice(0, 64);
          else if (part.fieldname === 'external_event_id' && val.trim()) externalEventId = val.trim().slice(0, 200);
          else if (part.fieldname === 'tag_policy') {
            const parsedPolicy = tagPolicyEnum.safeParse(val.trim());
            if (parsedPolicy.success) tagPolicy = parsedPolicy.data;
          } else if (part.fieldname === 'allow_new_topics') {
            allowNewTopics = val.trim() === 'true' || val.trim() === '1';
          } else if (part.fieldname === 'fallback_tag' && val.trim()) {
            fallbackTag = val.trim().slice(0, 520);
          } else if (part.fieldname === 'tags') {
            try {
              const arr = JSON.parse(val);
              if (Array.isArray(arr)) tags.push(...arr.map(String));
              else tags.push(val);
            } catch {
              tags.push(...val.split(',').map((s) => s.trim()).filter(Boolean));
            }
          }
        }
      }
    } else {
      const parsed = ingestJsonSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', message: parsed.error.issues[0]?.message ?? '잘못된 요청입니다.' });
      }
      text = parsed.data.text;
      url = parsed.data.url;
      title = parsed.data.title;
      tags = parsed.data.tags ?? [];
      tagPolicy = parsed.data.tag_policy;
      allowNewTopics = parsed.data.allow_new_topics;
      fallbackTag = parsed.data.fallback_tag;
      source = parsed.data.source;
      externalEventId = parsed.data.external_event_id;
    }

    // Deduplicate by (user_id, source, external_event_id)
    if (externalEventId) {
      const dup = await pool.query<{ memo_id: string | null }>(
        `SELECT memo_id FROM external_ingest_events
          WHERE user_id = $1 AND source = $2 AND external_event_id = $3`,
        [userId, source, externalEventId],
      );
      if (dup.rows[0]) {
        const existingMemo = dup.rows[0].memo_id
          ? await loadMemoById(pool, userId, dup.rows[0].memo_id)
          : null;
        return reply.code(200).send({
          deduplicated: true,
          memo: existingMemo,
        });
      }
    }

    const contentHtml = buildHtmlFromIngest({ text, url, inlineImageIds });
    const cleanTitle = title?.trim() || null;
    if (!cleanTitle && !contentHtml.trim() && uploadedIds.length === 0) {
      return reply.code(400).send({ error: 'EMPTY_INGEST', message: '수집할 내용이나 파일이 없습니다.' });
    }

    // Apply tag_policy guardrail against arbitrary folder creation
    let resolvedTagPaths = tags;
    const matchedTags: string[] = [];
    const unmatchedTags: string[] = [];
    let fallbackApplied = false;

    if (tagPolicy !== 'create') {
      const { flat } = await listUserTagTree(pool, userId, false);
      const existingByNorm = new Map<string, string>();
      const parentIds = new Set<string>();
      const folderNorms = new Set<string>();
      for (const t of flat) {
        if (t.parentId) parentIds.add(t.parentId);
      }
      for (const t of flat) {
        const p = parseTagPath(t.fullPath);
        if (p.valid) {
          existingByNorm.set(p.normalizedPath, t.fullPath);
          if (Boolean(t.isRegistered) || t.isManual || t.fullPath.includes('/') || parentIds.has(t.id)) {
            folderNorms.add(p.normalizedPath);
          }
        }
      }

      resolvedTagPaths = [];
      let matchedFolderCount = 0;
      const seenResolved = new Set<string>();

      for (const raw of tags) {
        const cleaned = raw.trim().replace(/^#+/, '');
        if (!cleaned) continue;
        const parsedPath = parseTagPath(cleaned);
        if (!parsedPath.valid) {
          unmatchedTags.push(cleaned);
          continue;
        }
        const existing = existingByNorm.get(parsedPath.normalizedPath);
        if (existing) {
          if (!seenResolved.has(parsedPath.normalizedPath)) {
            seenResolved.add(parsedPath.normalizedPath);
            resolvedTagPaths.push(existing);
            matchedTags.push(existing);
            if (folderNorms.has(parsedPath.normalizedPath)) matchedFolderCount += 1;
          }
        } else if (allowNewTopics && !parsedPath.displayPath.includes('/')) {
          if (!seenResolved.has(parsedPath.normalizedPath)) {
            seenResolved.add(parsedPath.normalizedPath);
            resolvedTagPaths.push(parsedPath.displayPath);
            matchedTags.push(parsedPath.displayPath);
          }
        } else {
          unmatchedTags.push(parsedPath.displayPath);
        }
      }

      if (tagPolicy === 'existing_or_inbox' && matchedFolderCount === 0 && fallbackTag) {
        const parsedFb = parseTagPath(fallbackTag);
        if (parsedFb.valid && !seenResolved.has(parsedFb.normalizedPath)) {
          const canonicalFb = existingByNorm.get(parsedFb.normalizedPath) ?? parsedFb.displayPath;
          resolvedTagPaths.push(canonicalFb);
          fallbackApplied = true;
        }
      }
    }

    const memo = await createMemo(pool, userId, {
      contentHtml,
      customTitle: cleanTitle,
      tagPaths: resolvedTagPaths,
      attachmentIds: uploadedIds,
      source: 'ingest',
    });

    if (externalEventId) {
      await pool
        .query(
          `INSERT INTO external_ingest_events (user_id, source, external_event_id, memo_id)
           VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
          [userId, source, externalEventId, memo.id],
        )
        .catch(() => {});
    }

    return reply.code(201).send({
      deduplicated: false,
      memo,
      matched_tags: tagPolicy === 'create' ? memo.tags.map((t) => t.fullPath) : matchedTags,
      unmatched_tags: unmatchedTags,
      fallback_applied: fallbackApplied,
    });
  });

  /**
   * PWA Web Share Target endpoint (POST multipart/form-data from Android/browser share sheet).
   * If authenticated: saves immediately (or redirects to confirm view if share_mode === 'confirm').
   * If session expired: stores payload temporarily and redirects to /?pendingShare=<token>.
   */
  app.post('/share-target', async (req, reply) => {
    const auth = await loadSessionAuth(pool, req.cookies[config.sessionCookieName]);
    let title = '';
    let text = '';
    let url = '';
    const files: Array<{ buffer: Buffer; filename: string; mimetype: string }> = [];

    if (req.isMultipart()) {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          const buf = await part.toBuffer();
          if (buf.length > 0 && files.length < 10) {
            files.push({ buffer: buf, filename: part.filename, mimetype: part.mimetype });
          }
        } else {
          const val = typeof part.value === 'string' ? part.value : '';
          if (part.fieldname === 'title') title = val;
          else if (part.fieldname === 'text') text = val;
          else if (part.fieldname === 'url') url = val;
        }
      }
    } else if (req.body && typeof req.body === 'object') {
      const b = req.body as Record<string, unknown>;
      title = typeof b.title === 'string' ? b.title : '';
      text = typeof b.text === 'string' ? b.text : '';
      url = typeof b.url === 'string' ? b.url : '';
    }

    if (!title.trim() && !text.trim() && !url.trim() && files.length === 0) {
      return reply.redirect('/?shareError=empty', 303);
    }

    if (!auth) {
      // Save text/url (and small inline metadata) temporarily until user logs in
      const rawToken = generateOpaqueToken(24);
      const tokenHash = sha256Hex(rawToken);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
      await pool.query(
        `INSERT INTO pending_shares (user_id, share_token_hash, payload, expires_at)
         VALUES (NULL, $1, $2::jsonb, $3)`,
        [
          tokenHash,
          JSON.stringify({
            title,
            text,
            url,
            files: files.slice(0, 3).map((f) => ({
              filename: f.filename,
              mimetype: f.mimetype,
              base64: f.buffer.length <= 5 * 1024 * 1024 ? f.buffer.toString('base64') : null,
            })),
          }),
          expiresAt,
        ],
      );
      return reply.redirect(`/?pendingShare=${encodeURIComponent(rawToken)}`, 303);
    }

    const settingsRes = await pool.query<{ share_mode: 'instant' | 'confirm' }>(
      `SELECT share_mode FROM user_settings WHERE user_id = $1`,
      [auth.user.id],
    );
    const shareMode = settingsRes.rows[0]?.share_mode ?? 'instant';

    const uploadedIds: string[] = [];
    const inlineImageIds: string[] = [];
    for (const f of files) {
      const att = await saveUploadedBuffer(pool, storage, auth.user.id, {
        buffer: f.buffer,
        originalFilename: f.filename,
        declaredMime: f.mimetype,
      });
      uploadedIds.push(att.id);
      if (att.mimeType.startsWith('image/')) inlineImageIds.push(att.id);
    }

    if (shareMode === 'confirm') {
      const rawToken = generateOpaqueToken(24);
      const tokenHash = sha256Hex(rawToken);
      await pool.query(
        `INSERT INTO pending_shares (user_id, share_token_hash, payload, expires_at)
         VALUES ($1, $2, $3::jsonb, now() + interval '1 hour')`,
        [auth.user.id, tokenHash, JSON.stringify({ title, text, url, attachmentIds: uploadedIds, inlineImageIds })],
      );
      return reply.redirect(`/?confirmShare=${encodeURIComponent(rawToken)}`, 303);
    }

    // Dedup via short hash window
    const shareHash = sha256Hex(`${title}|${text}|${url}|${uploadedIds.join(',')}`).slice(0, 40);
    const dup = await pool.query<{ memo_id: string | null }>(
      `SELECT memo_id FROM external_ingest_events
        WHERE user_id = $1 AND source = 'pwa_share' AND external_event_id = $2
          AND created_at > now() - interval '2 minutes'`,
      [auth.user.id, shareHash],
    );
    if (dup.rows[0]?.memo_id) {
      return reply.redirect(`/?memo=${encodeURIComponent(dup.rows[0].memo_id)}&shared=1`, 303);
    }

    const contentHtml = buildHtmlFromIngest({ text, url, inlineImageIds });
    const memo = await createMemo(pool, auth.user.id, {
      contentHtml,
      customTitle: title.trim() || null,
      attachmentIds: uploadedIds,
      source: 'share',
    });

    await pool
      .query(
        `INSERT INTO external_ingest_events (user_id, source, external_event_id, memo_id)
         VALUES ($1, 'pwa_share', $2, $3) ON CONFLICT DO NOTHING`,
        [auth.user.id, shareHash, memo.id],
      )
      .catch(() => {});

    return reply.redirect(`/?memo=${encodeURIComponent(memo.id)}&shared=1`, 303);
  });

  app.get('/api/v1/share/pending/:token', { preHandler: requireSession }, async (req, reply) => {
    const { token } = req.params as { token: string };
    const tokenHash = sha256Hex(token);
    const res = await pool.query<{ id: string; user_id: string | null; payload: unknown; status: string }>(
      `SELECT id, user_id, payload, status FROM pending_shares
        WHERE share_token_hash = $1 AND status = 'pending' AND expires_at > now()`,
      [tokenHash],
    );
    const row = res.rows[0];
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND', message: '만료되었거나 없는 공유 자료입니다.' });
    if (row.user_id && row.user_id !== req.auth!.user.id) {
      return reply.code(403).send({ error: 'FORBIDDEN' });
    }
    return { id: row.id, payload: row.payload };
  });

  app.post('/api/v1/share/pending/:token/claim', { preHandler: requireSession }, async (req, reply) => {
    const { token } = req.params as { token: string };
    const tokenHash = sha256Hex(token);
    const res = await pool.query<{
      id: string;
      user_id: string | null;
      payload: {
        title?: string;
        text?: string;
        url?: string;
        attachmentIds?: string[];
        inlineImageIds?: string[];
        files?: Array<{ filename: string; mimetype: string; base64: string | null }>;
      };
    }>(
      `SELECT id, user_id, payload FROM pending_shares
        WHERE share_token_hash = $1 AND status = 'pending' AND expires_at > now()`,
      [tokenHash],
    );
    const row = res.rows[0];
    if (!row) return reply.code(404).send({ error: 'NOT_FOUND' });
    if (row.user_id && row.user_id !== req.auth!.user.id) {
      return reply.code(403).send({ error: 'FORBIDDEN' });
    }

    const p = row.payload;
    const attachmentIds = [...(p.attachmentIds ?? [])];
    const inlineImageIds = [...(p.inlineImageIds ?? [])];
    for (const f of p.files ?? []) {
      if (f.base64) {
        const buf = Buffer.from(f.base64, 'base64');
        const att = await saveUploadedBuffer(pool, storage, req.auth!.user.id, {
          buffer: buf,
          originalFilename: f.filename,
          declaredMime: f.mimetype,
        });
        attachmentIds.push(att.id);
        if (att.mimeType.startsWith('image/')) inlineImageIds.push(att.id);
      }
    }

    const contentHtml = buildHtmlFromIngest({ text: p.text, url: p.url, inlineImageIds });
    const memo = await createMemo(pool, req.auth!.user.id, {
      contentHtml,
      customTitle: p.title?.trim() || null,
      attachmentIds,
      source: 'share',
    });

    await pool.query(`UPDATE pending_shares SET status = 'claimed', user_id = $1 WHERE id = $2`, [
      req.auth!.user.id,
      row.id,
    ]);
    return { memo };
  });
}
