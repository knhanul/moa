import crypto from 'node:crypto';
import path from 'node:path';
import type pg from 'pg';
import type { AttachmentDTO } from '@nuni-moa/core';
import { config } from '../config.js';
import type { StorageProvider } from '../storage/types.js';
import { sha256Hex } from '../security/crypto.js';

const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.dll', '.bat', '.cmd', '.sh', '.ps1', '.msi', '.com', '.scr', '.vbs', '.js', '.mjs', '.cjs', '.hta',
]);

const ALLOWED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/avif',
]);

/**
 * Lightweight magic-byte MIME verification for common image & document formats.
 */
export function sniffMimeType(buf: Buffer, declaredMime: string, filename: string): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 6 && (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')) {
    return 'image/gif';
  }
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return 'image/bmp';
  }
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF') {
    return 'application/pdf';
  }
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05)) {
    const ext = path.extname(filename).toLowerCase();
    if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (ext === '.xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    if (ext === '.pptx') return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    if (ext === '.hwpx') return 'application/hwp+zip';
    return 'application/zip';
  }
  if (declaredMime === 'image/svg+xml' || filename.toLowerCase().endsWith('.svg')) {
    // Serve SVG strictly as download / safe octet-stream to prevent XSS
    return 'application/octet-stream';
  }
  if (declaredMime === 'text/html' || filename.toLowerCase().endsWith('.html') || filename.toLowerCase().endsWith('.htm')) {
    return 'text/plain';
  }
  return declaredMime || 'application/octet-stream';
}

export function isSafeInlineMime(mime: string): boolean {
  return ALLOWED_IMAGE_MIMES.has(mime) || mime === 'application/pdf';
}

export function sanitizeFilename(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const base = path.basename(raw || 'file').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').trim();
  return base.slice(0, 200) || 'file';
}

export interface AttachmentRow {
  id: string;
  user_id: string;
  storage_backend: 'local' | 'webdav';
  storage_key: string;
  original_filename: string;
  mime_type: string;
  size_bytes: string | number;
  sha256: string;
  status: 'pending' | 'ready' | 'deleted';
  width: number | null;
  height: number | null;
  created_at: Date;
  sort_order?: number;
  is_inline?: boolean;
  memo_count?: string | number;
}

export function toAttachmentDTO(row: AttachmentRow): AttachmentDTO {
  return {
    id: row.id,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    status: row.status,
    width: row.width,
    height: row.height,
    sortOrder: row.sort_order ?? 0,
    isInline: row.is_inline ?? false,
    url: `/api/v1/attachments/${row.id}/content`,
    createdAt: row.created_at.toISOString(),
    memoCount: row.memo_count !== undefined ? Number(row.memo_count) : undefined,
  };
}

export async function saveUploadedBuffer(
  pool: pg.Pool,
  storage: StorageProvider,
  userId: string,
  input: { buffer: Buffer; originalFilename: string; declaredMime: string; maxBytes?: number; temporary?: boolean },
): Promise<AttachmentDTO> {
  const maxBytes = input.maxBytes ?? config.maxUploadMb * 1024 * 1024;
  if (input.buffer.length === 0) {
    throw Object.assign(new Error('빈 파일은 업로드할 수 없습니다.'), { statusCode: 400 });
  }
  if (input.buffer.length > maxBytes) {
    throw Object.assign(new Error(`파일 크기는 최대 ${Math.round(maxBytes / (1024 * 1024))}MB까지 허용됩니다.`), {
      statusCode: 413,
    });
  }

  const safeName = sanitizeFilename(input.originalFilename);
  const ext = path.extname(safeName).toLowerCase();
  if (BLOCKED_EXTENSIONS.has(ext)) {
    throw Object.assign(new Error(`보안상 ${ext} 실행 파일은 업로드할 수 없습니다.`), { statusCode: 400 });
  }

  const mimeType = sniffMimeType(input.buffer, input.declaredMime, safeName);
  const sha256 = sha256Hex(input.buffer);
  const id = crypto.randomUUID();
  const safeExt = /^[.][a-z0-9]{1,12}$/.test(ext) ? ext : '';
  const storageKey = `${userId}/${id.slice(0, 2)}/${id}${safeExt}`;
  const expiresAt = input.temporary ? new Date(Date.now() + 24 * 60 * 60 * 1000) : null;

  // Upload to storage first; compensate if DB insert fails
  await storage.put(storageKey, input.buffer, mimeType);
  try {
    const res = await pool.query<AttachmentRow>(
      `INSERT INTO attachments (id, user_id, storage_backend, storage_key, original_filename, mime_type, size_bytes, sha256, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'ready', $9)
       RETURNING *`,
      [id, userId, storage.backend, storageKey, safeName, mimeType, input.buffer.length, sha256, expiresAt],
    );
    return toAttachmentDTO(res.rows[0]!);
  } catch (err) {
    await storage.delete(storageKey).catch(() => {});
    throw err;
  }
}

