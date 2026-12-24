import type pg from 'pg';
import type { MemoVersionDetailDTO, MemoVersionDTO } from '@nuni-moa/core';

type Queryable = pg.Pool | pg.PoolClient;

/** Autosaves within this window share one version, so a writing session does not flood the history. */
export const VERSION_INTERVAL_MS = 5 * 60 * 1000;
export const MAX_VERSIONS_PER_MEMO = 50;

interface VersionSource {
  id: string;
  user_id: string;
  custom_title: string | null;
  auto_title: string;
  content_html: string;
  content_text: string;
  revision: number;
  updated_at: Date;
}

interface VersionRow {
  id: string;
  revision: number;
  title: string;
  custom_title: string | null;
  content_html: string;
  content_text: string;
  attachment_ids: string[];
  saved_at: Date;
}

/** True when an edit drops enough text that the person may want the previous content back. */
export function isLargeDeletion(before: string, after: string): boolean {
  const removed = before.length - after.length;
  return removed >= 20 && removed >= before.length * 0.2;
}

/**
 * Keeps the memo's current content before it is overwritten.
 * Must run before memo_attachments is rewritten, inside the same transaction.
 */
export async function keepVersionBeforeUpdate(
  client: pg.PoolClient,
  current: VersionSource,
  next: { customTitle: string | null; contentHtml: string; contentText: string },
  force = false,
): Promise<void> {
  if (current.content_html === next.contentHtml && current.custom_title === next.customTitle) return;

  if (!force && !isLargeDeletion(current.content_text, next.contentText)) {
    const recent = await client.query(
      `SELECT 1 FROM memo_versions
        WHERE memo_id = $1 AND created_at > now() - ($2::int * interval '1 millisecond')
        LIMIT 1`,
      [current.id, VERSION_INTERVAL_MS],
    );
    if (recent.rows.length > 0) return;
  }

  await client.query(
    `INSERT INTO memo_versions
       (memo_id, user_id, revision, title, custom_title, content_html, content_text, attachment_ids, saved_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7,
             ARRAY(SELECT attachment_id FROM memo_attachments WHERE memo_id = $1 ORDER BY sort_order),
             $8, clock_timestamp())`,
    [
      current.id,
      current.user_id,
      current.revision,
      current.custom_title?.trim() || current.auto_title,
      current.custom_title,
      current.content_html,
      current.content_text,
      current.updated_at,
    ],
  );
  await client.query(
    `DELETE FROM memo_versions
      WHERE memo_id = $1
        AND id NOT IN (SELECT id FROM memo_versions WHERE memo_id = $1 ORDER BY created_at DESC LIMIT $2)`,
    [current.id, MAX_VERSIONS_PER_MEMO],
  );
}

function toVersionDTO(r: Pick<VersionRow, 'id' | 'revision' | 'title' | 'saved_at'> & { preview: string }): MemoVersionDTO {
  return {
    id: r.id,
    revision: r.revision,
    title: r.title,
    preview: r.preview.replace(/\s+/g, ' ').trim(),
    savedAt: r.saved_at.toISOString(),
  };
}

export async function listMemoVersions(db: Queryable, userId: string, memoId: string): Promise<MemoVersionDTO[]> {
  const res = await db.query<Pick<VersionRow, 'id' | 'revision' | 'title' | 'saved_at'> & { preview: string }>(
    `SELECT id, revision, title, saved_at, left(content_text, 160) AS preview
       FROM memo_versions
      WHERE memo_id = $1 AND user_id = $2
      ORDER BY created_at DESC`,
    [memoId, userId],
  );
  return res.rows.map(toVersionDTO);
}

export async function loadMemoVersion(
  db: Queryable,
  userId: string,
  memoId: string,
  versionId: string,
): Promise<(MemoVersionDetailDTO & { attachmentIds: string[] }) | null> {
  const res = await db.query<VersionRow>(
    `SELECT * FROM memo_versions WHERE id = $1 AND memo_id = $2 AND user_id = $3`,
    [versionId, memoId, userId],
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    ...toVersionDTO({ ...r, preview: r.content_text.slice(0, 160) }),
    customTitle: r.custom_title,
    contentHtml: r.content_html,
    contentText: r.content_text,
    attachmentIds: r.attachment_ids,
  };
}
