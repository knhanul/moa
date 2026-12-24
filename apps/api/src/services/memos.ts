import type pg from 'pg';
import {
  buildMemoSnippet,
  buildTagPathMap,
  canonicalizeMemoForHash,
  DOCUMENT_SCHEMA_VERSION,
  isImageMime,
  isValidUuid,
  parseTagPath,
  type CursorPage,
  type MemoDTO,
  type MemoListItemDTO,
  type MemoTagRef,
  type SidebarCountsDTO,
} from '@nuni-moa/core';
import { withTransaction } from '../db/pool.js';
import { sha256Hex } from '../security/crypto.js';
import {
  bindHashtagNodesInHtml,
  deriveAutoTitle,
  extractInlineAttachmentIds,
  extractPlainText,
  extractTagsFromHtml,
  filterAllowedAttachmentImages,
  hasMeaningfulContent,
  replaceHashtagIdInHtml,
  sanitizeMemoHtml,
  stripStandaloneHashtagBlocks,
  updateHashtagInHtml,
} from '../security/sanitize.js';
import { toAttachmentDTO, type AttachmentRow } from './attachments.js';
import { keepVersionBeforeUpdate, loadMemoVersion } from './memo-versions.js';
import { cleanupEmptyAutoTags, ensureTagPath, getDescendantTagIds, listUserTagsFlat } from './tags.js';

type Queryable = pg.Pool | pg.PoolClient;

interface MemoRow {
  id: string;
  user_id: string;
  custom_title: string | null;
  auto_title: string;
  content_html: string;
  content_text: string;
  schema_version: number;
  revision: number;
  content_hash: string;
  last_save_id: string | null;
  source: string;
  is_imported: boolean;
  external_ai_allowed: boolean;
  created_at: Date;
  updated_at: Date;
  trashed_at: Date | null;
  is_favorite?: boolean;
  last_viewed_at?: Date | null;
}

export async function loadMemoById(
  db: Queryable,
  userId: string,
  memoId: string,
): Promise<MemoDTO | null> {
  const res = await db.query<MemoRow>(
    `SELECT m.*,
            COALESCE(um.is_favorite, false) AS is_favorite,
            um.last_viewed_at
       FROM memos m
       LEFT JOIN memo_user_meta um ON um.memo_id = m.id AND um.user_id = $2
      WHERE m.id = $1 AND m.user_id = $2`,
    [memoId, userId],
  );
  const row = res.rows[0];
  if (!row) return null;

  // Tags with full paths
  const allTagsRes = await db.query<{ id: string; parent_id: string | null; name: string }>(
    `SELECT id, parent_id, name FROM tags WHERE user_id = $1`,
    [userId],
  );
  const pathMap = buildTagPathMap(
    allTagsRes.rows.map((t) => ({ id: t.id, parentId: t.parent_id, name: t.name })),
  );
  const memoTagsRes = await db.query<{
    tag_id: string;
    name: string;
    source: MemoTagRef['source'];
  }>(
    `SELECT mt.tag_id, t.name, mt.source
       FROM memo_tags mt
       JOIN tags t ON t.id = mt.tag_id
      WHERE mt.memo_id = $1 AND t.user_id = $2
      ORDER BY t.name ASC`,
    [memoId, userId],
  );
  const tags: MemoTagRef[] = memoTagsRes.rows.map((r) => ({
    id: r.tag_id,
    name: r.name,
    fullPath: pathMap.get(r.tag_id) ?? r.name,
    source: r.source,
  }));

  // Attachments
  const attRes = await db.query<AttachmentRow>(
    `SELECT a.*, ma.sort_order, ma.is_inline
       FROM memo_attachments ma
       JOIN attachments a ON a.id = ma.attachment_id
      WHERE ma.memo_id = $1 AND a.user_id = $2 AND a.status = 'ready'
      ORDER BY ma.sort_order ASC, a.created_at ASC`,
    [memoId, userId],
  );

  // OCR results
  const ocrRes = await db.query<{
    id: string;
    attachment_id: string | null;
    provider: string;
    status: 'pending' | 'processing' | 'completed' | 'failed';
    extracted_text: string;
    error_message: string | null;
    updated_at: Date;
  }>(
    `SELECT id, attachment_id, provider, status, extracted_text, error_message, updated_at
       FROM memo_ocr_results
      WHERE memo_id = $1 AND user_id = $2
      ORDER BY created_at ASC`,
    [memoId, userId],
  );

  return {
    id: row.id,
    title: row.custom_title?.trim() || row.auto_title,
    customTitle: row.custom_title,
    autoTitle: row.auto_title,
    contentHtml: row.content_html,
    contentText: row.content_text,
    schemaVersion: row.schema_version,
    revision: row.revision,
    contentHash: row.content_hash,
    lastSaveId: row.last_save_id,
    source: row.source,
    isImported: row.is_imported,
    externalAiAllowed: row.external_ai_allowed,
    isFavorite: Boolean(row.is_favorite),
    lastViewedAt: row.last_viewed_at ? row.last_viewed_at.toISOString() : null,
    tags,
    attachments: attRes.rows.map(toAttachmentDTO),
    ocrResults: ocrRes.rows.map((o) => ({
      id: o.id,
      attachmentId: o.attachment_id,
      provider: o.provider,
      status: o.status,
      extractedText: o.extracted_text,
      errorMessage: o.error_message,
      updatedAt: o.updated_at.toISOString(),
    })),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    trashedAt: row.trashed_at ? row.trashed_at.toISOString() : null,
  };
}

export interface SaveMemoInput {
  contentHtml: string;
  customTitle?: string | null;
  tagIds?: string[];
  tagPaths?: string[];
  attachmentIds?: string[];
  source?: string;
  isImported?: boolean;
  externalAiAllowed?: boolean;
  expectedRevision?: number;
  /** Background save while the person may still be typing: plain-text #tags are left untouched. */
  autosave?: boolean;
  /** Identifies one save request, so a retry after a lost response is not reported as a conflict. */
  saveId?: string;
  /** Always keep the overwritten content in the version history. */
  keepVersion?: boolean;
}

