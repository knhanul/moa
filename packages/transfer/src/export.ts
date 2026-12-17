import crypto from 'node:crypto';
import path from 'node:path';
import JSZip from 'jszip';
import * as cheerio from 'cheerio';
import {
  PACKAGE_FORMAT,
  PACKAGE_SCHEMA_VERSION,
} from '@nuni-moa/core';
import type {
  PackageChecksums,
  PackageManifest,
  PackageManifestAttachmentEntry,
  PackageManifestMemoEntry,
  PackageMemoMetadata,
  PackageTagEntry,
} from './types.js';
import { sha256Hex } from './validate.js';

export interface ExportMemoInput {
  id: string;
  schemaVersion: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  customTitle: string | null;
  title: string;
  contentHtml: string;
  contentText: string;
  contentHash: string;
  baseHash: string | null;
  tagPaths: string[];
  attachments: Array<{
    id: string;
    originalFilename: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    sortOrder: number;
    isInline: boolean;
  }>;
}

export interface BuildZipV2Input {
  sourceStoreId: string;
  sourceType?: 'web' | 'windows' | 'android' | 'other';
  packageId?: string;
  exportedAt?: string;
  isPartial: boolean;
  includeAttachments: boolean;
  memos: ExportMemoInput[];
  tags: PackageTagEntry[];
  attachmentBuffers: Map<string, Buffer>;
}

function safeExt(filename: string): string {
  const ext = path.extname(filename).toLowerCase().replace(/[^.a-z0-9]/g, '');
  return ext && ext.length <= 12 ? ext : '.bin';
}

