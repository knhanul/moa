import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import * as cheerio from 'cheerio';
import { z } from 'zod';
import {
  buildTagPathMap,
  isValidUuid,
  normalizeTagSegment,
  PACKAGE_FORMAT,
} from '@nuni-moa/core';
import {
  buildZipV2Package,
  extractBodyFromExportHtml,
  htmlToMarkdown,
  markdownToHtml,
  validateAndParseZipV2,
  type ExportMemoInput,
  type PackageTagEntry,
} from '@nuni-moa/transfer';
import { config } from '../config.js';
import { makeRequireSession } from '../security/auth.js';
import { sha256Hex } from '../security/crypto.js';
import { saveUploadedBuffer, type AttachmentRow } from '../services/attachments.js';
import { createMemo, updateMemo } from '../services/memos.js';
import { ensureTagPath, getDescendantTagIds } from '../services/tags.js';
import type { StorageProvider } from '../storage/types.js';

const exportRequestSchema = z.object({
  format: z.enum(['zip_v2', 'html', 'txt', 'markdown', 'json']).default('zip_v2'),
  scope: z.enum(['all', 'selected', 'tag']).default('all'),
  memoIds: z.array(z.string().uuid()).max(2000).optional(),
  tagId: z.string().uuid().optional(),
  includeDescendants: z.boolean().default(true),
  includeAttachments: z.boolean().default(true),
  onlyChangedSinceLast: z.boolean().default(false),
  from: z.string().optional(),
  to: z.string().optional(),
});

async function getStoreId(pool: pg.Pool): Promise<string> {
  const res = await pool.query<{ value: string }>(`SELECT value FROM instance_meta WHERE key = 'store_id'`);
  if (res.rows[0]?.value && isValidUuid(res.rows[0].value)) return res.rows[0].value;
  const fresh = crypto.randomUUID();
  await pool.query(
    `INSERT INTO instance_meta (key, value) VALUES ('store_id', $1) ON CONFLICT (key) DO NOTHING`,
    [fresh],
  );
  return fresh;
}

function computeScopeHash(input: z.infer<typeof exportRequestSchema>): string {
  return sha256Hex(
    JSON.stringify({
      scope: input.scope,
      tagId: input.tagId ?? null,
      includeDescendants: input.includeDescendants,
      includeAttachments: input.includeAttachments,
      memoIds: input.memoIds ? [...input.memoIds].sort() : null,
    }),
  );
}