export async function createMemo(
  pool: pg.Pool,
  userId: string,
  input: SaveMemoInput,
): Promise<MemoDTO> {
  return withTransaction(pool, async (client) => {
    const now = new Date();
    const prepared = await prepareMemoPayload(client, userId, input, now);

    const ins = await client.query<{ id: string }>(
      `INSERT INTO memos (
         user_id, custom_title, auto_title, content_html, content_text,
         schema_version, revision, content_hash, source, is_imported, external_ai_allowed,
         created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9, $10, $11, $11)
       RETURNING id`,
      [
        userId,
        prepared.customTitle,
        prepared.autoTitle,
        prepared.contentHtml,
        prepared.contentText,
        DOCUMENT_SCHEMA_VERSION,
        prepared.contentHash,
        input.source ?? 'web',
        Boolean(input.isImported),
        input.externalAiAllowed ?? !input.isImported,
        now,
      ],
    );
    const memoId = ins.rows[0]!.id;

    for (const [tagId, source] of prepared.tagLinks.entries()) {
      await client.query(
        `INSERT INTO memo_tags (memo_id, tag_id, source) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [memoId, tagId, source],
      );
    }

    for (const att of prepared.attachments) {
      await client.query(
        `INSERT INTO memo_attachments (memo_id, attachment_id, sort_order, is_inline)
         VALUES ($1, $2, $3, $4) ON CONFLICT (memo_id, attachment_id) DO UPDATE SET sort_order = $3, is_inline = $4`,
        [memoId, att.id, att.sortOrder, att.isInline],
      );
    }

    return (await loadMemoById(client, userId, memoId))!;
  });
}

export async function updateMemo(
  pool: pg.Pool,
  userId: string,
  memoId: string,
  input: SaveMemoInput,
): Promise<MemoDTO> {
  return withTransaction(pool, async (client) => {
    const curRes = await client.query<MemoRow>(
      `SELECT * FROM memos WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [memoId, userId],
    );
    const current = curRes.rows[0];
    if (!current) {
      throw Object.assign(new Error('메모를 찾을 수 없습니다.'), { statusCode: 404 });
    }
    if (input.expectedRevision !== undefined && current.revision !== input.expectedRevision) {
      if (input.saveId && current.last_save_id === input.saveId && current.revision === input.expectedRevision + 1) {
        return (await loadMemoById(client, userId, memoId))!;
      }
      const fullCurrent = await loadMemoById(client, userId, memoId);
      throw Object.assign(new Error('다른 곳에서 먼저 수정되었습니다. 내용을 비교해 주세요.'), {
        statusCode: 409,
        code: 'CONFLICT',
        current: fullCurrent,
      });
    }

    const prepared = await prepareMemoPayload(client, userId, input, current.created_at);
    const now = new Date();
    await keepVersionBeforeUpdate(client, current, prepared, input.keepVersion);

    await client.query(
      `UPDATE memos
          SET custom_title = $1,
              auto_title = $2,
              content_html = $3,
              content_text = $4,
              revision = revision + 1,
              content_hash = $5,
              external_ai_allowed = COALESCE($6, external_ai_allowed),
              updated_at = $7,
              last_save_id = $8
        WHERE id = $9 AND user_id = $10`,
      [
        prepared.customTitle,
        prepared.autoTitle,
        prepared.contentHtml,
        prepared.contentText,
        prepared.contentHash,
        input.externalAiAllowed ?? null,
        now,
        input.saveId ?? null,
        memoId,
        userId,
      ],
    );

    // Sync tag links
    await client.query(`DELETE FROM memo_tags WHERE memo_id = $1`, [memoId]);
    for (const [tagId, source] of prepared.tagLinks.entries()) {
      await client.query(
        `INSERT INTO memo_tags (memo_id, tag_id, source) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [memoId, tagId, source],
      );
    }

    // Sync attachments (removing from memo does NOT delete the physical attachment record)
    await client.query(`DELETE FROM memo_attachments WHERE memo_id = $1`, [memoId]);
    for (const att of prepared.attachments) {
      await client.query(
        `INSERT INTO memo_attachments (memo_id, attachment_id, sort_order, is_inline)
         VALUES ($1, $2, $3, $4)`,
        [memoId, att.id, att.sortOrder, att.isInline],
      );
    }

    await cleanupEmptyAutoTags(client, userId);
    return (await loadMemoById(client, userId, memoId))!;
  });
}

/** Puts a kept version back as the memo's content. The replaced content is itself kept, and folders stay as they are now. */
export async function restoreMemoVersion(
  pool: pg.Pool,
  userId: string,
  memoId: string,
  versionId: string,
  expectedRevision?: number,
): Promise<MemoDTO | null> {
  const [memo, version] = await Promise.all([
    loadMemoById(pool, userId, memoId),
    loadMemoVersion(pool, userId, memoId, versionId),
  ]);
  if (!memo || !version) return null;
  return updateMemo(pool, userId, memoId, {
    contentHtml: version.contentHtml,
    customTitle: version.customTitle,
    tagIds: memo.tags.map((t) => t.id),
    attachmentIds: version.attachmentIds,
    expectedRevision: expectedRevision ?? memo.revision,
    keepVersion: true,
  });
}

async function prepareMemoPayload(
  client: pg.PoolClient,
  userId: string,
  input: SaveMemoInput,
  createdAt: Date,
) {
  let sanitized = sanitizeMemoHtml(input.contentHtml ?? '');
  const customTitle = input.customTitle?.trim() ? input.customTitle.trim().slice(0, 200) : null;

  // Validate attachments belong to this user (prevents cross-user attachment referencing)
  const inlineIds = extractInlineAttachmentIds(sanitized);
  const inlineSet = new Set(inlineIds);
  const requestedAttIds = [...new Set([...(input.attachmentIds ?? []), ...inlineIds])].filter(isValidUuid);

  const ownedAtts = new Map<string, { id: string; original_filename: string; sha256: string }>();
  if (requestedAttIds.length > 0) {
    const attRes = await client.query<{ id: string; original_filename: string; sha256: string }>(
      `SELECT id, original_filename, sha256 FROM attachments
        WHERE user_id = $1 AND id = ANY($2::uuid[]) AND status = 'ready'`,
      [userId, requestedAttIds],
    );
    for (const r of attRes.rows) {
      ownedAtts.set(r.id, r);
    }
  }

  // Strip any inline <img> referencing unowned/non-existent attachments
  sanitized = filterAllowedAttachmentImages(sanitized, new Set(ownedAtts.keys()));

  const finalAttachments: Array<{ id: string; sortOrder: number; isInline: boolean; sha256: string; filename: string }> = [];
  let sortIdx = 0;
  for (const id of requestedAttIds) {
    const row = ownedAtts.get(id);
    if (!row) continue;
    finalAttachments.push({
      id: row.id,
      sortOrder: sortIdx++,
      isInline: inlineSet.has(id),
      sha256: row.sha256,
      filename: row.original_filename,
    });
  }

  // Reject formatting-only empty memos unless a title or at least one attachment is present
  if (!customTitle && !hasMeaningfulContent(sanitized, finalAttachments.length)) {
    throw Object.assign(new Error('내용이나 첨부파일을 입력해 주세요.'), {
      statusCode: 400,
      code: 'EMPTY_MEMO',
    });
  }

  // Extract tags from body + explicit tagIds + explicit tagPaths
  const bodyExtracted = extractTagsFromHtml(sanitized, { plainText: !input.autosave });
  const allUserTagsRes = await client.query<{ id: string; parent_id: string | null; name: string }>(
    `SELECT id, parent_id, name FROM tags WHERE user_id = $1`,
    [userId],
  );
  const pathMap = buildTagPathMap(
    allUserTagsRes.rows.map((t) => ({ id: t.id, parentId: t.parent_id, name: t.name })),
  );
  const tagById = new Map<string, { id: string; fullPath: string }>();
  const tagByNormPath = new Map<string, { id: string; fullPath: string }>();
  for (const t of allUserTagsRes.rows) {
    const fp = pathMap.get(t.id) ?? t.name;
    tagById.set(t.id, { id: t.id, fullPath: fp });
    tagByNormPath.set(fp.normalize('NFKC').trim().toLowerCase(), { id: t.id, fullPath: fp });
  }

  const tagLinks = new Map<string, MemoTagRef['source']>();
  const linkSource =
    input.source === 'import' ? 'import' : input.source === 'ingest' ? 'ingest' : 'manual';

  // Body tag IDs (only if still owned by user)
  for (const tid of bodyExtracted.tagIds) {
    if (tagById.has(tid)) {
      tagLinks.set(tid, 'body');
    }
  }

  // Body plain-text tag paths (create auto-tags if needed)
  for (const rawPath of bodyExtracted.tagPaths) {
    const parsed = parseTagPath(rawPath);
    if (!parsed.valid) {
      throw Object.assign(new Error(parsed.error ?? `유효하지 않은 태그 경로: ${rawPath}`), {
        statusCode: 400,
      });
    }
    const existing = tagByNormPath.get(parsed.normalizedPath);
    if (existing) {
      tagLinks.set(existing.id, 'body');
    } else {
      const ensured = await ensureTagPath(client, userId, parsed.displayPath, false);
      tagById.set(ensured.id, { id: ensured.id, fullPath: ensured.fullPath });
      tagByNormPath.set(ensured.normalizedPath, { id: ensured.id, fullPath: ensured.fullPath });
      tagLinks.set(ensured.id, 'body');
    }
  }

  // Explicit tag IDs
  for (const tid of input.tagIds ?? []) {
    if (isValidUuid(tid) && tagById.has(tid) && !tagLinks.has(tid)) {
      tagLinks.set(tid, linkSource);
    }
  }

  // Explicit tag paths
  for (const rawPath of input.tagPaths ?? []) {
    const parsed = parseTagPath(rawPath);
    if (!parsed.valid) {
      throw Object.assign(new Error(parsed.error ?? `유효하지 않은 태그 경로: ${rawPath}`), {
        statusCode: 400,
      });
    }
    const existing = tagByNormPath.get(parsed.normalizedPath);
    if (existing) {
      if (!tagLinks.has(existing.id)) tagLinks.set(existing.id, linkSource);
    } else {
      const ensured = await ensureTagPath(client, userId, parsed.displayPath, false);
      tagById.set(ensured.id, { id: ensured.id, fullPath: ensured.fullPath });
      tagByNormPath.set(ensured.normalizedPath, { id: ensured.id, fullPath: ensured.fullPath });
      tagLinks.set(ensured.id, linkSource);
    }
  }

  // Bind hashtag nodes in stored HTML
  sanitized = bindHashtagNodesInHtml(sanitized, tagByNormPath, tagById, { plainText: !input.autosave });

  const plainBeforePromote = extractPlainText(sanitized);
  const autoTitle = deriveAutoTitle(sanitized, plainBeforePromote, finalAttachments[0]?.filename ?? null, createdAt);

  // Promote standalone hashtag-only lines to the top chip bar (inline prose hashtags remain)
  if (!input.autosave) sanitized = stripStandaloneHashtagBlocks(sanitized);
  const plainText = extractPlainText(sanitized);
  const tagPathsForHash = [...tagLinks.keys()]
    .map((id) => tagById.get(id)?.fullPath ?? '')
    .filter(Boolean);

  const canonical = canonicalizeMemoForHash({
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    customTitle,
    contentHtml: sanitized,
    tagPaths: tagPathsForHash,
    attachments: finalAttachments.map((a) => ({
      sha256: a.sha256,
      sortOrder: a.sortOrder,
      isInline: a.isInline,
    })),
  });
  const contentHash = sha256Hex(canonical);

  return {
    customTitle,
    autoTitle,
    contentHtml: sanitized,
    contentText: plainText,
    contentHash,
    tagLinks,
    attachments: finalAttachments,
  };
}

export interface ListMemosQuery {
  scope?: 'all' | 'uncategorized' | 'favorites' | 'recent' | 'trash' | 'tag';
  tagId?: string;
  includeDescendants?: boolean;
  tagIds?: string[];
  tagMode?: 'and' | 'or';
  q?: string;
  hasImage?: boolean;
  hasFile?: boolean;
  hasLink?: boolean;
  favorite?: boolean;
  from?: string;
  to?: string;
  sort?: 'updated_desc' | 'updated_asc' | 'created_desc' | 'created_asc' | 'title_asc';
  cursor?: string;
  limit?: number;
}

export async function listMemos(
  pool: pg.Pool,
  userId: string,
  query: ListMemosQuery,
): Promise<CursorPage<MemoListItemDTO>> {
  const limit = Math.min(Math.max(query.limit ?? 30, 1), 100);
  const params: unknown[] = [userId];
  const where: string[] = ['m.user_id = $1'];
  const p = (val: unknown) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (query.scope === 'trash') {
    where.push('m.trashed_at IS NOT NULL');
  } else {
    where.push('m.trashed_at IS NULL');
  }

  if (query.scope === 'uncategorized') {
    where.push('NOT EXISTS (SELECT 1 FROM memo_tags mt WHERE mt.memo_id = m.id)');
  } else if (query.scope === 'favorites' || query.favorite) {
    where.push('COALESCE(um.is_favorite, false) = true');
  } else if (query.scope === 'recent') {
    where.push('um.last_viewed_at IS NOT NULL');
  } else if (query.scope === 'tag' && query.tagId && isValidUuid(query.tagId)) {
    const includeDesc = query.includeDescendants !== false;
    const ids = includeDesc
      ? await getDescendantTagIds(pool, userId, query.tagId)
      : [query.tagId];
    if (ids.length === 0) {
      return { items: [], nextCursor: null, total: 0 };
    }
    where.push(`EXISTS (SELECT 1 FROM memo_tags mt WHERE mt.memo_id = m.id AND mt.tag_id = ANY(${p(ids)}::uuid[]))`);
  }

  if (query.tagIds && query.tagIds.length > 0) {
    const validIds = query.tagIds.filter(isValidUuid);
    if (validIds.length > 0) {
      if (query.tagMode === 'and') {
        for (const tid of validIds) {
          const ids = query.includeDescendants !== false ? await getDescendantTagIds(pool, userId, tid) : [tid];
          where.push(`EXISTS (SELECT 1 FROM memo_tags mt WHERE mt.memo_id = m.id AND mt.tag_id = ANY(${p(ids)}::uuid[]))`);
        }
      } else {
        const unionIds = new Set<string>();
        for (const tid of validIds) {
          const ids = query.includeDescendants !== false ? await getDescendantTagIds(pool, userId, tid) : [tid];
          ids.forEach((id) => unionIds.add(id));
        }
        where.push(`EXISTS (SELECT 1 FROM memo_tags mt WHERE mt.memo_id = m.id AND mt.tag_id = ANY(${p([...unionIds])}::uuid[]))`);
      }
    }
  }

  if (query.hasImage) {
    where.push(`EXISTS (SELECT 1 FROM memo_attachments ma JOIN attachments a ON a.id = ma.attachment_id WHERE ma.memo_id = m.id AND a.mime_type LIKE 'image/%')`);
  }
  if (query.hasFile) {
    where.push(`EXISTS (SELECT 1 FROM memo_attachments ma JOIN attachments a ON a.id = ma.attachment_id WHERE ma.memo_id = m.id AND a.mime_type NOT LIKE 'image/%')`);
  }
  if (query.hasLink) {
    where.push(`(m.content_html ILIKE '%href="http%' OR m.content_text ~* 'https?://')`);
  }
  if (query.from) {
    where.push(`m.created_at >= ${p(new Date(query.from))}`);
  }
  if (query.to) {
    where.push(`m.created_at <= ${p(new Date(query.to))}`);
  }

  if (query.q && query.q.trim()) {
    const terms = query.q.trim().split(/\s+/).filter(Boolean).slice(0, 8);
    for (const term of terms) {
      const escaped = term.replace(/[%_\\]/g, '\\$&');
      const like = p(`%${escaped}%`);
      where.push(`(
        m.auto_title ILIKE ${like} ESCAPE '\\'
        OR COALESCE(m.custom_title, '') ILIKE ${like} ESCAPE '\\'
        OR m.content_text ILIKE ${like} ESCAPE '\\'
        OR m.content_html ILIKE ${like} ESCAPE '\\'
        OR EXISTS (
          SELECT 1 FROM memo_tags mt JOIN tags t ON t.id = mt.tag_id
           WHERE mt.memo_id = m.id AND t.name ILIKE ${like} ESCAPE '\\'
        )
        OR EXISTS (
          SELECT 1 FROM memo_attachments ma JOIN attachments a ON a.id = ma.attachment_id
           WHERE ma.memo_id = m.id AND a.original_filename ILIKE ${like} ESCAPE '\\'
        )
        OR EXISTS (
          SELECT 1 FROM memo_ocr_results o
           WHERE o.memo_id = m.id AND o.status = 'completed' AND o.extracted_text ILIKE ${like} ESCAPE '\\'
        )
      )`);
    }
  }

  const baseFrom = `
    FROM memos m
    LEFT JOIN memo_user_meta um ON um.memo_id = m.id AND um.user_id = $1
  `;
  const whereSql = `WHERE ${where.join(' AND ')}`;

  const countRes = await pool.query<{ total: string }>(`SELECT count(DISTINCT m.id)::text AS total ${baseFrom} ${whereSql}`, params);
  const total = Number(countRes.rows[0]?.total ?? '0');

  const sort = query.scope === 'recent' ? 'recent_desc' : query.sort ?? 'updated_desc';
  let orderSql = 'm.updated_at DESC, m.id DESC';
  if (sort === 'updated_asc') orderSql = 'm.updated_at ASC, m.id ASC';
  else if (sort === 'created_desc') orderSql = 'm.created_at DESC, m.id DESC';
  else if (sort === 'created_asc') orderSql = 'm.created_at ASC, m.id ASC';
  else if (sort === 'title_asc') orderSql = 'COALESCE(NULLIF(m.custom_title, \'\'), m.auto_title) ASC, m.id ASC';
  else if (sort === 'recent_desc') orderSql = 'um.last_viewed_at DESC, m.id DESC';

  // Cursor pagination (encoded offset or keyset; keyset for updated_desc/created_desc, offset fallback for title/recent)
  let offset = 0;
  if (query.cursor) {
    try {
      const decoded = JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8')) as { o?: number };
      if (typeof decoded.o === 'number' && decoded.o >= 0) offset = decoded.o;
    } catch {
      offset = 0;
    }
  }

  const listParams = [...params, limit + 1, offset];
  const rowsRes = await pool.query<MemoRow>(
    `SELECT m.*, COALESCE(um.is_favorite, false) AS is_favorite, um.last_viewed_at
       ${baseFrom}
       ${whereSql}
       ORDER BY ${orderSql}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    listParams,
  );

  const hasMore = rowsRes.rows.length > limit;
  const pageRows = hasMore ? rowsRes.rows.slice(0, limit) : rowsRes.rows;
  const memoIds = pageRows.map((r) => r.id);

  const allTagsRes = await pool.query<{ id: string; parent_id: string | null; name: string }>(
    `SELECT id, parent_id, name FROM tags WHERE user_id = $1`,
    [userId],
  );
  const pathMap = buildTagPathMap(
    allTagsRes.rows.map((t) => ({ id: t.id, parentId: t.parent_id, name: t.name })),
  );

  const tagsByMemo = new Map<string, MemoTagRef[]>();
  const attsByMemo = new Map<string, Array<{ id: string; mime_type: string; sort_order: number }>>();

  if (memoIds.length > 0) {
    const mtRes = await pool.query<{ memo_id: string; tag_id: string; name: string; source: MemoTagRef['source'] }>(
      `SELECT mt.memo_id, mt.tag_id, t.name, mt.source
         FROM memo_tags mt
         JOIN tags t ON t.id = mt.tag_id
        WHERE mt.memo_id = ANY($1::uuid[]) AND t.user_id = $2
        ORDER BY t.name ASC`,
      [memoIds, userId],
    );
    for (const r of mtRes.rows) {
      const arr = tagsByMemo.get(r.memo_id) ?? [];
      arr.push({ id: r.tag_id, name: r.name, fullPath: pathMap.get(r.tag_id) ?? r.name, source: r.source });
      tagsByMemo.set(r.memo_id, arr);
    }

    const maRes = await pool.query<{ memo_id: string; id: string; mime_type: string; sort_order: number }>(
      `SELECT ma.memo_id, a.id, a.mime_type, ma.sort_order
         FROM memo_attachments ma
         JOIN attachments a ON a.id = ma.attachment_id
        WHERE ma.memo_id = ANY($1::uuid[]) AND a.user_id = $2 AND a.status = 'ready'
        ORDER BY ma.sort_order ASC, a.created_at ASC`,
      [memoIds, userId],
    );
    for (const r of maRes.rows) {
      const arr = attsByMemo.get(r.memo_id) ?? [];
      arr.push(r);
      attsByMemo.set(r.memo_id, arr);
    }
  }

  const items: MemoListItemDTO[] = pageRows.map((r) => {
    const atts = attsByMemo.get(r.id) ?? [];
    const images = atts.filter((a) => isImageMime(a.mime_type));
    const cover = images[0] ?? null;
    const title = r.custom_title?.trim() || r.auto_title;
    const snippet = buildMemoSnippet(r.content_text, title);
    return {
      id: r.id,
      title,
      customTitle: r.custom_title,
      autoTitle: r.auto_title,
      snippet,
      revision: r.revision,
      isFavorite: Boolean(r.is_favorite),
      tags: tagsByMemo.get(r.id) ?? [],
      attachmentCount: atts.length,
      imageCount: images.length,
      coverAttachmentId: cover?.id ?? null,
      coverUrl: cover ? `/api/v1/attachments/${cover.id}/content` : null,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
      trashedAt: r.trashed_at ? r.trashed_at.toISOString() : null,
    };
  });

  const nextCursor = hasMore
    ? Buffer.from(JSON.stringify({ o: offset + limit })).toString('base64url')
    : null;

  return { items, nextCursor, total };
}

export async function getSidebarCounts(pool: pg.Pool, userId: string): Promise<SidebarCountsDTO> {
  const res = await pool.query<{
    all_cnt: string;
    uncat_cnt: string;
    fav_cnt: string;
    recent_cnt: string;
    trash_cnt: string;
  }>(
    `SELECT
       count(*) FILTER (WHERE m.trashed_at IS NULL)::text AS all_cnt,
       count(*) FILTER (WHERE m.trashed_at IS NULL AND NOT EXISTS (SELECT 1 FROM memo_tags mt WHERE mt.memo_id = m.id))::text AS uncat_cnt,
       count(*) FILTER (WHERE m.trashed_at IS NULL AND COALESCE(um.is_favorite, false) = true)::text AS fav_cnt,
       count(*) FILTER (WHERE m.trashed_at IS NULL AND um.last_viewed_at IS NOT NULL)::text AS recent_cnt,
       count(*) FILTER (WHERE m.trashed_at IS NOT NULL)::text AS trash_cnt
     FROM memos m
     LEFT JOIN memo_user_meta um ON um.memo_id = m.id AND um.user_id = $1
     WHERE m.user_id = $1`,
    [userId],
  );
  const r = res.rows[0];
  return {
    all: Number(r?.all_cnt ?? '0'),
    uncategorized: Number(r?.uncat_cnt ?? '0'),
    favorites: Number(r?.fav_cnt ?? '0'),
    recent: Number(r?.recent_cnt ?? '0'),
    trash: Number(r?.trash_cnt ?? '0'),
  };
}

export async function setMemoFavorite(
  pool: pg.Pool,
  userId: string,
  memoId: string,
  isFavorite: boolean,
): Promise<boolean> {
  const check = await pool.query(`SELECT 1 FROM memos WHERE id = $1 AND user_id = $2`, [memoId, userId]);
  if (check.rowCount === 0) return false;
  await pool.query(
    `INSERT INTO memo_user_meta (user_id, memo_id, is_favorite)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, memo_id) DO UPDATE SET is_favorite = $3`,
    [userId, memoId, isFavorite],
  );
  return true;
}

export async function touchMemoViewed(pool: pg.Pool, userId: string, memoId: string): Promise<void> {
  await pool.query(
    `INSERT INTO memo_user_meta (user_id, memo_id, last_viewed_at)
     VALUES ($1, $2, now())
     ON CONFLICT (user_id, memo_id) DO UPDATE SET last_viewed_at = now()`,
    [userId, memoId],
  );
}

export async function trashMemo(pool: pg.Pool, userId: string, memoId: string): Promise<boolean> {
  const res = await pool.query(
    `UPDATE memos SET trashed_at = now(), updated_at = now() WHERE id = $1 AND user_id = $2 AND trashed_at IS NULL`,
    [memoId, userId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function restoreMemo(pool: pg.Pool, userId: string, memoId: string): Promise<boolean> {
  const res = await pool.query(
    `UPDATE memos SET trashed_at = NULL, updated_at = now() WHERE id = $1 AND user_id = $2 AND trashed_at IS NOT NULL`,
    [memoId, userId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function deleteMemoPermanently(pool: pg.Pool, userId: string, memoId: string): Promise<boolean> {
  const res = await pool.query(`DELETE FROM memos WHERE id = $1 AND user_id = $2`, [memoId, userId]);
  if ((res.rowCount ?? 0) > 0) {
    await cleanupEmptyAutoTags(pool, userId);
    return true;
  }
  return false;
}

async function recomputeMemoHtmlAndHashesForTagChanges(
  client: pg.PoolClient,
  userId: string,
  memoIds: string[],
  removedTagIds: string[],
  replacementTag: { id: string; fullPath: string } | null,
): Promise<void> {
  if (memoIds.length === 0) return;

  const memosRes = await client.query<{
    id: string;
    custom_title: string | null;
    content_html: string;
    content_text: string;
    schema_version: number;
  }>(
    `SELECT id, custom_title, content_html, content_text, schema_version
       FROM memos
      WHERE user_id = $1 AND id = ANY($2::uuid[])`,
    [userId, memoIds],
  );
  if (memosRes.rows.length === 0) return;

  const allTagsRes = await client.query<{ id: string; parent_id: string | null; name: string }>(
    `SELECT id, parent_id, name FROM tags WHERE user_id = $1`,
    [userId],
  );
  const pathMap = buildTagPathMap(
    allTagsRes.rows.map((t) => ({ id: t.id, parentId: t.parent_id, name: t.name })),
  );

  const mtRes = await client.query<{ memo_id: string; tag_id: string }>(
    `SELECT memo_id, tag_id FROM memo_tags WHERE memo_id = ANY($1::uuid[])`,
    [memoIds],
  );
  const memoTagIds = new Map<string, string[]>();
  for (const r of mtRes.rows) {
    const arr = memoTagIds.get(r.memo_id) ?? [];
    arr.push(r.tag_id);
    memoTagIds.set(r.memo_id, arr);
  }

  const maRes = await client.query<{
    memo_id: string;
    sha256: string;
    sort_order: number;
    is_inline: boolean;
  }>(
    `SELECT ma.memo_id, a.sha256, ma.sort_order, ma.is_inline
       FROM memo_attachments ma
       JOIN attachments a ON a.id = ma.attachment_id
      WHERE ma.memo_id = ANY($1::uuid[]) AND a.user_id = $2 AND a.status = 'ready'
      ORDER BY ma.sort_order ASC, a.created_at ASC`,
    [memoIds, userId],
  );
  const memoAtts = new Map<
    string,
    Array<{ sha256: string; sortOrder: number; isInline: boolean }>
  >();
  for (const r of maRes.rows) {
    const arr = memoAtts.get(r.memo_id) ?? [];
    arr.push({ sha256: r.sha256, sortOrder: r.sort_order, isInline: r.is_inline });
    memoAtts.set(r.memo_id, arr);
  }

  for (const m of memosRes.rows) {
    let html = m.content_html;
    for (const oldTagId of removedTagIds) {
      if (replacementTag) {
        html = replaceHashtagIdInHtml(html, oldTagId, replacementTag.id, replacementTag.fullPath);
      } else {
        html = updateHashtagInHtml(html, oldTagId, null);
      }
    }
    const text = html !== m.content_html ? extractPlainText(html) : m.content_text;
    const tagPaths = (memoTagIds.get(m.id) ?? [])
      .map((tid) => pathMap.get(tid) ?? '')
      .filter(Boolean);
    const canonical = canonicalizeMemoForHash({
      schemaVersion: m.schema_version || DOCUMENT_SCHEMA_VERSION,
      customTitle: m.custom_title,
      contentHtml: html,
      tagPaths,
      attachments: memoAtts.get(m.id) ?? [],
    });
    const contentHash = sha256Hex(canonical);

    await client.query(
      `UPDATE memos
          SET content_html = $1,
              content_text = $2,
              content_hash = $3,
              revision = revision + 1,
              updated_at = now()
        WHERE id = $4 AND user_id = $5`,
      [html, text, contentHash, m.id, userId],
    );
  }
}

export interface BulkFolderChangeInput {
  source:
    | { type: 'tag'; tagId: string; includeDescendants?: boolean }
    | { type: 'uncategorized' }
    | { type: 'memos'; memoIds: string[]; fromTagId?: string; includeDescendants?: boolean };
  target:
    | { type: 'tag'; tagId: string }
    | { type: 'path'; tagPath: string; registerPreset?: boolean }
    | { type: 'none' };
  includeTrashed?: boolean;
}

export interface BulkFolderChangeResult {
  affected: number;
  deletedAutoFolderCount: number;
  targetTag: { id: string; fullPath: string } | null;
}

async function executeBulkFolderChangeInTx(
  client: pg.PoolClient,
  userId: string,
  input: BulkFolderChangeInput,
): Promise<BulkFolderChangeResult> {
  const flatBefore = await listUserTagsFlat(client, userId);
  const byIdBefore = new Map(flatBefore.map((t) => [t.id, t]));
  const parentIds = new Set<string>();
  for (const t of flatBefore) {
    if (t.parentId) parentIds.add(t.parentId);
  }
  const folderTagIdSet = new Set<string>();
  for (const t of flatBefore) {
    if (Boolean(t.isRegistered) || t.isManual || t.fullPath.includes('/') || parentIds.has(t.id)) {
      folderTagIdSet.add(t.id);
    }
  }

  let targetTag: { id: string; fullPath: string } | null = null;
  if (input.target.type === 'tag') {
    const found = byIdBefore.get(input.target.tagId);
    if (!found) {
      throw Object.assign(new Error('대상 폴더를 찾을 수 없습니다.'), { statusCode: 404 });
    }
    targetTag = { id: found.id, fullPath: found.fullPath };
  } else if (input.target.type === 'path') {
    const ensured = await ensureTagPath(
      client,
      userId,
      input.target.tagPath,
      Boolean(input.target.registerPreset),
    );
    targetTag = { id: ensured.id, fullPath: ensured.fullPath };
  }

  const includeTrashed = Boolean(input.includeTrashed);
  let targetMemoIds: string[] = [];
  let removeTagIds: string[] = [];

  if (input.source.type === 'tag') {
    if (!byIdBefore.has(input.source.tagId)) {
      throw Object.assign(new Error('변경 전 폴더를 찾을 수 없습니다.'), { statusCode: 404 });
    }
    const includeDesc = input.source.includeDescendants !== false;
    const srcTagIds = includeDesc
      ? await getDescendantTagIds(client, userId, input.source.tagId)
      : [input.source.tagId];
    removeTagIds = srcTagIds.filter((id) => id !== targetTag?.id);

    if (targetTag && input.source.tagId === targetTag.id && removeTagIds.length === 0) {
      throw Object.assign(new Error('변경 전 폴더와 변경 후 폴더가 같습니다.'), {
        statusCode: 400,
      });
    }
    const queryTagIds = removeTagIds.length > 0 ? removeTagIds : srcTagIds;
    if (queryTagIds.length === 0) {
      return { affected: 0, deletedAutoFolderCount: 0, targetTag };
    }
    const memosRes = await client.query<{ id: string }>(
      `SELECT DISTINCT m.id
         FROM memos m
         JOIN memo_tags mt ON mt.memo_id = m.id
        WHERE m.user_id = $1
          AND ($2::boolean OR m.trashed_at IS NULL)
          AND mt.tag_id = ANY($3::uuid[])`,
      [userId, includeTrashed, queryTagIds],
    );
    targetMemoIds = memosRes.rows.map((r) => r.id);
  } else if (input.source.type === 'uncategorized') {
    if (!targetTag) {
      return { affected: 0, deletedAutoFolderCount: 0, targetTag: null };
    }
    const memosRes = await client.query<{ id: string }>(
      `SELECT m.id
         FROM memos m
        WHERE m.user_id = $1
          AND ($2::boolean OR m.trashed_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM memo_tags mt WHERE mt.memo_id = m.id)`,
      [userId, includeTrashed],
    );
    targetMemoIds = memosRes.rows.map((r) => r.id);
  } else {
    const validIds = input.source.memoIds.filter(isValidUuid);
    if (validIds.length === 0) {
      return { affected: 0, deletedAutoFolderCount: 0, targetTag };
    }
    const ownedRes = await client.query<{ id: string }>(
      `SELECT id FROM memos WHERE user_id = $1 AND id = ANY($2::uuid[])`,
      [userId, validIds],
    );
    targetMemoIds = ownedRes.rows.map((r) => r.id);
    if (input.source.fromTagId && isValidUuid(input.source.fromTagId)) {
      if (!byIdBefore.has(input.source.fromTagId)) {
        throw Object.assign(new Error('변경 전 폴더를 찾을 수 없습니다.'), { statusCode: 404 });
      }
      const includeDesc = input.source.includeDescendants !== false;
      const srcTagIds = includeDesc
        ? await getDescendantTagIds(client, userId, input.source.fromTagId)
        : [input.source.fromTagId];
      removeTagIds = srcTagIds.filter((id) => id !== targetTag?.id);
    } else {
      removeTagIds = [...folderTagIdSet].filter((id) => id !== targetTag?.id);
    }
  }

  if (targetMemoIds.length === 0) {
    return { affected: 0, deletedAutoFolderCount: 0, targetTag };
  }

  if (targetTag) {
    await client.query(
      `INSERT INTO memo_tags (memo_id, tag_id, source)
       SELECT unnest($1::uuid[]), $2::uuid, 'folder'
       ON CONFLICT (memo_id, tag_id) DO NOTHING`,
      [targetMemoIds, targetTag.id],
    );
  }

  if (removeTagIds.length > 0) {
    await client.query(
      `DELETE FROM memo_tags
        WHERE memo_id = ANY($1::uuid[])
          AND tag_id = ANY($2::uuid[])`,
      [targetMemoIds, removeTagIds],
    );
  }

  await recomputeMemoHtmlAndHashesForTagChanges(
    client,
    userId,
    targetMemoIds,
    removeTagIds,
    targetTag,
  );
  const deletedAutoFolderCount = await cleanupEmptyAutoTags(client, userId);

  return {
    affected: targetMemoIds.length,
    deletedAutoFolderCount,
    targetTag,
  };
}

export async function bulkChangeMemoFolders(
  pool: pg.Pool,
  userId: string,
  input: BulkFolderChangeInput,
): Promise<BulkFolderChangeResult> {
  return withTransaction(pool, (client) => executeBulkFolderChangeInTx(client, userId, input));
}

export async function bulkMemoAction(
  pool: pg.Pool,
  userId: string,
  input: {
    memoIds: string[];
    action:
      | 'trash'
      | 'restore'
      | 'delete'
      | 'add_tag'
      | 'remove_tag'
      | 'move_tag'
      | 'replace_folder'
      | 'favorite'
      | 'unfavorite';
    tagId?: string | null;
    tagPath?: string;
    fromTagId?: string;
    includeDescendants?: boolean;
  },
): Promise<{ affected: number; deletedAutoFolderCount?: number }> {
  const ids = input.memoIds.filter(isValidUuid);
  if (ids.length === 0) return { affected: 0 };

  return withTransaction(pool, async (client) => {
    const ownedRes = await client.query<{ id: string }>(
      `SELECT id FROM memos WHERE user_id = $1 AND id = ANY($2::uuid[])`,
      [userId, ids],
    );
    const ownedIds = ownedRes.rows.map((r) => r.id);
    if (ownedIds.length === 0) return { affected: 0 };

    switch (input.action) {
      case 'trash': {
        const r = await client.query(
          `UPDATE memos SET trashed_at = now(), updated_at = now() WHERE user_id = $1 AND id = ANY($2::uuid[])`,
          [userId, ownedIds],
        );
        return { affected: r.rowCount ?? 0 };
      }
      case 'restore': {
        const r = await client.query(
          `UPDATE memos SET trashed_at = NULL, updated_at = now() WHERE user_id = $1 AND id = ANY($2::uuid[])`,
          [userId, ownedIds],
        );
        return { affected: r.rowCount ?? 0 };
      }
      case 'delete': {
        const r = await client.query(`DELETE FROM memos WHERE user_id = $1 AND id = ANY($2::uuid[])`, [
          userId,
          ownedIds,
        ]);
        await cleanupEmptyAutoTags(client, userId);
        return { affected: r.rowCount ?? 0 };
      }
      case 'favorite':
      case 'unfavorite': {
        const fav = input.action === 'favorite';
        for (const mid of ownedIds) {
          await client.query(
            `INSERT INTO memo_user_meta (user_id, memo_id, is_favorite) VALUES ($1, $2, $3)
             ON CONFLICT (user_id, memo_id) DO UPDATE SET is_favorite = $3`,
            [userId, mid, fav],
          );
        }
        return { affected: ownedIds.length };
      }
      case 'add_tag': {
        if (!input.tagId || !isValidUuid(input.tagId)) return { affected: 0 };
        const tCheck = await client.query(`SELECT 1 FROM tags WHERE id = $1 AND user_id = $2`, [input.tagId, userId]);
        if (tCheck.rowCount === 0) throw Object.assign(new Error('폴더를 찾을 수 없습니다.'), { statusCode: 404 });
        for (const mid of ownedIds) {
          await client.query(
            `INSERT INTO memo_tags (memo_id, tag_id, source) VALUES ($1, $2, 'folder') ON CONFLICT DO NOTHING`,
            [mid, input.tagId],
          );
        }
        await recomputeMemoHtmlAndHashesForTagChanges(client, userId, ownedIds, [], null);
        return { affected: ownedIds.length };
      }
      case 'remove_tag': {
        if (!input.tagId || !isValidUuid(input.tagId)) return { affected: 0 };
        await client.query(`DELETE FROM memo_tags WHERE memo_id = ANY($1::uuid[]) AND tag_id = $2`, [
          ownedIds,
          input.tagId,
        ]);
        await recomputeMemoHtmlAndHashesForTagChanges(client, userId, ownedIds, [input.tagId], null);
        const deletedAutoFolderCount = await cleanupEmptyAutoTags(client, userId);
        return { affected: ownedIds.length, deletedAutoFolderCount };
      }
      case 'move_tag': {
        if (!input.tagId || !isValidUuid(input.tagId)) return { affected: 0 };
        const flat = await listUserTagsFlat(client, userId);
        const targetInfo = flat.find((t) => t.id === input.tagId);
        if (!targetInfo) throw Object.assign(new Error('대상 폴더를 찾을 수 없습니다.'), { statusCode: 404 });
        for (const mid of ownedIds) {
          await client.query(
            `INSERT INTO memo_tags (memo_id, tag_id, source) VALUES ($1, $2, 'folder') ON CONFLICT DO NOTHING`,
            [mid, input.tagId],
          );
        }
        const removedIds: string[] = [];
        if (input.fromTagId && isValidUuid(input.fromTagId) && input.fromTagId !== input.tagId) {
          await client.query(`DELETE FROM memo_tags WHERE memo_id = ANY($1::uuid[]) AND tag_id = $2`, [
            ownedIds,
            input.fromTagId,
          ]);
          removedIds.push(input.fromTagId);
        }
        await recomputeMemoHtmlAndHashesForTagChanges(
          client,
          userId,
          ownedIds,
          removedIds,
          { id: targetInfo.id, fullPath: targetInfo.fullPath },
        );
        const deletedAutoFolderCount = await cleanupEmptyAutoTags(client, userId);
        return { affected: ownedIds.length, deletedAutoFolderCount };
      }
      case 'replace_folder': {
        const target: BulkFolderChangeInput['target'] = input.tagPath?.trim()
          ? { type: 'path', tagPath: input.tagPath.trim() }
          : input.tagId && isValidUuid(input.tagId)
            ? { type: 'tag', tagId: input.tagId }
            : { type: 'none' };
        const res = await executeBulkFolderChangeInTx(client, userId, {
          source: {
            type: 'memos',
            memoIds: ownedIds,
            fromTagId: input.fromTagId,
            includeDescendants: input.includeDescendants,
          },
          target,
        });
        return { affected: res.affected, deletedAutoFolderCount: res.deletedAutoFolderCount };
      }
    }
  });
}

export async function addOrMoveMemoTag(
  pool: pg.Pool,
  userId: string,
  memoId: string,
  tagId: string,
  opts: { mode?: 'add' | 'move'; fromTagId?: string } = {},
): Promise<MemoDTO | null> {
  await bulkMemoAction(pool, userId, {
    memoIds: [memoId],
    action: opts.mode === 'move' ? 'move_tag' : 'add_tag',
    tagId,
    fromTagId: opts.fromTagId,
  });
  return loadMemoById(pool, userId, memoId);
}
