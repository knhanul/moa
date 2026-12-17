import crypto from 'node:crypto';
import path from 'node:path';
import JSZip from 'jszip';
import {
  isValidUuid,
  PACKAGE_FORMAT,
  PACKAGE_SCHEMA_VERSION,
} from '@nuni-moa/core';
import type {
  PackageChecksums,
  PackageManifest,
  PackageMemoMetadata,
  PackageTagEntry,
} from './types.js';

export interface ValidateZipOptions {
  maxEntries?: number;
  maxUncompressedBytes?: number;
  maxCompressionRatio?: number;
}

export interface ParsedZipPackage {
  manifest: PackageManifest;
  tags: PackageTagEntry[];
  checksums: PackageChecksums;
  memos: Array<{
    metadata: PackageMemoMetadata;
    html: string;
  }>;
  attachments: Map<string, { path: string; buffer: Buffer }>;
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function isSafeZipEntryPath(name: string): boolean {
  if (!name || name.startsWith('/') || name.startsWith('\\') || name.includes('\\')) return false;
  if (name.includes('\0')) return false;
  const parts = name.split('/');
  for (const part of parts) {
    if (part === '..' || part === '.') return false;
  }
  const norm = path.posix.normalize(name);
  if (norm.startsWith('..') || norm.startsWith('/')) return false;
  return true;
}

function fail(message: string, code = 'INVALID_PACKAGE'): never {
  throw Object.assign(new Error(message), { statusCode: 400, code });
}

/**
 * Checks raw central directory for duplicate filenames (JSZip silently overwrites duplicates).
 */
function assertNoDuplicateEntries(zipBuffer: Buffer) {
  // Scan EOCD (0x06054b50) from end
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) fail('유효한 ZIP 파일이 아닙니다.');

  const cdCount = zipBuffer.readUInt16LE(eocdOffset + 10);
  let offset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const seen = new Set<string>();

  for (let i = 0; i < cdCount; i++) {
    if (offset + 46 > zipBuffer.length) fail('손상된 ZIP 중앙 디렉터리입니다.');
    if (zipBuffer.readUInt32LE(offset) !== 0x02014b50) fail('손상된 ZIP 엔트리 헤더입니다.');
    const nameLen = zipBuffer.readUInt16LE(offset + 28);
    const extraLen = zipBuffer.readUInt16LE(offset + 30);
    const commentLen = zipBuffer.readUInt16LE(offset + 32);
    const externalAttrs = zipBuffer.readUInt32LE(offset + 38);
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      fail('보안상 심볼릭 링크가 포함된 ZIP 파일은 가져올 수 없습니다.');
    }
    const name = zipBuffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    if (seen.has(name)) {
      fail(`중복된 ZIP 엔트리가 포함되어 있습니다: ${name}`);
    }
    seen.add(name);
    offset += 46 + nameLen + extraLen + commentLen;
  }
}

