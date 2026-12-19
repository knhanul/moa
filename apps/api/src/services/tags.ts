import type pg from 'pg';
import {
  buildTagPathMap,
  buildTagTree,
  getSubtreeHeight,
  getTagDepth,
  isDescendantTag,
  MAX_TAG_DEPTH,
  normalizeTagSegment,
  parseBatchTagPaths,
  parseTagPath,
  type TagNode,
  type TagRecord,
} from '@nuni-moa/core';
import { withTransaction } from '../db/pool.js';
import { replaceHashtagIdInHtml, updateHashtagInHtml } from '../security/sanitize.js';

type Queryable = pg.Pool | pg.PoolClient;

interface TagRow {
  id: string;
  user_id: string;
  parent_id: string | null;
  name: string;
  normalized_name: string;
  is_manual: boolean;
  is_favorite: boolean;
  sort_order: number;
  created_at: Date;
  updated_at: Date;
}

export async function listUserTagsFlat(db: Queryable, userId: string): Promise<TagRecord[]> {
  const res = await db.query<TagRow>(
    `SELECT id, user_id, parent_id, name, normalized_name, is_manual, is_favorite, sort_order, created_at, updated_at
       FROM tags
      WHERE user_id = $1
      ORDER BY sort_order ASC, name ASC`,
    [userId],
  );
  const pathMap = buildTagPathMap(
    res.rows.map((r) => ({ id: r.id, parentId: r.parent_id, name: r.name })),
  );

  // Deduplicated memo counts (direct and inclusive of descendants) excluding trashed memos
  const countsRes = await db.query<{ tag_id: string; memo_id: string }>(
    `SELECT mt.tag_id, mt.memo_id
       FROM memo_tags mt
       JOIN memos m ON m.id = mt.memo_id
      WHERE m.user_id = $1 AND m.trashed_at IS NULL`,
    [userId],
  );

  const directSets = new Map<string, Set<string>>();
  for (const row of countsRes.rows) {
    let s = directSets.get(row.tag_id);
    if (!s) {
      s = new Set();
      directSets.set(row.tag_id, s);
    }
    s.add(row.memo_id);
  }

  const childrenMap = new Map<string, string[]>();
  for (const r of res.rows) {
    if (r.parent_id) {
      const arr = childrenMap.get(r.parent_id) ?? [];
      arr.push(r.id);
      childrenMap.set(r.parent_id, arr);
    }
  }

  const subtreeMemoCache = new Map<string, Set<string>>();
  function getSubtreeMemos(tagId: string): Set<string> {
    const cached = subtreeMemoCache.get(tagId);
    if (cached) return cached;
    const set = new Set<string>(directSets.get(tagId) ?? []);
    for (const childId of childrenMap.get(tagId) ?? []) {
      for (const mId of getSubtreeMemos(childId)) {
        set.add(mId);
      }
    }
    subtreeMemoCache.set(tagId, set);
    return set;
  }

  const byIdRaw = new Map(res.rows.map((r) => [r.id, r]));
  const registeredSubtreeCache = new Map<string, boolean>();
  function getIsRegisteredSubtree(tagId: string, visiting = new Set<string>()): boolean {
    const cached = registeredSubtreeCache.get(tagId);
    if (cached !== undefined) return cached;
    if (visiting.has(tagId)) return false;
    visiting.add(tagId);
    const row = byIdRaw.get(tagId);
    let registered = Boolean(row?.is_manual);
    if (!registered) {
      for (const childId of childrenMap.get(tagId) ?? []) {
        if (getIsRegisteredSubtree(childId, visiting)) {
          registered = true;
          break;
        }
      }
    }
    registeredSubtreeCache.set(tagId, registered);
    return registered;
  }

  return res.rows.map((r) => ({
    id: r.id,
    parentId: r.parent_id,
    name: r.name,
    normalizedName: r.normalized_name,
    isManual: r.is_manual,
    isRegistered: getIsRegisteredSubtree(r.id),
    isFavorite: r.is_favorite,
    sortOrder: r.sort_order,
    fullPath: pathMap.get(r.id) ?? r.name,
    directMemoCount: directSets.get(r.id)?.size ?? 0,
    memoCount: getSubtreeMemos(r.id).size,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));
}

export async function listUserTagTree(
  db: Queryable,
  userId: string,
  includeEmptyAuto = false,
): Promise<{ flat: TagRecord[]; tree: TagNode[] }> {
  const flat = await listUserTagsFlat(db, userId);
  if (includeEmptyAuto) {
    return { flat, tree: buildTagTree(flat) };
  }
  const keptList = flat.filter((t) => Boolean(t.isRegistered) || (t.memoCount ?? 0) > 0);
  return { flat: keptList, tree: buildTagTree(keptList) };
}

/**
 * Ensures all segments of a tag path exist for the user (up to 8 levels).
 * Returns the leaf tag record and fullPath.
 */
export async function ensureTagPath(
  client: Queryable,
  userId: string,
  rawPath: string,
  isManual: boolean,
): Promise<{ id: string; fullPath: string; normalizedPath: string }> {
  const parsed = parseTagPath(rawPath);
  if (!parsed.valid) {
    throw Object.assign(new Error(parsed.error ?? '유효하지 않은 태그 경로입니다.'), {
      statusCode: 400,
      code: 'INVALID_TAG_PATH',
    });
  }

  let parentId: string | null = null;
  let lastId = '';
  const displayParts: string[] = [];

  for (let i = 0; i < parsed.segments.length; i++) {
    const seg = parsed.segments[i]!;
    const norm = parsed.normalizedSegments[i]!;
    const isLeaf = i === parsed.segments.length - 1;

    const existing: pg.QueryResult<{ id: string; name: string; is_manual: boolean }> =
      await client.query(
        parentId === null
          ? `SELECT id, name, is_manual FROM tags WHERE user_id = $1 AND parent_id IS NULL AND normalized_name = $2`
          : `SELECT id, name, is_manual FROM tags WHERE user_id = $1 AND parent_id = $2 AND normalized_name = $3`,
        parentId === null ? [userId, norm] : [userId, parentId, norm],
      );

    if (existing.rows[0]) {
      const row = existing.rows[0];
      lastId = row.id;
      parentId = row.id;
      displayParts.push(row.name);
      if (isLeaf && isManual && !row.is_manual) {
        await client.query(`UPDATE tags SET is_manual = true, updated_at = now() WHERE id = $1`, [row.id]);
      }
    } else {
      const inserted: pg.QueryResult<{ id: string; name: string }> = await client.query(
        `INSERT INTO tags (user_id, parent_id, name, normalized_name, is_manual)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), normalized_name)
         DO UPDATE SET is_manual = tags.is_manual OR EXCLUDED.is_manual, updated_at = now()
         RETURNING id, name`,
        [userId, parentId, seg, norm, isLeaf && isManual],
      );
      const row = inserted.rows[0]!;
      lastId = row.id;
      parentId = row.id;
      displayParts.push(row.name);
    }
  }

  return {
    id: lastId,
    fullPath: displayParts.join('/'),
    normalizedPath: parsed.normalizedPath,
  };
}

export async function getDescendantTagIds(db: Queryable, userId: string, rootTagId: string): Promise<string[]> {
  const res = await db.query<{ id: string }>(
    `WITH RECURSIVE sub AS (
       SELECT id FROM tags WHERE id = $1 AND user_id = $2
       UNION ALL
       SELECT t.id FROM tags t JOIN sub s ON t.parent_id = s.id WHERE t.user_id = $2
     )
     SELECT id FROM sub`,
    [rootTagId, userId],
  );
  return res.rows.map((r) => r.id);
}

export async function searchUserTags(
  db: Queryable,
  userId: string,
  query: string,
  limit = 20,
): Promise<Array<{ id: string; name: string; fullPath: string; isFavorite: boolean; isRecent: boolean }>> {
  const { flat } = await listUserTagTree(db, userId, false);
  const q = query.trim().replace(/^#+/, '').normalize('NFKC').toLowerCase();

  // Recent tag IDs from most recently created memo_tags
  const recentRes = await db.query<{ tag_id: string }>(
    `SELECT mt.tag_id
       FROM memo_tags mt
       JOIN memos m ON m.id = mt.memo_id
      WHERE m.user_id = $1 AND m.trashed_at IS NULL
      ORDER BY mt.created_at DESC
      LIMIT 30`,
    [userId],
  );
  const recentOrder = new Map<string, number>();
  recentRes.rows.forEach((r, idx) => {
    if (!recentOrder.has(r.tag_id)) recentOrder.set(r.tag_id, idx);
  });

  const scored = flat
    .filter((t) => {
      if (!q) return true;
      return (
        t.normalizedName.includes(q) ||
        t.fullPath.normalize('NFKC').toLowerCase().includes(q)
      );
    })
    .map((t) => {
      let score = 0;
      if (q) {
        if (t.normalizedName === q) score += 100;
        else if (t.normalizedName.startsWith(q)) score += 60;
        else if (t.fullPath.normalize('NFKC').toLowerCase().startsWith(q)) score += 40;
        else score += 10;
      }
      if (t.isFavorite) score += 20;
      const rIdx = recentOrder.get(t.id);
      if (rIdx !== undefined) score += Math.max(1, 15 - rIdx);
      return { tag: t, score, isRecent: rIdx !== undefined };
    })
    .sort((a, b) => b.score - a.score || a.tag.fullPath.localeCompare(b.tag.fullPath, 'ko'))
    .slice(0, limit);

  return scored.map(({ tag, isRecent }) => ({
    id: tag.id,
    name: tag.name,
    fullPath: tag.fullPath,
    isFavorite: tag.isFavorite,
    isRecent,
  }));
}

async function syncHashtagDisplayForSubtree(client: pg.PoolClient, userId: string, rootTagId: string) {
  const flat = await listUserTagsFlat(client, userId);
  const byId = new Map(flat.map((t) => [t.id, t]));
  const descIds = await getDescendantTagIds(client, userId, rootTagId);
  if (descIds.length === 0) return;

  const memosRes = await client.query<{ id: string; content_html: string }>(
    `SELECT DISTINCT m.id, m.content_html
       FROM memos m
       JOIN memo_tags mt ON mt.memo_id = m.id
      WHERE m.user_id = $1 AND mt.tag_id = ANY($2::uuid[])`,
    [userId, descIds],
  );

  for (const m of memosRes.rows) {
    let html = m.content_html;
    for (const tid of descIds) {
      const info = byId.get(tid);
      if (info) {
        html = updateHashtagInHtml(html, tid, info.fullPath);
      }
    }
    if (html !== m.content_html) {
      await client.query(`UPDATE memos SET content_html = $1 WHERE id = $2`, [html, m.id]);
    }
  }
}

export async function createManualTag(
  pool: pg.Pool,
  userId: string,
  input: { name?: string; path?: string; parentId?: string | null },
): Promise<TagRecord> {
  return withTransaction(pool, async (client) => {
    if (input.path && input.path.trim()) {
      const ensured = await ensureTagPath(client, userId, input.path, true);
      const flat = await listUserTagsFlat(client, userId);
      return flat.find((t) => t.id === ensured.id)!;
    }

    const rawName = (input.name ?? '').trim();
    const parsed = parseTagPath(rawName);
    if (!parsed.valid) {
      throw Object.assign(new Error(parsed.error ?? '유효하지 않은 태그 이름입니다.'), { statusCode: 400 });
    }

    let fullPath = parsed.displayPath;
    if (input.parentId) {
      const flat = await listUserTagsFlat(client, userId);
      const parent = flat.find((t) => t.id === input.parentId);
      if (!parent) {
        throw Object.assign(new Error('상위 폴더를 찾을 수 없습니다.'), { statusCode: 404 });
      }
      fullPath = `${parent.fullPath}/${parsed.displayPath}`;
    }

    const ensured = await ensureTagPath(client, userId, fullPath, true);
    const flat = await listUserTagsFlat(client, userId);
    return flat.find((t) => t.id === ensured.id)!;
  });
}

export async function updateTag(
  pool: pg.Pool,
  userId: string,
  tagId: string,
  patch: { name?: string; parentId?: string | null; isFavorite?: boolean; isManual?: boolean; sortOrder?: number },
): Promise<TagRecord> {
  return withTransaction(pool, async (client) => {
    const flat = await listUserTagsFlat(client, userId);
    const target = flat.find((t) => t.id === tagId);
    if (!target) {
      throw Object.assign(new Error('폴더를 찾을 수 없습니다.'), { statusCode: 404 });
    }

    let newName = target.name;
    let newNorm = target.normalizedName;
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed || trimmed.includes('/')) {
        throw Object.assign(new Error('폴더 이름에는 /를 포함할 수 없습니다.'), { statusCode: 400 });
      }
      const parsed = parseTagPath(trimmed);
      if (!parsed.valid) {
        throw Object.assign(new Error(parsed.error ?? '유효하지 않은 폴더 이름입니다.'), { statusCode: 400 });
      }
      newName = parsed.segments[0]!;
      newNorm = normalizeTagSegment(newName);
    }

    let newParentId = target.parentId;
    if (patch.parentId !== undefined) {
      newParentId = patch.parentId;
      if (newParentId !== null) {
        const parent = flat.find((t) => t.id === newParentId);
        if (!parent) {
          throw Object.assign(new Error('대상 상위 폴더를 찾을 수 없습니다.'), { statusCode: 404 });
        }
        if (isDescendantTag(flat, newParentId, tagId)) {
          throw Object.assign(new Error('자기 자신이나 하위 폴더로 이동할 수 없습니다.'), { statusCode: 400 });
        }
        const newDepth = getTagDepth(flat, newParentId) + getSubtreeHeight(flat, tagId);
        if (newDepth > MAX_TAG_DEPTH) {
          throw Object.assign(new Error(`최대 ${MAX_TAG_DEPTH}단계를 초과할 수 없습니다.`), { statusCode: 400 });
        }
      }
    }

    // Check sibling duplicate
    const dup = flat.find(
      (t) => t.id !== tagId && t.parentId === newParentId && t.normalizedName === newNorm,
    );
    if (dup) {
      throw Object.assign(new Error('같은 위치에 동일한 이름의 폴더가 이미 있습니다.'), { statusCode: 409 });
    }

    const isFavorite = patch.isFavorite ?? target.isFavorite;
    const isManual = patch.isManual ?? target.isManual;
    const sortOrder = patch.sortOrder ?? target.sortOrder;

    await client.query(
      `UPDATE tags
          SET name = $1, normalized_name = $2, parent_id = $3, is_favorite = $4, is_manual = $5, sort_order = $6, updated_at = now()
        WHERE id = $7 AND user_id = $8`,
      [newName, newNorm, newParentId, isFavorite, isManual, sortOrder, tagId, userId],
    );

    if (newName !== target.name || newParentId !== target.parentId) {
      await syncHashtagDisplayForSubtree(client, userId, tagId);
    }

    const updated = await listUserTagsFlat(client, userId);
    return updated.find((t) => t.id === tagId)!;
  });
}