export function rewriteHtmlForExport(
  contentHtml: string,
  includeAttachments: boolean,
  attMap: Map<string, { relPath: string; filename: string }>,
  title: string,
): string {
  const $ = cheerio.load(`<div id="__root__">${contentHtml}</div>`, null, false);
  $('#__root__ img[data-attachment-id]').each((_, el) => {
    const $el = $(el);
    const id = $el.attr('data-attachment-id')?.trim() ?? '';
    const info = attMap.get(id);
    if (includeAttachments && info) {
      $el.attr('src', info.relPath);
      $el.attr('data-attachment-id', id);
    } else {
      const label = info?.filename ?? '이미지';
      $el.replaceWith(`<p class="moa-excluded-att">[첨부 제외됨: ${label}]</p>`);
    }
  });
  const body = $('#__root__').html() ?? '';
  const safeTitle = title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="nuni-moa-format" content="${PACKAGE_FORMAT}" />
<title>${safeTitle}</title>
</head>
<body>
${body}
</body>
</html>
`;
}

export function extractBodyFromExportHtml(html: string): string {
  const $ = cheerio.load(html);
  const body = $('body').html();
  return body !== null ? body : html;
}

export async function buildZipV2Package(input: BuildZipV2Input): Promise<{
  packageId: string;
  buffer: Buffer;
  manifest: PackageManifest;
}> {
  const packageId = input.packageId ?? crypto.randomUUID();
  const exportedAt = input.exportedAt ?? new Date().toISOString();
  const zip = new JSZip();
  const filesForChecksum: Record<string, Buffer> = {};

  const addFile = (filePath: string, content: string | Buffer) => {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    zip.file(filePath, buf, { compression: 'DEFLATE', compressionOptions: { level: 6 } });
    filesForChecksum[filePath] = buf;
  };

  // Deduplicate included attachments
  const manifestAttachments: PackageManifestAttachmentEntry[] = [];
  const addedAttIds = new Set<string>();
  const attPathById = new Map<string, string>();

  if (input.includeAttachments) {
    for (const m of input.memos) {
      for (const a of m.attachments) {
        if (addedAttIds.has(a.id)) continue;
        const buf = input.attachmentBuffers.get(a.id);
        if (!buf) continue;
        const rel = `attachments/${a.id}${safeExt(a.originalFilename)}`;
        addFile(rel, buf);
        addedAttIds.add(a.id);
        attPathById.set(a.id, rel);
        manifestAttachments.push({
          id: a.id,
          path: rel,
          originalFilename: a.originalFilename,
          mimeType: a.mimeType,
          sizeBytes: buf.length,
          sha256: a.sha256,
        });
      }
    }
  }

  const manifestMemos: PackageManifestMemoEntry[] = [];
  for (const m of input.memos) {
    const localAttMap = new Map<string, { relPath: string; filename: string }>();
    for (const a of m.attachments) {
      const p = attPathById.get(a.id);
      localAttMap.set(a.id, { relPath: p ? `../${p}` : '', filename: a.originalFilename });
    }

    const htmlPath = `memos/${m.id}.html`;
    const metaPath = `metadata/${m.id}.json`;
    const exportHtml = rewriteHtmlForExport(m.contentHtml, input.includeAttachments, localAttMap, m.title);
    addFile(htmlPath, exportHtml);

    const metadata: PackageMemoMetadata = {
      id: m.id,
      schema_version: m.schemaVersion,
      revision: m.revision,
      created_at: m.createdAt,
      updated_at: m.updatedAt,
      custom_title: m.customTitle,
      title: m.title,
      tag_paths: m.tagPaths,
      attachments: m.attachments.map((a) => ({
        id: a.id,
        original_filename: a.originalFilename,
        mime_type: a.mimeType,
        size_bytes: a.sizeBytes,
        sha256: a.sha256,
        sort_order: a.sortOrder,
        is_inline: a.isInline,
        relative_path: input.includeAttachments && attPathById.has(a.id) ? `../${attPathById.get(a.id)}` : null,
      })),
      content_hash: m.contentHash,
      base_hash: m.baseHash,
      is_partial: input.isPartial || (!input.includeAttachments && m.attachments.length > 0),
    };
    addFile(metaPath, JSON.stringify(metadata, null, 2));

    manifestMemos.push({
      id: m.id,
      htmlPath,
      metadataPath: metaPath,
      updatedAt: m.updatedAt,
      contentHash: m.contentHash,
    });
  }

  addFile('tags.json', JSON.stringify(input.tags, null, 2));

  const manifest: PackageManifest = {
    format: PACKAGE_FORMAT,
    schema_version: PACKAGE_SCHEMA_VERSION,
    package_id: packageId,
    source_type: input.sourceType ?? 'web',
    source_store_id: input.sourceStoreId,
    exported_at: exportedAt,
    is_partial: input.isPartial || !input.includeAttachments,
    counts: {
      memos: manifestMemos.length,
      tags: input.tags.length,
      attachments: manifestAttachments.length,
    },
    memos: manifestMemos,
    attachments: manifestAttachments,
  };
  addFile('manifest.json', JSON.stringify(manifest, null, 2));

  const checksums: PackageChecksums = { algorithm: 'sha256', files: {} };
  for (const [k, buf] of Object.entries(filesForChecksum).sort(([a], [b]) => a.localeCompare(b))) {
    checksums.files[k] = sha256Hex(buf);
  }
  zip.file('checksums.json', JSON.stringify(checksums, null, 2));

  const buffer = await zip.generateAsync({ type: 'nodebuffer' });
  return { packageId, buffer, manifest };
}

export function htmlToMarkdown(html: string): string {
  const $ = cheerio.load(`<div id="__r__">${html}</div>`, null, false);
  const lines: string[] = [];
  $('#__r__').children().each((_, el) => {
    const tag = el.type === 'tag' ? el.tagName.toLowerCase() : '';
    const $el = $(el);
    if (tag === 'h1') lines.push(`# ${$el.text().trim()}`);
    else if (tag === 'h2') lines.push(`## ${$el.text().trim()}`);
    else if (tag === 'h3') lines.push(`### ${$el.text().trim()}`);
    else if (tag === 'blockquote') lines.push(`> ${$el.text().trim()}`);
    else if (tag === 'pre') lines.push(`\`\`\`\n${$el.text()}\n\`\`\``);
    else if (tag === 'hr') lines.push('---');
    else if (tag === 'ul' || tag === 'ol') {
      $el.find('> li').each((idx, li) => {
        const $li = $(li);
        const checked = $li.attr('data-checked');
        const prefix =
          checked === 'true' ? '- [x] ' : checked === 'false' ? '- [ ] ' : tag === 'ol' ? `${idx + 1}. ` : '- ';
        lines.push(`${prefix}${$li.text().trim()}`);
      });
    } else if (tag === 'table') {
      $el.find('tr').each((rIdx, tr) => {
        const cells = $(tr).find('th, td').map((__, c) => $(c).text().trim()).get();
        lines.push(`| ${cells.join(' | ')} |`);
        if (rIdx === 0) lines.push(`| ${cells.map(() => '---').join(' | ')} |`);
      });
    } else {
      const txt = $el.text().trim();
      if (txt) lines.push(txt);
    }
  });
  return lines.join('\n\n');
}

export function markdownToHtml(md: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (line.startsWith('### ')) out.push(`<h3>${esc(line.slice(4))}</h3>`);
    else if (line.startsWith('## ')) out.push(`<h2>${esc(line.slice(3))}</h2>`);
    else if (line.startsWith('# ')) out.push(`<h1>${esc(line.slice(2))}</h1>`);
    else if (line.startsWith('> ')) out.push(`<blockquote><p>${esc(line.slice(2))}</p></blockquote>`);
    else if (line.trim() === '---') out.push('<hr />');
    else if (line.startsWith('- [x] ')) out.push(`<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>${esc(line.slice(6))}</p></li></ul>`);
    else if (line.startsWith('- [ ] ')) out.push(`<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>${esc(line.slice(6))}</p></li></ul>`);
    else if (line.startsWith('- ')) out.push(`<ul><li><p>${esc(line.slice(2))}</p></li></ul>`);
    else if (line.trim()) out.push(`<p>${esc(line)}</p>`);
  }
  return out.join('');
}