async function selectMemosForExport(
  pool: pg.Pool,
  userId: string,
  req: z.infer<typeof exportRequestSchema>,
) {
  const scopeHash = computeScopeHash(req);
  let sinceDate: Date | null = null;
  if (req.onlyChangedSinceLast) {
    const lastRes = await pool.query<{ exported_at: Date }>(
      `SELECT exported_at FROM export_history
        WHERE user_id = $1 AND scope_hash = $2 AND status = 'completed'
        ORDER BY exported_at DESC LIMIT 1`,
      [userId, scopeHash],
    );
    sinceDate = lastRes.rows[0]?.exported_at ?? null;
  }

  const params: unknown[] = [userId];
  const where: string[] = ['m.user_id = $1', 'm.trashed_at IS NULL'];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };

  let scopedTagIds: Set<string> | null = null;
  if (req.scope === 'selected') {
    const ids = (req.memoIds ?? []).filter(isValidUuid);
    if (ids.length === 0) return { memos: [], tags: [], warnings: [], isPartial: true, scopeHash, totalAttBytes: 0, attRows: [] };
    where.push(`m.id = ANY(${p(ids)}::uuid[])`);
  } else if (req.scope === 'tag' && req.tagId) {
    const ids = req.includeDescendants
      ? await getDescendantTagIds(pool, userId, req.tagId)
      : [req.tagId];
    scopedTagIds = new Set(ids);
    where.push(`EXISTS (SELECT 1 FROM memo_tags mt WHERE mt.memo_id = m.id AND mt.tag_id = ANY(${p(ids)}::uuid[]))`);
  }

  if (req.from) where.push(`m.updated_at >= ${p(new Date(req.from))}`);
  if (req.to) where.push(`m.updated_at <= ${p(new Date(req.to))}`);
  if (sinceDate) where.push(`m.updated_at > ${p(sinceDate)}`);

  const memoRows = await pool.query<{
    id: string;
    schema_version: number;
    revision: number;
    created_at: Date;
    updated_at: Date;
    custom_title: string | null;
    auto_title: string;
    content_html: string;
    content_text: string;
    content_hash: string;
  }>(`SELECT * FROM memos m WHERE ${where.join(' AND ')} ORDER BY m.created_at ASC`, params);

  const allTagsRes = await pool.query<{
    id: string;
    parent_id: string | null;
    name: string;
    is_manual: boolean;
    is_favorite: boolean;
  }>(`SELECT id, parent_id, name, is_manual, is_favorite FROM tags WHERE user_id = $1`, [userId]);
  const pathMap = buildTagPathMap(
    allTagsRes.rows.map((t) => ({ id: t.id, parentId: t.parent_id, name: t.name })),
  );
  const tagById = new Map(allTagsRes.rows.map((t) => [t.id, t]));

  const memoIds = memoRows.rows.map((r) => r.id);
  const mtByMemo = new Map<string, string[]>();
  const usedTagIds = new Set<string>();
  const warnings: string[] = [];

  if (memoIds.length > 0) {
    const mtRes = await pool.query<{ memo_id: string; tag_id: string }>(
      `SELECT memo_id, tag_id FROM memo_tags WHERE memo_id = ANY($1::uuid[])`,
      [memoIds],
    );
    for (const r of mtRes.rows) {
      const arr = mtByMemo.get(r.memo_id) ?? [];
      arr.push(r.tag_id);
      mtByMemo.set(r.memo_id, arr);
      usedTagIds.add(r.tag_id);
    }
  }

  // Warn if a memo in a tag-scoped export also has tags outside the scope
  if (scopedTagIds) {
    let crossTagCount = 0;
    for (const m of memoRows.rows) {
      const tids = mtByMemo.get(m.id) ?? [];
      const outside = tids.filter((id) => !scopedTagIds!.has(id));
      if (outside.length > 0) crossTagCount += 1;
    }
    if (crossTagCount > 0) {
      warnings.push(
        `선택 범위 외 다른 폴더에도 연결된 메모가 ${crossTagCount}건 있습니다. 본문과 범위 밖 태그명이 함께 포함될 수 있습니다.`,
      );
    }
  }

  // Load attachments strictly for selected memos (never unselected memos!)
  const attRowsById = new Map<string, AttachmentRow>();
  const attsByMemo = new Map<string, Array<AttachmentRow & { sort_order: number; is_inline: boolean }>>();
  let totalAttBytes = 0;

  if (memoIds.length > 0) {
    const maRes = await pool.query<AttachmentRow & { memo_id: string; sort_order: number; is_inline: boolean }>(
      `SELECT a.*, ma.memo_id, ma.sort_order, ma.is_inline
         FROM memo_attachments ma
         JOIN attachments a ON a.id = ma.attachment_id
        WHERE ma.memo_id = ANY($1::uuid[]) AND a.user_id = $2 AND a.status = 'ready'
        ORDER BY ma.sort_order ASC`,
      [memoIds, userId],
    );
    for (const r of maRes.rows) {
      const arr = attsByMemo.get(r.memo_id) ?? [];
      arr.push(r);
      attsByMemo.set(r.memo_id, arr);
      if (req.includeAttachments && !attRowsById.has(r.id)) {
        attRowsById.set(r.id, r);
        totalAttBytes += Number(r.size_bytes);
      }
    }
  }

  // Load sync_mappings base hashes
  const baseHashByMemo = new Map<string, string>();
  if (memoIds.length > 0) {
    const smRes = await pool.query<{ local_memo_id: string; last_external_hash: string | null }>(
      `SELECT local_memo_id, last_external_hash FROM sync_mappings
        WHERE user_id = $1 AND local_memo_id = ANY($2::uuid[])`,
      [userId, memoIds],
    );
    for (const r of smRes.rows) {
      if (r.last_external_hash) baseHashByMemo.set(r.local_memo_id, r.last_external_hash);
    }
  }

  const memos: ExportMemoInput[] = memoRows.rows.map((m) => {
    const tids = mtByMemo.get(m.id) ?? [];
    const tagPaths = tids.map((id) => pathMap.get(id) ?? '').filter(Boolean);
    const atts = (attsByMemo.get(m.id) ?? []).map((a) => ({
      id: a.id,
      originalFilename: a.original_filename,
      mimeType: a.mime_type,
      sizeBytes: Number(a.size_bytes),
      sha256: a.sha256,
      sortOrder: a.sort_order,
      isInline: a.is_inline,
    }));
    return {
      id: m.id,
      schemaVersion: m.schema_version,
      revision: m.revision,
      createdAt: m.created_at.toISOString(),
      updatedAt: m.updated_at.toISOString(),
      customTitle: m.custom_title,
      title: m.custom_title?.trim() || m.auto_title,
      contentHtml: m.content_html,
      contentText: m.content_text,
      contentHash: m.content_hash,
      baseHash: baseHashByMemo.get(m.id) ?? null,
      tagPaths,
      attachments: atts,
    };
  });

  // Include all manual/registered tags (and their ancestors) + used tags when exporting all; otherwise only used tags
  const tagIdsToEmit = new Set<string>(usedTagIds);
  if (req.scope === 'all' && !req.onlyChangedSinceLast) {
    for (const t of allTagsRes.rows) {
      if (!t.is_manual) continue;
      let cur: (typeof allTagsRes.rows)[number] | undefined = t;
      while (cur && !tagIdsToEmit.has(cur.id)) {
        tagIdsToEmit.add(cur.id);
        cur = cur.parent_id ? tagById.get(cur.parent_id) : undefined;
      }
    }
  }
  const tags: PackageTagEntry[] = [];
  for (const tid of tagIdsToEmit) {
    const t = tagById.get(tid);
    const fp = pathMap.get(tid);
    if (!t || !fp) continue;
    tags.push({
      path: fp,
      normalized_path: fp.split('/').map(normalizeTagSegment).join('/'),
      is_manual: t.is_manual,
      is_favorite: t.is_favorite,
    });
  }

  const isPartial =
    req.scope !== 'all' || !req.includeAttachments || req.onlyChangedSinceLast || Boolean(req.from) || Boolean(req.to);

  if (!req.includeAttachments) {
    warnings.push('첨부파일이 제외되었습니다. 본문 이미지는 "[첨부 제외됨]" 안내 문구로 대체됩니다.');
  }

  return {
    memos,
    tags,
    warnings,
    isPartial,
    scopeHash,
    totalAttBytes,
    attRows: [...attRowsById.values()],
  };
}