export async function mergeTags(
  pool: pg.Pool,
  userId: string,
  sourceTagId: string,
  targetTagId: string,
): Promise<TagRecord> {
  if (sourceTagId === targetTagId) {
    throw Object.assign(new Error('같은 폴더로 병합할 수 없습니다.'), { statusCode: 400 });
  }
  return withTransaction(pool, async (client) => {
    const flat = await listUserTagsFlat(client, userId);
    const source = flat.find((t) => t.id === sourceTagId);
    const target = flat.find((t) => t.id === targetTagId);
    if (!source || !target) {
      throw Object.assign(new Error('폴더를 찾을 수 없습니다.'), { statusCode: 404 });
    }
    if (isDescendantTag(flat, targetTagId, sourceTagId)) {
      throw Object.assign(new Error('하위 폴더로 병합할 수 없습니다.'), { statusCode: 400 });
    }

    // Move direct memos from source -> target
    await client.query(
      `INSERT INTO memo_tags (memo_id, tag_id, source)
       SELECT memo_id, $1, source FROM memo_tags WHERE tag_id = $2
       ON CONFLICT (memo_id, tag_id) DO NOTHING`,
      [targetTagId, sourceTagId],
    );

    // Update hashtag nodes in memo HTML
    const memosRes = await client.query<{ id: string; content_html: string }>(
      `SELECT m.id, m.content_html FROM memos m
         JOIN memo_tags mt ON mt.memo_id = m.id
        WHERE m.user_id = $1 AND mt.tag_id = $2`,
      [userId, sourceTagId],
    );
    for (const m of memosRes.rows) {
      const next = replaceHashtagIdInHtml(m.content_html, sourceTagId, targetTagId, target.fullPath);
      if (next !== m.content_html) {
        await client.query(`UPDATE memos SET content_html = $1 WHERE id = $2`, [next, m.id]);
      }
    }

    // Reparent children of source to target (or recursively merge if same normalized name)
    const children = flat.filter((t) => t.parentId === sourceTagId);
    for (const child of children) {
      const conflict = flat.find(
        (t) => t.parentId === targetTagId && t.normalizedName === child.normalizedName,
      );
      if (conflict) {
        await client.query(
          `INSERT INTO memo_tags (memo_id, tag_id, source)
           SELECT memo_id, $1, source FROM memo_tags WHERE tag_id = $2
           ON CONFLICT (memo_id, tag_id) DO NOTHING`,
          [conflict.id, child.id],
        );
        await client.query(`DELETE FROM tags WHERE id = $1`, [child.id]);
      } else {
        const depth = getTagDepth(flat, targetTagId) + getSubtreeHeight(flat, child.id);
        if (depth > MAX_TAG_DEPTH) {
          throw Object.assign(new Error(`병합 시 최대 ${MAX_TAG_DEPTH}단계를 초과합니다.`), { statusCode: 400 });
        }
        await client.query(`UPDATE tags SET parent_id = $1, updated_at = now() WHERE id = $2`, [
          targetTagId,
          child.id,
        ]);
      }
    }

    await client.query(`DELETE FROM memo_tags WHERE tag_id = $1`, [sourceTagId]);
    await client.query(`DELETE FROM tags WHERE id = $1 AND user_id = $2`, [sourceTagId, userId]);

    await syncHashtagDisplayForSubtree(client, userId, targetTagId);

    const updated = await listUserTagsFlat(client, userId);
    return updated.find((t) => t.id === targetTagId)!;
  });
}

