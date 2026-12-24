export const DOCUMENT_SCHEMA_VERSION = 1;
export const PACKAGE_FORMAT = 'nuni-moa-package-v2';
export const PACKAGE_SCHEMA_VERSION = 2;

export interface CanonicalAttachmentInput {
  sha256: string;
  sortOrder: number;
  isInline: boolean;
}

export interface CanonicalMemoInput {
  schemaVersion?: number;
  customTitle: string | null;
  contentHtml: string;
  tagPaths: string[];
  attachments: CanonicalAttachmentInput[];
}

/**
 * Normalizes HTML slightly so equivalent whitespace/line-endings produce identical hashes
 * across Windows/Linux/macOS, while preserving formatting, inline tags, and checklist state.
 * Environment-specific values (timestamps, internal DB IDs, revision) are excluded.
 */
export function normalizeHtmlForHash(html: string): string {
  return html
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/>\s+</g, '><')
    .trim();
}

/**
 * Produces a deterministic canonical JSON string suitable for SHA-256 hashing.
 */
export function canonicalizeMemoForHash(input: CanonicalMemoInput): string {
  const normalizedTags = [...new Set(input.tagPaths.map((p) => p.normalize('NFKC').trim().toLowerCase()))]
    .filter(Boolean)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const sortedAttachments = [...input.attachments]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.sha256.localeCompare(b.sha256))
    .map((a) => ({
      isInline: Boolean(a.isInline),
      sha256: a.sha256.toLowerCase(),
      sortOrder: a.sortOrder,
    }));

  const payload = {
    attachments: sortedAttachments,
    contentHtml: normalizeHtmlForHash(input.contentHtml),
    customTitle: input.customTitle ? input.customTitle.normalize('NFC').trim() : null,
    schemaVersion: input.schemaVersion ?? DOCUMENT_SCHEMA_VERSION,
    tags: normalizedTags,
  };

  return JSON.stringify(payload);
}

export function formatFallbackDateTitle(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export function isValidUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function isImageMime(mimeType: string): boolean {
  return /^image\/(png|jpeg|jpg|gif|webp|bmp|avif)$/i.test(mimeType);
}

/** One-line list preview: body text without the title line and #tag tokens. */
export function buildMemoSnippet(contentText: string, title: string): string {
  let skippedTitleLine = false;
  const parts: string[] = [];
  for (const line of contentText.split('\n')) {
    const cleaned = line
      .replace(/#[\p{L}\p{N}_\-+]+(?:\/[\p{L}\p{N}_\-+]+)*/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    if (!skippedTitleLine && cleaned === title.trim()) {
      skippedTitleLine = true;
      continue;
    }
    parts.push(cleaned);
  }
  return parts.join(' ').slice(0, 180);
}