export async function listUserAttachments(
  pool: pg.Pool,
  userId: string,
  opts: { kind?: 'all' | 'image' | 'file' | 'orphan'; limit?: number; offset?: number } = {},
): Promise<{ items: AttachmentDTO[]; total: number; totalBytes: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const conditions = [`a.user_id = $1`, `a.status = 'ready'`];

  if (opts.kind === 'image') {
    conditions.push(`a.mime_type LIKE 'image/%'`);
  } else if (opts.kind === 'file') {
    conditions.push(`a.mime_type NOT LIKE 'image/%'`);
  } else if (opts.kind === 'orphan') {
    conditions.push(`NOT EXISTS (SELECT 1 FROM memo_attachments ma WHERE ma.attachment_id = a.id)`);
  }

  const where = conditions.join(' AND ');
  const summaryRes = await pool.query<{ total: string; total_bytes: string }>(
    `SELECT count(*)::text AS total, COALESCE(sum(a.size_bytes), 0)::text AS total_bytes FROM attachments a WHERE ${where}`,
    [userId],
  );
  const res = await pool.query<AttachmentRow>(
    `SELECT a.*, (SELECT count(*) FROM memo_attachments ma WHERE ma.attachment_id = a.id) AS memo_count
       FROM attachments a
      WHERE ${where}
      ORDER BY a.created_at DESC
      LIMIT $2 OFFSET $3`,
    [userId, limit, offset],
  );

  return {
    items: res.rows.map(toAttachmentDTO),
    total: Number(summaryRes.rows[0]?.total ?? '0'),
    totalBytes: Number(summaryRes.rows[0]?.total_bytes ?? '0'),
  };
}

export async function deleteAttachmentPermanently(
  pool: pg.Pool,
  storage: StorageProvider,
  userId: string,
  attachmentId: string,
): Promise<boolean> {
  const res = await pool.query<AttachmentRow>(
    `DELETE FROM attachments WHERE id = $1 AND user_id = $2 RETURNING *`,
    [attachmentId, userId],
  );
  const row = res.rows[0];
  if (!row) return false;
  await storage.delete(row.storage_key).catch(() => {});
  return true;
}

export async function cleanupExpiredAttachments(
  pool: pg.Pool,
  storage: StorageProvider,
): Promise<number> {
  const res = await pool.query<AttachmentRow>(
    `SELECT a.* FROM attachments a
      WHERE a.expires_at IS NOT NULL
        AND a.expires_at < now()
        AND NOT EXISTS (SELECT 1 FROM memo_attachments ma WHERE ma.attachment_id = a.id)
      LIMIT 100`,
  );
  let removed = 0;
  for (const row of res.rows) {
    await storage.delete(row.storage_key).catch(() => {});
    await pool.query(`DELETE FROM attachments WHERE id = $1`, [row.id]);
    removed += 1;
  }
  return removed;
}
