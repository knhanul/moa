import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonicalizeMemoForHash, PACKAGE_FORMAT } from '@nuni-moa/core';
import { buildZipV2Package } from '@nuni-moa/transfer';
import { buildApp, type AppBundle } from '../apps/api/src/app.js';
import { runMigrations } from '../apps/api/src/db/migrate.js';
import { createPool } from '../apps/api/src/db/pool.js';
import { hashPassword, sha256Hex } from '../apps/api/src/security/crypto.js';
import { LocalStorageProvider } from '../apps/api/src/storage/local.js';

function buildMultipart(filename: string, data: Buffer) {
  const boundary = `----moat${crypto.randomBytes(8).toString('hex')}`;
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/zip\r\n\r\n`),
      data,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

function makeHash(html: string, tags: string[] = ['동기화']) {
  return sha256Hex(canonicalizeMemoForHash({ customTitle: null, contentHtml: html, tagPaths: tags, attachments: [] }));
}

describe('ZIP v2 sync state machine & security', () => {
  let bundle: AppBundle;
  let tmpDir: string;
  let cookie = '';
  let csrf = '';
  const uname = `sync_${crypto.randomBytes(4).toString('hex')}`;
  const storeId = crypto.randomUUID();
  const memoId = crypto.randomUUID();

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'moa-sync-'));
    const pool = createPool();
    await runMigrations(pool);
    const r = await pool.query<{ id: string }>(
      `INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id`,
      [uname, await hashPassword('StrongPass1234!')],
    );
    await pool.query(`INSERT INTO user_settings (user_id) VALUES ($1)`, [r.rows[0]!.id]);
    bundle = await buildApp({ pool, storage: new LocalStorageProvider(tmpDir), logger: false, disableRateLimit: true });

    const login = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: uname, password: 'StrongPass1234!' },
    });
    const sc = login.headers['set-cookie'];
    cookie = (Array.isArray(sc) ? sc : sc ? [sc] : []).map((c) => c.split(';')[0]).join('; ');
    csrf = (login.json() as { csrfToken: string }).csrfToken;
  });

  afterAll(async () => {
    await bundle.pool.query(`DELETE FROM users WHERE username = $1`, [uname]);
    await bundle.close();
    await bundle.pool.end();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const headers = () => ({ cookie, 'x-csrf-token': csrf });

  async function buildSingleZip(html: string, opts: { isPartial?: boolean; includeAttachments?: boolean } = {}) {
    const { buffer } = await buildZipV2Package({
      sourceStoreId: storeId,
      sourceType: 'windows',
      isPartial: opts.isPartial ?? false,
      includeAttachments: opts.includeAttachments ?? true,
      tags: [{ path: '동기화', normalized_path: '동기화', is_manual: false, is_favorite: false }],
      attachmentBuffers: new Map(),
      memos: [
        {
          id: memoId,
          schemaVersion: 1,
          revision: 1,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: new Date().toISOString(),
          customTitle: null,
          title: '동기화 메모',
          contentHtml: html,
          contentText: html,
          contentHash: makeHash(html),
          baseHash: null,
          tagPaths: ['동기화'],
          attachments: [],
        },
      ],
    });
    return buffer;
  }

  async function previewZip(buf: Buffer) {
    const mp = buildMultipart('pkg.zip', buf);
    const res = await bundle.app.inject({
      method: 'POST',
      url: '/api/v1/import/preview',
      headers: { ...headers(), 'content-type': mp.contentType },
      payload: mp.payload,
    });
    return res;
  }

  it('handles new -> external-only update -> server-only keep -> both-changed conflict (keep_both dedup)', async () => {
    // 1. Initial import (v1)
    const p1 = (await previewZip(await buildSingleZip('<p>버전 1</p>'))).json() as { jobId: string; items: Array<{ status: string }> };
    expect(p1.items[0]?.status).toBe('new');
    await bundle.app.inject({ method: 'POST', url: `/api/v1/import/${p1.jobId}/confirm`, headers: headers(), payload: { decisions: {} } });

    // 2. External-only change (v2) -> update
    const p2 = (await previewZip(await buildSingleZip('<p>버전 2 외부</p>'))).json() as { jobId: string; items: Array<{ status: string }> };
    expect(p2.items[0]?.status).toBe('update');
    const c2 = (await bundle.app.inject({ method: 'POST', url: `/api/v1/import/${p2.jobId}/confirm`, headers: headers(), payload: { decisions: {} } })).json() as { summary: { updated: number } };
    expect(c2.summary.updated).toBe(1);

    // 3. Server-only change -> server_only
    const list = (await bundle.app.inject({ method: 'GET', url: '/api/v1/memos', headers: headers() })).json() as { items: Array<{ id: string; revision: number }> };
    const localId = list.items[0]!.id;
    await bundle.app.inject({
      method: 'PUT',
      url: `/api/v1/memos/${localId}`,
      headers: { ...headers(), 'if-match': `"${list.items[0]!.revision}"` },
      payload: { contentHtml: '<p>버전 3 서버</p>' },
    });
    const p3 = (await previewZip(await buildSingleZip('<p>버전 2 외부</p>'))).json() as { items: Array<{ status: string }> };
    expect(p3.items[0]?.status).toBe('server_only');

    // 4. Both changed (external v4 vs server v3) -> conflict
    const zipV4 = await buildSingleZip('<p>버전 4 외부충돌</p>');
    const p4 = (await previewZip(zipV4)).json() as { jobId: string; items: Array<{ status: string }> };
    expect(p4.items[0]?.status).toBe('conflict');
    const c4 = (
      await bundle.app.inject({
        method: 'POST',
        url: `/api/v1/import/${p4.jobId}/confirm`,
        headers: headers(),
        payload: { decisions: { [memoId]: 'keep_both' } },
      })
    ).json() as { summary: { keptBoth: number } };
    expect(c4.summary.keptBoth).toBe(1);

    // 5. Re-importing the exact same conflict ZIP must NOT create another duplicate copy
    const p5 = (await previewZip(zipV4)).json() as { jobId: string; items: Array<{ status: string; priorDecision: string | null }> };
    expect(p5.items[0]?.priorDecision).toBe('keep_both');
    const c5 = (
      await bundle.app.inject({
        method: 'POST',
        url: `/api/v1/import/${p5.jobId}/confirm`,
        headers: headers(),
        payload: { decisions: {} },
      })
    ).json() as { summary: { keptBoth: number; skipped: number } };
    expect(c5.summary.keptBoth).toBe(0);
    expect(c5.summary.skipped).toBe(1);
  });

  it('rejects path traversal and missing attachments in ZIP', async () => {
    // Path traversal
    const slip = new JSZip();
    slip.file('../evil.txt', 'nope');
    const slipBuf = await slip.generateAsync({ type: 'nodebuffer' });
    expect((await previewZip(slipBuf)).statusCode).toBe(400);

    // Missing attachment listed in manifest
    const missing = new JSZip();
    const manifest = JSON.stringify({
      format: PACKAGE_FORMAT,
      schema_version: 2,
      package_id: crypto.randomUUID(),
      source_type: 'windows',
      source_store_id: crypto.randomUUID(),
      exported_at: new Date().toISOString(),
      is_partial: false,
      counts: { memos: 0, tags: 0, attachments: 1 },
      memos: [],
      attachments: [
        {
          id: crypto.randomUUID(),
          path: 'attachments/missing.png',
          originalFilename: 'missing.png',
          mimeType: 'image/png',
          sizeBytes: 10,
          sha256: 'a'.repeat(64),
        },
      ],
    });
    const tags = '[]';
    missing.file('manifest.json', manifest);
    missing.file('tags.json', tags);
    missing.file(
      'checksums.json',
      JSON.stringify({
        algorithm: 'sha256',
        files: {
          'manifest.json': sha256Hex(manifest),
          'tags.json': sha256Hex(tags),
        },
      }),
    );
    const missBuf = await missing.generateAsync({ type: 'nodebuffer' });
    expect((await previewZip(missBuf)).statusCode).toBe(400);
  });

  it('replaces inline images with placeholder text on partial export without attachments', async () => {
    const attId = crypto.randomUUID();
    const { buffer } = await buildZipV2Package({
      sourceStoreId: storeId,
      isPartial: true,
      includeAttachments: false,
      tags: [],
      attachmentBuffers: new Map(),
      memos: [
        {
          id: crypto.randomUUID(),
          schemaVersion: 1,
          revision: 1,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
          customTitle: null,
          title: '사진 메모',
          contentHtml: `<p>설명</p><p><img data-attachment-id="${attId}" /></p>`,
          contentText: '설명',
          contentHash: makeHash('<p>설명</p>', []),
          baseHash: null,
          tagPaths: [],
          attachments: [
            {
              id: attId,
              originalFilename: '비밀사진.png',
              mimeType: 'image/png',
              sizeBytes: 100,
              sha256: 'b'.repeat(64),
              sortOrder: 0,
              isInline: true,
            },
          ],
        },
      ],
    });
    const z = await JSZip.loadAsync(buffer);
    const htmlFile = Object.keys(z.files).find((f) => f.startsWith('memos/') && f.endsWith('.html'))!;
    const html = await z.file(htmlFile)!.async('string');
    expect(html).toContain('[첨부 제외됨: 비밀사진.png]');
    expect(html).not.toContain('<img');
  });
});