interface ParsedImportCandidate {
  index: number;
  sourceMemoId: string;
  title: string;
  customTitle: string | null;
  contentHtml: string;
  tagPaths: string[];
  contentHash: string;
  isPartial: boolean;
  attachments: Array<{
    sourceId: string;
    originalFilename: string;
    mimeType: string;
    sha256: string;
    sortOrder: number;
    isInline: boolean;
  }>;
  status: 'new' | 'unchanged' | 'server_only' | 'update' | 'conflict';
  localMemoId: string | null;
  localRevision: number | null;
  serverHash: string | null;
  priorDecision: string | null;
}

export function registerTransferRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  storage: StorageProvider,
) {
  const requireSession = makeRequireSession(pool);

  app.get('/api/v1/export/history', { preHandler: requireSession }, async (req) => {
    const res = await pool.query(
      `SELECT id, package_id, format, is_partial, memo_count, attachment_count, total_bytes, status, exported_at
         FROM export_history WHERE user_id = $1 ORDER BY exported_at DESC LIMIT 50`,
      [req.auth!.user.id],
    );
    return { items: res.rows };
  });

  app.post('/api/v1/export/preview', { preHandler: requireSession }, async (req, reply) => {
    const parsed = exportRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
    const sel = await selectMemosForExport(pool, req.auth!.user.id, parsed.data);
    const textBytes = sel.memos.reduce((acc, m) => acc + Buffer.byteLength(m.contentHtml, 'utf8'), 0);
    return {
      format: parsed.data.format,
      memoCount: sel.memos.length,
      tagCount: sel.tags.length,
      attachmentCount: sel.attRows.length,
      totalBytes: textBytes + sel.totalAttBytes,
      isPartial: sel.isPartial,
      warnings: sel.warnings,
    };
  });

  app.post('/api/v1/export', { preHandler: requireSession }, async (req, reply) => {
    const parsed = exportRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
    const input = parsed.data;
    const userId = req.auth!.user.id;
    const sel = await selectMemosForExport(pool, userId, input);
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (input.format === 'zip_v2') {
      const storeId = await getStoreId(pool);
      const attBuffers = new Map<string, Buffer>();
      if (input.includeAttachments) {
        for (const a of sel.attRows) {
          attBuffers.set(a.id, await storage.getBuffer(a.storage_key));
        }
      }
      const { packageId, buffer } = await buildZipV2Package({
        sourceStoreId: storeId,
        sourceType: 'web',
        isPartial: sel.isPartial,
        includeAttachments: input.includeAttachments,
        memos: sel.memos,
        tags: sel.tags,
        attachmentBuffers: attBuffers,
      });

      await pool.query(
        `INSERT INTO export_history (user_id, package_id, format, scope_hash, scope_config, is_partial, memo_count, attachment_count, total_bytes, status)
         VALUES ($1, $2, 'zip_v2', $3, $4::jsonb, $5, $6, $7, $8, 'completed')`,
        [userId, packageId, sel.scopeHash, JSON.stringify(input), sel.isPartial, sel.memos.length, sel.attRows.length, buffer.length],
      );

      const filename = `nuni-moa-v2-${dateStamp}.zip`;
      reply.header('Content-Type', 'application/zip');
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
      return reply.send(buffer);
    }

    if (input.format === 'json') {
      const payload = JSON.stringify({ format: PACKAGE_FORMAT, exported_at: new Date().toISOString(), memos: sel.memos, tags: sel.tags }, null, 2);
      const filename = `nuni-moa-${dateStamp}.json`;
      reply.header('Content-Type', 'application/json; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
      return reply.send(payload);
    }

    if (input.format === 'txt') {
      const body = sel.memos
        .map((m) => `=== ${m.title} ===\n태그: ${m.tagPaths.map((t) => `#${t}`).join(' ')}\n작성: ${m.createdAt}\n\n${m.contentText}\n`)
        .join('\n----------------------------------------\n\n');
      const filename = `nuni-moa-${dateStamp}.txt`;
      reply.header('Content-Type', 'text/plain; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
      return reply.send(body);
    }

    if (input.format === 'markdown') {
      const body = sel.memos
        .map((m) => `# ${m.title}\n\n${m.tagPaths.map((t) => `\`#${t}\``).join(' ')}\n\n${htmlToMarkdown(m.contentHtml)}\n`)
        .join('\n---\n\n');
      const filename = `nuni-moa-${dateStamp}.md`;
      reply.header('Content-Type', 'text/markdown; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
      return reply.send(body);
    }

    // HTML bundle
    const htmlDoc = `<!doctype html><html lang="ko"><head><meta charset="utf-8"/><title>누니 모아 내보내기 (${dateStamp})</title></head><body>${sel.memos
      .map((m) => `<article><h1>${m.title}</h1><p>${m.tagPaths.map((t) => `#${t}`).join(' ')}</p>${m.contentHtml}</article><hr/>`)
      .join('')}</body></html>`;
    const filename = `nuni-moa-${dateStamp}.html`;
    reply.header('Content-Type', 'text/html; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    return reply.send(htmlDoc);
  });

  app.post('/api/v1/import/preview', { preHandler: requireSession }, async (req, reply) => {
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'NO_FILE', message: '가져올 파일을 선택해 주세요.' });

    const buffer = await file.toBuffer();
    const userId = req.auth!.user.id;
    const ext = path.extname(file.filename).toLowerCase();
    const fileSha = sha256Hex(buffer);

    let format = 'unknown';
    let packageId: string | null = null;
    let sourceStoreId: string | null = null;
    let tagsToCreate: PackageTagEntry[] = [];
    const candidates: ParsedImportCandidate[] = [];

    if (ext === '.zip') {
      const pkg = await validateAndParseZipV2(buffer, {
        maxEntries: config.importMaxEntries,
        maxUncompressedBytes: config.importMaxZipMb * 1024 * 1024,
      });
      format = 'zip_v2';
      packageId = pkg.manifest.package_id;
      sourceStoreId = pkg.manifest.source_store_id;
      tagsToCreate = pkg.tags;

      for (let i = 0; i < pkg.memos.length; i++) {
        const { metadata, html } = pkg.memos[i]!;
        const bodyHtml = extractBodyFromExportHtml(html);

        // Check existing mapping for (userId, sourceStoreId, metadata.id)
        const mapRes = await pool.query<{
          local_memo_id: string;
          last_external_hash: string | null;
          last_server_hash: string | null;
        }>(
          `SELECT local_memo_id, last_external_hash, last_server_hash FROM sync_mappings
            WHERE user_id = $1 AND source_store_id = $2 AND source_memo_id = $3`,
          [userId, sourceStoreId, metadata.id],
        );
        const mapping = mapRes.rows[0];

        let status: ParsedImportCandidate['status'] = 'new';
        let localMemoId: string | null = null;
        let localRevision: number | null = null;
        let serverHash: string | null = null;
        let priorDecision: string | null = null;

        if (mapping) {
          const localRes = await pool.query<{ id: string; revision: number; content_hash: string }>(
            `SELECT id, revision, content_hash FROM memos WHERE id = $1 AND user_id = $2`,
            [mapping.local_memo_id, userId],
          );
          const local = localRes.rows[0];
          if (local) {
            localMemoId = local.id;
            localRevision = local.revision;
            serverHash = local.content_hash;
            const extSame = mapping.last_external_hash === metadata.content_hash;
            const srvSame = mapping.last_server_hash === local.content_hash;

            if (extSame && srvSame) status = 'unchanged';
            else if (extSame && !srvSame) status = 'server_only';
            else if (!extSame && srvSame) status = 'update';
            else {
              status = 'conflict';
              const decRes = await pool.query<{ decision: string }>(
                `SELECT decision FROM import_conflict_decisions
                  WHERE user_id = $1 AND source_store_id = $2 AND source_memo_id = $3
                    AND external_hash = $4 AND server_hash = $5`,
                [userId, sourceStoreId, metadata.id, metadata.content_hash, local.content_hash],
              );
              priorDecision = decRes.rows[0]?.decision ?? null;
            }
          }
        }

        candidates.push({
          index: i,
          sourceMemoId: metadata.id,
          title: metadata.title,
          customTitle: metadata.custom_title,
          contentHtml: bodyHtml,
          tagPaths: metadata.tag_paths,
          contentHash: metadata.content_hash,
          isPartial: Boolean(metadata.is_partial),
          attachments: metadata.attachments.map((a) => ({
            sourceId: a.id,
            originalFilename: a.original_filename,
            mimeType: a.mime_type,
            sha256: a.sha256,
            sortOrder: a.sort_order,
            isInline: a.is_inline,
          })),
          status,
          localMemoId,
          localRevision,
          serverHash,
          priorDecision,
        });
      }
    } else if (ext === '.html' || ext === '.htm') {
      format = 'html';
      const raw = buffer.toString('utf8');
      const $ = cheerio.load(raw);
      const title = $('title').text().trim() || file.filename;
      candidates.push({
        index: 0,
        sourceMemoId: crypto.randomUUID(),
        title,
        customTitle: title !== file.filename ? title : null,
        contentHtml: $('body').html() ?? raw,
        tagPaths: [],
        contentHash: sha256Hex(raw),
        isPartial: false,
        attachments: [],
        status: 'new',
        localMemoId: null,
        localRevision: null,
        serverHash: null,
        priorDecision: null,
      });
    } else if (ext === '.md') {
      format = 'markdown';
      const raw = buffer.toString('utf8');
      candidates.push({
        index: 0,
        sourceMemoId: crypto.randomUUID(),
        title: file.filename.replace(/\.md$/i, ''),
        customTitle: null,
        contentHtml: markdownToHtml(raw),
        tagPaths: [],
        contentHash: sha256Hex(raw),
        isPartial: false,
        attachments: [],
        status: 'new',
        localMemoId: null,
        localRevision: null,
        serverHash: null,
        priorDecision: null,
      });
    } else if (ext === '.txt') {
      format = 'txt';
      const raw = buffer.toString('utf8');
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const html = raw.replace(/\r\n?/g, '\n').split('\n').map((l) => `<p>${esc(l)}</p>`).join('');
      candidates.push({
        index: 0,
        sourceMemoId: crypto.randomUUID(),
        title: file.filename.replace(/\.txt$/i, ''),
        customTitle: null,
        contentHtml: html,
        tagPaths: [],
        contentHash: sha256Hex(raw),
        isPartial: false,
        attachments: [],
        status: 'new',
        localMemoId: null,
        localRevision: null,
        serverHash: null,
        priorDecision: null,
      });
    } else if (ext === '.json') {
      format = 'json';
      const raw = JSON.parse(buffer.toString('utf8')) as { memos?: Array<Record<string, unknown>> };
      if (!Array.isArray(raw.memos)) {
        return reply.code(400).send({ error: 'INVALID_JSON', message: '누니 모아 JSON 형식이 아닙니다.' });
      }
      raw.memos.forEach((m, i) => {
        candidates.push({
          index: i,
          sourceMemoId: isValidUuid(String(m.id ?? '')) ? String(m.id) : crypto.randomUUID(),
          title: String(m.title ?? '(제목 없음)'),
          customTitle: typeof m.customTitle === 'string' ? m.customTitle : null,
          contentHtml: String(m.contentHtml ?? ''),
          tagPaths: Array.isArray(m.tagPaths) ? m.tagPaths.map(String) : [],
          contentHash: sha256Hex(JSON.stringify(m)),
          isPartial: false,
          attachments: [],
          status: 'new',
          localMemoId: null,
          localRevision: null,
          serverHash: null,
          priorDecision: null,
        });
      });
    } else {
      return reply.code(400).send({
        error: 'UNSUPPORTED_FORMAT',
        message: `지원하지 않는 파일 형식입니다(${ext || '알 수 없음'}). ZIP v2, HTML, TXT, Markdown, JSON만 지원합니다.`,
      });
    }

    // Store temp upload file for confirm step (needed to extract ZIP attachments)
    await fs.mkdir(config.storageTempDir, { recursive: true });
    const tempPath = path.join(config.storageTempDir, `import-${crypto.randomUUID()}${ext}`);
    await fs.writeFile(tempPath, buffer);

    const previewData = { format, packageId, sourceStoreId, tags: tagsToCreate, items: candidates };
    const jobRes = await pool.query<{ id: string }>(
      `INSERT INTO import_jobs (user_id, package_id, format, file_sha256, source_store_id, status, preview_data, temp_path, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'preview', $6::jsonb, $7, now() + interval '1 hour')
       RETURNING id`,
      [userId, packageId, format, fileSha, sourceStoreId, JSON.stringify(previewData), tempPath],
    );

    return {
      jobId: jobRes.rows[0]!.id,
      format,
      packageId,
      sourceStoreId,
      items: candidates.map((c) => ({
        index: c.index,
        sourceMemoId: c.sourceMemoId,
        title: c.title,
        status: c.status,
        isPartial: c.isPartial,
        tagCount: c.tagPaths.length,
        attachmentCount: c.attachments.length,
        priorDecision: c.priorDecision,
      })),
    };
  });

  app.post('/api/v1/import/:jobId/confirm', { preHandler: requireSession }, async (req, reply) => {
    const { jobId } = req.params as { jobId: string };
    if (!isValidUuid(jobId)) return reply.code(400).send({ error: 'INVALID_ID' });

    const body = z
      .object({
        decisions: z.record(z.string(), z.enum(['keep_server', 'replace', 'keep_both', 'skip'])).default({}),
      })
      .safeParse(req.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });

    const userId = req.auth!.user.id;
    const jobRes = await pool.query<{
      id: string;
      status: string;
      format: string;
      package_id: string | null;
      source_store_id: string | null;
      preview_data: {
        format: string;
        sourceStoreId: string | null;
        tags: PackageTagEntry[];
        items: ParsedImportCandidate[];
      };
      temp_path: string | null;
      expires_at: Date;
    }>(`SELECT * FROM import_jobs WHERE id = $1 AND user_id = $2`, [jobId, userId]);
    const job = jobRes.rows[0];
    if (!job || job.status !== 'preview') {
      return reply.code(404).send({ error: 'NOT_FOUND', message: '유효한 가져오기 대기 작업이 없습니다.' });
    }
    if (job.expires_at < new Date()) {
      await pool.query(`UPDATE import_jobs SET status = 'expired' WHERE id = $1`, [job.id]);
      return reply.code(410).send({ error: 'EXPIRED', message: '가져오기 미리보기가 만료되었습니다.' });
    }

    // Re-load ZIP attachment buffers if zip_v2
    let zipAttachments = new Map<string, { path: string; buffer: Buffer }>();
    if (job.format === 'zip_v2' && job.temp_path) {
      const zipBuf = await fs.readFile(job.temp_path);
      const parsedZip = await validateAndParseZipV2(zipBuf, {
        maxEntries: config.importMaxEntries,
        maxUncompressedBytes: config.importMaxZipMb * 1024 * 1024,
      });
      zipAttachments = parsedZip.attachments;
    }

    const uploadedStorageKeys: string[] = [];
    const summary = { created: 0, updated: 0, skipped: 0, keptBoth: 0, conflictsKeptServer: 0 };

    try {
      // Pre-create any tags declared in tags.json
      for (const t of job.preview_data.tags ?? []) {
        await ensureTagPath(pool, userId, t.path, t.is_manual).catch(() => {});
      }

      const uploadAttachmentsForCandidate = async (c: ParsedImportCandidate) => {
        const idMap = new Map<string, string>();
        const localIds: string[] = [];
        for (const a of c.attachments) {
          const entry = zipAttachments.get(a.sourceId);
          if (!entry) continue;
          const saved = await saveUploadedBuffer(pool, storage, userId, {
            buffer: entry.buffer,
            originalFilename: a.originalFilename,
            declaredMime: a.mimeType,
          });
          idMap.set(a.sourceId, saved.id);
          localIds.push(saved.id);
          const keyRes = await pool.query<{ storage_key: string }>(`SELECT storage_key FROM attachments WHERE id = $1`, [saved.id]);
          if (keyRes.rows[0]) uploadedStorageKeys.push(keyRes.rows[0].storage_key);
        }
        // Rewrite data-attachment-id in HTML to newly minted local logical IDs
        let html = c.contentHtml;
        if (idMap.size > 0) {
          const $ = cheerio.load(`<div id="__r__">${html}</div>`, null, false);
          $('#__r__ img[data-attachment-id]').each((_, el) => {
            const oldId = $(el).attr('data-attachment-id')?.trim() ?? '';
            const mapped = idMap.get(oldId);
            if (mapped) {
              $(el).attr('data-attachment-id', mapped);
              $(el).removeAttr('src');
            }
          });
          html = $('#__r__').html() ?? html;
        }
        return { html, localIds };
      };

      const sourceStoreId = job.source_store_id;

      for (const c of job.preview_data.items) {
        if (c.status === 'unchanged' || c.status === 'server_only') {
          summary.skipped += 1;
          continue;
        }

        const decision =
          body.data.decisions[c.sourceMemoId] ??
          c.priorDecision ??
          (c.status === 'conflict' ? 'keep_server' : c.status === 'update' ? (c.isPartial ? 'keep_server' : 'replace') : 'replace');

        if (c.status === 'new') {
          const { html, localIds } = await uploadAttachmentsForCandidate(c);
          const created = await createMemo(pool, userId, {
            contentHtml: html,
            customTitle: c.customTitle,
            tagPaths: c.tagPaths,
            attachmentIds: localIds,
            source: 'import',
            isImported: true,
            externalAiAllowed: false,
          });
          if (sourceStoreId) {
            await pool.query(
              `INSERT INTO sync_mappings (user_id, source_store_id, source_memo_id, local_memo_id, last_external_hash, last_server_hash, last_package_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7)
               ON CONFLICT (user_id, source_store_id, source_memo_id)
               DO UPDATE SET local_memo_id = $4, last_external_hash = $5, last_server_hash = $6, last_package_id = $7, last_synced_at = now()`,
              [userId, sourceStoreId, c.sourceMemoId, created.id, c.contentHash, created.contentHash, job.package_id],
            );
          }
          summary.created += 1;
          continue;
        }

        // Record conflict decision so repeated imports don't duplicate conflict copies
        if (c.status === 'conflict' && sourceStoreId && c.serverHash) {
          await pool.query(
            `INSERT INTO import_conflict_decisions (user_id, source_store_id, source_memo_id, external_hash, server_hash, decision)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (user_id, source_store_id, source_memo_id, external_hash, server_hash)
             DO UPDATE SET decision = $6`,
            [userId, sourceStoreId, c.sourceMemoId, c.contentHash, c.serverHash, decision],
          );
          if (c.priorDecision === 'keep_both' && decision === 'keep_both') {
            summary.skipped += 1;
            continue;
          }
        }

        if (decision === 'skip' || decision === 'keep_server') {
          if (c.status === 'conflict') summary.conflictsKeptServer += 1;
          else summary.skipped += 1;
          continue;
        }

        if (decision === 'keep_both') {
          const { html, localIds } = await uploadAttachmentsForCandidate(c);
          await createMemo(pool, userId, {
            contentHtml: html,
            customTitle: `${c.title} (가져온 사본)`,
            tagPaths: c.tagPaths,
            attachmentIds: localIds,
            source: 'import',
            isImported: true,
            externalAiAllowed: false,
          });
          summary.keptBoth += 1;
          continue;
        }

        if (decision === 'replace' && c.localMemoId) {
          const { html, localIds } = await uploadAttachmentsForCandidate(c);
          const updated = await updateMemo(pool, userId, c.localMemoId, {
            contentHtml: html,
            customTitle: c.customTitle,
            tagPaths: c.tagPaths,
            attachmentIds: localIds,
            expectedRevision: c.localRevision ?? undefined,
            keepVersion: true,
          });
          if (sourceStoreId) {
            await pool.query(
              `UPDATE sync_mappings
                  SET last_external_hash = $1, last_server_hash = $2, last_package_id = $3, last_synced_at = now()
                WHERE user_id = $4 AND source_store_id = $5 AND source_memo_id = $6`,
              [c.contentHash, updated.contentHash, job.package_id, userId, sourceStoreId, c.sourceMemoId],
            );
          }
          summary.updated += 1;
        }
      }

      await pool.query(
        `UPDATE import_jobs SET status = 'confirmed', decisions = $1::jsonb, summary = $2::jsonb, completed_at = now() WHERE id = $3`,
        [JSON.stringify(body.data.decisions), JSON.stringify(summary), job.id],
      );

      return { ok: true, summary };
    } catch (err) {
      // Compensate uploaded files on failure
      for (const key of uploadedStorageKeys) {
        await storage.delete(key).catch(() => {});
      }
      await pool.query(
        `UPDATE import_jobs SET status = 'failed', error_message = $1, completed_at = now() WHERE id = $2`,
        [err instanceof Error ? err.message : String(err), job.id],
      );
      throw err;
    } finally {
      if (job.temp_path) {
        await fs.unlink(job.temp_path).catch(() => {});
      }
    }
  });
}