export async function getTagDeleteImpact(
  db: Queryable,
  userId: string,
  tagId: string,
): Promise<{ tagId: string; fullPath: string; childCount: number; directMemoCount: number; totalMemoCount: number }> {
  const flat = await listUserTagsFlat(db, userId);
  const tag = flat.find((t) => t.id === tagId);
  if (!tag) {
    throw Object.assign(new Error('폴더를 찾을 수 없습니다.'), { statusCode: 404 });
  }
  const desc = await getDescendantTagIds(db, userId, tagId);
  return {
    tagId: tag.id,
    fullPath: tag.fullPath,
    childCount: Math.max(0, desc.length - 1),
    directMemoCount: tag.directMemoCount ?? 0,
    totalMemoCount: tag.memoCount ?? 0,
  };
}

/**
 * Deletes a folder (tag). Never deletes the underlying memos — only unlinks them.
 * mode: 'cascade' deletes descendant tags (still keeps memos); 'reparent' moves direct children to parent.
 */
export async function deleteTag(
  pool: pg.Pool,
  userId: string,
  tagId: string,
  mode: 'cascade' | 'reparent' = 'cascade',
): Promise<{ deletedTagIds: string[]; unlinkedMemoCount: number }> {
  return withTransaction(pool, async (client) => {
    const flat = await listUserTagsFlat(client, userId);
    const target = flat.find((t) => t.id === tagId);
    if (!target) {
      throw Object.assign(new Error('폴더를 찾을 수 없습니다.'), { statusCode: 404 });
    }

    const toDelete = mode === 'cascade' ? await getDescendantTagIds(client, userId, tagId) : [tagId];

    // Remove hashtag nodes from memo HTML so deleted tags do NOT resurrect on re-edit
    const memosRes = await client.query<{ id: string; content_html: string }>(
      `SELECT DISTINCT m.id, m.content_html
         FROM memos m
         JOIN memo_tags mt ON mt.memo_id = m.id
        WHERE m.user_id = $1 AND mt.tag_id = ANY($2::uuid[])`,
      [userId, toDelete],
    );

    for (const m of memosRes.rows) {
      let html = m.content_html;
      for (const tid of toDelete) {
        html = updateHashtagInHtml(html, tid, null);
      }
      if (html !== m.content_html) {
        await client.query(`UPDATE memos SET content_html = $1 WHERE id = $2`, [html, m.id]);
      }
    }

    if (mode === 'reparent') {
      await client.query(`UPDATE tags SET parent_id = $1, updated_at = now() WHERE parent_id = $2 AND user_id = $3`, [
        target.parentId,
        tagId,
        userId,
      ]);
      await syncHashtagDisplayForSubtree(client, userId, target.parentId ?? tagId);
    }

    await client.query(`DELETE FROM memo_tags WHERE tag_id = ANY($1::uuid[])`, [toDelete]);
    await client.query(`DELETE FROM tags WHERE id = ANY($1::uuid[]) AND user_id = $2`, [toDelete, userId]);
    await cleanupEmptyAutoTags(client, userId);

    return {
      deletedTagIds: toDelete,
      unlinkedMemoCount: memosRes.rows.length,
    };
  });
}