export async function validateAndParseZipV2(
  zipBuffer: Buffer,
  opts: ValidateZipOptions = {},
): Promise<ParsedZipPackage> {
  const maxEntries = opts.maxEntries ?? 5000;
  const maxUncompressedBytes = opts.maxUncompressedBytes ?? 200 * 1024 * 1024;
  const maxRatio = opts.maxCompressionRatio ?? 100;

  assertNoDuplicateEntries(zipBuffer);

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(zipBuffer, { checkCRC32: true });
  } catch {
    fail('손상되었거나 읽을 수 없는 ZIP 파일입니다.');
  }

  const entryNames = Object.keys(zip.files);
  if (entryNames.length > maxEntries) {
    fail(`ZIP 항목 수가 허용 한도(${maxEntries})를 초과했습니다.`);
  }

  const fileBuffers = new Map<string, Buffer>();
  let totalUncompressed = 0;

  for (const name of entryNames) {
    if (!isSafeZipEntryPath(name)) {
      fail(`허용되지 않은 파일 경로가 포함되어 있습니다: ${name}`);
    }
    const entry = zip.files[name]!;
    if (entry.dir) continue;

    // Stream decompress with byte cap (JSZip nodeStream uses Node EventEmitter API)
    const buf = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const stream = entry.nodeStream('nodebuffer');
      let aborted = false;
      stream.on('data', (chunk: Buffer) => {
        if (aborted) return;
        totalUncompressed += chunk.length;
        if (totalUncompressed > maxUncompressedBytes) {
          aborted = true;
          stream.pause();
          reject(Object.assign(new Error('ZIP 압축 해제 용량이 허용 한도를 초과했습니다.'), { statusCode: 400, code: 'INVALID_PACKAGE' }));
          return;
        }
        chunks.push(chunk);
      });
      stream.on('end', () => {
        if (!aborted) resolve(Buffer.concat(chunks));
      });
      stream.on('error', (err) => {
        if (!aborted) reject(err);
      });
    });
    const compressedSize = (entry as unknown as { _data?: { compressedSize?: number } })._data?.compressedSize ?? 0;
    if (buf.length > 5 * 1024 * 1024 && compressedSize > 0 && buf.length / compressedSize > maxRatio) {
      fail(`비정상적인 압축률의 파일이 감지되었습니다: ${name}`);
    }
    fileBuffers.set(name, buf);
  }

  const manifestBuf = fileBuffers.get('manifest.json');
  const tagsBuf = fileBuffers.get('tags.json');
  const checksumsBuf = fileBuffers.get('checksums.json');
  if (!manifestBuf || !tagsBuf || !checksumsBuf) {
    fail('필수 파일(manifest.json, tags.json, checksums.json)이 누락되었습니다. 옛 ZIP v1 형식이라면 별도 변환이 필요합니다.');
  }

  let manifest: PackageManifest;
  let tags: PackageTagEntry[];
  let checksums: PackageChecksums;
  try {
    manifest = JSON.parse(manifestBuf.toString('utf8')) as PackageManifest;
    tags = JSON.parse(tagsBuf.toString('utf8')) as PackageTagEntry[];
    checksums = JSON.parse(checksumsBuf.toString('utf8')) as PackageChecksums;
  } catch {
    fail('패키지 JSON 메타데이터 구문이 손상되었습니다.');
  }

  if (manifest.format !== PACKAGE_FORMAT || manifest.schema_version !== PACKAGE_SCHEMA_VERSION) {
    fail(`지원하지 않는 패키지 형식 또는 버전입니다: ${String(manifest.format)} v${String(manifest.schema_version)}`);
  }
  if (!isValidUuid(manifest.package_id) || !isValidUuid(manifest.source_store_id)) {
    fail('manifest의 package_id 또는 source_store_id가 올바른 UUID가 아닙니다.');
  }
  if (!Array.isArray(manifest.memos) || !Array.isArray(manifest.attachments) || !Array.isArray(tags)) {
    fail('manifest 또는 tags 형식이 올바르지 않습니다.');
  }
  if (checksums.algorithm !== 'sha256' || !checksums.files || typeof checksums.files !== 'object') {
    fail('checksums.json 형식이 올바르지 않습니다.');
  }

  // Verify SHA-256 of every file except checksums.json
  for (const [name, buf] of fileBuffers.entries()) {
    if (name === 'checksums.json') continue;
    const expected = checksums.files[name];
    if (!expected) {
      fail(`체크섬이 누락된 파일이 있습니다: ${name}`);
    }
    const actual = sha256Hex(buf);
    if (actual.toLowerCase() !== expected.toLowerCase()) {
      fail(`파일 체크섬이 일치하지 않습니다(손상 또는 변조): ${name}`);
    }
  }
  for (const listed of Object.keys(checksums.files)) {
    if (listed !== 'checksums.json' && !fileBuffers.has(listed)) {
      fail(`체크섬 목록에 있는 파일이 누락되었습니다: ${listed}`);
    }
  }

  const attachments = new Map<string, { path: string; buffer: Buffer }>();
  for (const att of manifest.attachments) {
    if (!isValidUuid(att.id)) fail(`잘못된 첨부 ID: ${att.id}`);
    const buf = fileBuffers.get(att.path);
    if (!buf) fail(`첨부파일이 누락되었습니다: ${att.path}`);
    if (sha256Hex(buf).toLowerCase() !== att.sha256.toLowerCase()) {
      fail(`첨부파일 해시가 일치하지 않습니다: ${att.originalFilename}`);
    }
    attachments.set(att.id, { path: att.path, buffer: buf });
  }

  const memos: Array<{ metadata: PackageMemoMetadata; html: string }> = [];
  for (const entry of manifest.memos) {
    if (!isValidUuid(entry.id)) fail(`잘못된 메모 ID: ${entry.id}`);
    const htmlBuf = fileBuffers.get(entry.htmlPath);
    const metaBuf = fileBuffers.get(entry.metadataPath);
    if (!htmlBuf || !metaBuf) {
      fail(`메모 파일이 누락되었습니다: ${entry.id}`);
    }
    let metadata: PackageMemoMetadata;
    try {
      metadata = JSON.parse(metaBuf.toString('utf8')) as PackageMemoMetadata;
    } catch {
      fail(`메모 메타데이터가 손상되었습니다: ${entry.metadataPath}`);
    }
    if (metadata.id !== entry.id) {
      fail(`메모 ID 불일치: ${entry.id}`);
    }
    memos.push({ metadata, html: htmlBuf.toString('utf8') });
  }

  return { manifest, tags, checksums, memos, attachments };
}
