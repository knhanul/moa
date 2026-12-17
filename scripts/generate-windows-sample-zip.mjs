#!/usr/bin/env node
/**
 * Independent sample ZIP generator simulating a future Windows offline NUNI MOA client.
 * Intentionally does NOT import @nuni-moa/transfer export code so spec compliance is verified independently.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.resolve(__dirname, '..', 'fixtures', 'windows-offline-sample.zip');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// Minimal valid 1x1 green PNG
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const STORE_ID = '11111111-2222-4333-8444-555555555555';
const PACKAGE_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const MEMO_ID_1 = '10000000-0000-4000-8000-000000000001';
const MEMO_ID_2 = '10000000-0000-4000-8000-000000000002';
const ATT_ID_1 = '20000000-0000-4000-8000-000000000001';

const pngSha = sha256(SAMPLE_PNG);

const memo1Body =
  `<p>사내 PC 오프라인 회의록 (한글 테스트)</p>` +
  `<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>반출 승인 완료</p></li></ul>` +
  `<p><img data-attachment-id="${ATT_ID_1}" src="../attachments/${ATT_ID_1}.png" alt="샘플스크린샷.png" /></p>`;

const memo1Html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"/><title>사내 PC 오프라인 회의록</title></head><body>${memo1Body}</body></html>`;

const memo2Body = `<p>보안 점검 체크리스트 요약</p><table><tbody><tr><th>항목</th><th>상태</th></tr><tr><td>암호화</td><td>완료</td></tr></tbody></table>`;
const memo2Html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"/><title>보안 점검 체크리스트</title></head><body>${memo2Body}</body></html>`;

function canonicalHash({ customTitle, contentHtml, tagPaths, attachments }) {
  const normalizedHtml = contentHtml.normalize('NFC').replace(/\r\n?/g, '\n').replace(/>\s+</g, '><').trim();
  const normalizedTags = [...new Set(tagPaths.map((p) => p.normalize('NFKC').trim().toLowerCase()))].sort();
  const sortedAtts = [...attachments]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((a) => ({ isInline: a.isInline, sha256: a.sha256.toLowerCase(), sortOrder: a.sortOrder }));
  return sha256(
    JSON.stringify({
      attachments: sortedAtts,
      contentHtml: normalizedHtml,
      customTitle,
      schemaVersion: 1,
      tags: normalizedTags,
    }),
  );
}

const hash1 = canonicalHash({
  customTitle: null,
  contentHtml: memo1Body,
  tagPaths: ['업무/회의/2026'],
  attachments: [{ sha256: pngSha, sortOrder: 0, isInline: true }],
});

const hash2 = canonicalHash({
  customTitle: '보안 점검 요약',
  contentHtml: memo2Body,
  tagPaths: ['업무/보안', '공유'],
  attachments: [],
});

const files = new Map();
files.set(`attachments/${ATT_ID_1}.png`, SAMPLE_PNG);
files.set(`memos/${MEMO_ID_1}.html`, Buffer.from(memo1Html, 'utf8'));
files.set(`memos/${MEMO_ID_2}.html`, Buffer.from(memo2Html, 'utf8'));
files.set(
  `metadata/${MEMO_ID_1}.json`,
  Buffer.from(
    JSON.stringify(
      {
        id: MEMO_ID_1,
        schema_version: 1,
        revision: 1,
        created_at: '2026-12-01T09:00:00.000Z',
        updated_at: '2026-12-01T09:30:00.000Z',
        custom_title: null,
        title: '사내 PC 오프라인 회의록 (한글 테스트)',
        tag_paths: ['업무/회의/2026'],
        attachments: [
          {
            id: ATT_ID_1,
            original_filename: '샘플스크린샷.png',
            mime_type: 'image/png',
            size_bytes: SAMPLE_PNG.length,
            sha256: pngSha,
            sort_order: 0,
            is_inline: true,
            relative_path: `../attachments/${ATT_ID_1}.png`,
          },
        ],
        content_hash: hash1,
        base_hash: null,
        is_partial: false,
      },
      null,
      2,
    ),
    'utf8',
  ),
);
files.set(
  `metadata/${MEMO_ID_2}.json`,
  Buffer.from(
    JSON.stringify(
      {
        id: MEMO_ID_2,
        schema_version: 1,
        revision: 1,
        created_at: '2026-12-02T10:00:00.000Z',
        updated_at: '2026-12-02T10:15:00.000Z',
        custom_title: '보안 점검 요약',
        title: '보안 점검 요약',
        tag_paths: ['업무/보안', '공유'],
        attachments: [],
        content_hash: hash2,
        base_hash: null,
        is_partial: false,
      },
      null,
      2,
    ),
    'utf8',
  ),
);
files.set(
  'tags.json',
  Buffer.from(
    JSON.stringify(
      [
        { path: '업무/회의/2026', normalized_path: '업무/회의/2026', is_manual: true, is_favorite: false },
        { path: '업무/보안', normalized_path: '업무/보안', is_manual: true, is_favorite: true },
        { path: '공유', normalized_path: '공유', is_manual: false, is_favorite: false },
      ],
      null,
      2,
    ),
    'utf8',
  ),
);
files.set(
  'manifest.json',
  Buffer.from(
    JSON.stringify(
      {
        format: 'nuni-moa-package-v2',
        schema_version: 2,
        package_id: PACKAGE_ID,
        source_type: 'windows',
        source_store_id: STORE_ID,
        exported_at: '2026-12-02T11:00:00.000Z',
        is_partial: false,
        counts: { memos: 2, tags: 3, attachments: 1 },
        memos: [
          {
            id: MEMO_ID_1,
            htmlPath: `memos/${MEMO_ID_1}.html`,
            metadataPath: `metadata/${MEMO_ID_1}.json`,
            updatedAt: '2026-12-01T09:30:00.000Z',
            contentHash: hash1,
          },
          {
            id: MEMO_ID_2,
            htmlPath: `memos/${MEMO_ID_2}.html`,
            metadataPath: `metadata/${MEMO_ID_2}.json`,
            updatedAt: '2026-12-02T10:15:00.000Z',
            contentHash: hash2,
          },
        ],
        attachments: [
          {
            id: ATT_ID_1,
            path: `attachments/${ATT_ID_1}.png`,
            originalFilename: '샘플스크린샷.png',
            mimeType: 'image/png',
            sizeBytes: SAMPLE_PNG.length,
            sha256: pngSha,
          },
        ],
      },
      null,
      2,
    ),
    'utf8',
  ),
);

const checksums = { algorithm: 'sha256', files: {} };
const zip = new JSZip();
for (const [k, buf] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  zip.file(k, buf);
  checksums.files[k] = sha256(buf);
}
zip.file('checksums.json', JSON.stringify(checksums, null, 2));

await fs.mkdir(path.dirname(outPath), { recursive: true });
const outBuf = await zip.generateAsync({ type: 'nodebuffer' });
await fs.writeFile(outPath, outBuf);
console.log(`Generated independent Windows offline sample ZIP: ${outPath} (${outBuf.length} bytes)`);