/**
 * Pre-registers one or more hierarchical hashtag paths as persistent folder structures
 * (is_manual = true on registered targets), immediately creating any missing parent/leaf folders.
 */
export async function registerTagPresets(
  pool: pg.Pool,
  userId: string,
  rawInput: string | string[],
): Promise<{ registeredCount: number; paths: string[]; flat: TagRecord[]; tree: TagNode[] }> {
  const { validPaths, errors } = parseBatchTagPaths(rawInput);
  if (errors.length > 0) {
    const first = errors[0]!;
    throw Object.assign(new Error(`"${first.input}": ${first.error}`), {
      statusCode: 400,
      code: 'INVALID_TAG_PATH',
    });
  }
  if (validPaths.length === 0) {
    throw Object.assign(new Error('등록할 계층형 해시태그를 입력해 주세요.'), {
      statusCode: 400,
      code: 'EMPTY_TAG_PRESETS',
    });
  }
  if (validPaths.length > 200) {
    throw Object.assign(new Error('한 번에 최대 200개까지 등록할 수 있습니다.'), {
      statusCode: 400,
      code: 'TOO_MANY_TAG_PRESETS',
    });
  }

  return withTransaction(pool, async (client) => {
    const paths: string[] = [];
    for (const p of validPaths) {
      const ensured = await ensureTagPath(client, userId, p.displayPath, true);
      paths.push(ensured.fullPath);
    }
    const { flat, tree } = await listUserTagTree(client, userId, false);
    return {
      registeredCount: paths.length,
      paths,
      flat,
      tree,
    };
  });
}

/**
 * Unregisters a pre-registered folder structure (sets is_manual = false on the folder
 * and optionally its descendants), then immediately cleans up any folders that have 0 memos.
 * Memos currently in the folder are kept intact; if they are later deleted, the folder auto-deletes.
 */
export async function unregisterTagPreset(
  pool: pg.Pool,
  userId: string,
  tagId: string,
  includeSubtree = true,
): Promise<{ unregisteredIds: string[]; deletedEmptyCount: number; flat: TagRecord[]; tree: TagNode[] }> {
  return withTransaction(pool, async (client) => {
    const check = await client.query<{ id: string }>(
      `SELECT id FROM tags WHERE id = $1 AND user_id = $2`,
      [tagId, userId],
    );
    if (check.rowCount === 0) {
      throw Object.assign(new Error('폴더를 찾을 수 없습니다.'), { statusCode: 404 });
    }

    const targetIds = includeSubtree ? await getDescendantTagIds(client, userId, tagId) : [tagId];
    await client.query(
      `UPDATE tags SET is_manual = false, updated_at = now() WHERE user_id = $1 AND id = ANY($2::uuid[])`,
      [userId, targetIds],
    );
    const deletedEmptyCount = await cleanupEmptyAutoTags(client, userId);
    const { flat, tree } = await listUserTagTree(client, userId, false);
    return {
      unregisteredIds: targetIds,
      deletedEmptyCount,
      flat,
      tree,
    };
  });
}

/**
 * Cleans up auto-created (is_manual = false) tags that have no memos and no children.
 */
export async function cleanupEmptyAutoTags(db: Queryable, userId: string): Promise<number> {
  let totalDeleted = 0;
  for (let i = 0; i < MAX_TAG_DEPTH; i++) {
    const res = await db.query(
      `DELETE FROM tags t
        WHERE t.user_id = $1
          AND t.is_manual = false
          AND NOT EXISTS (SELECT 1 FROM memo_tags mt WHERE mt.tag_id = t.id)
          AND NOT EXISTS (SELECT 1 FROM tags c WHERE c.parent_id = t.id)`,
      [userId],
    );
    const count = res.rowCount ?? 0;
    totalDeleted += count;
    if (count === 0) break;
  }
  return totalDeleted;
}
