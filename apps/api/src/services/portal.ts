import type pg from 'pg';
import type { MemoDTO, PortalFileResultDTO, PortalStatusDTO, PortalTransferDTO } from '@nuni-moa/core';
import { decryptText, encryptText } from '../security/crypto.js';
import type { StorageProvider } from '../storage/types.js';
import { loadMemoById } from './memos.js';
import { filterAllowedAttachmentImages } from '../security/sanitize.js';

/** 포탈이 받는 파일 하나의 최대 크기. 약속은 포탈 저장소의 docs/moa-publish.md */
export const PORTAL_MAX_FILE_BYTES = 30 * 1024 * 1024;
const MIN_SECRET_LENGTH = 32;
const RETRY_DELAYS_MS = [500, 2000];

export interface PortalConfig {
  url: string;
  keySecret: string;
}

interface Payload {
  title: string;
  html: string;
  tags: string[];
  cover: string | null;
  files: { ref: string; filename: string; mime: string; size: number; sha256: string }[];
}

interface Receipt {
  id: string;
  ready: boolean;
  editUrl: string;
  notes: string[];
  files: { ref: string; filename: string; state: PortalFileResultDTO['state']; error?: string }[];
}

interface TransferRow {
  id: string;
  user_id: string;
  status: PortalTransferDTO['status'];
  payload: Payload | null;
  edit_url: string | null;
  notes: string[];
  files: PortalFileResultDTO[];
  message: string | null;
  created_at: Date;
}

export class PortalError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

/** 포탈이 거절한 응답. 연결 실패는 status 0 */
class RemoteError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface PublishInput {
  id: string;
  revision: number;
  title: string;
  tags: string[];
  attachmentIds: string[];
  coverId: string | null;
}

/** 고른 메모를 누니 포탈의 비공개 초안으로 복사한다. 보낸 뒤 모아의 수정과 삭제는 포탈에 전하지 않는다. */
export class PortalPublisher {
  readonly available: boolean;
  private readonly running = new Map<string, Promise<void>>();
  private readonly abort = new AbortController();
  private readonly pool: pg.Pool;
  private readonly storage: StorageProvider;
  private readonly cfg: PortalConfig;

  constructor(pool: pg.Pool, storage: StorageProvider, cfg: PortalConfig) {
    this.pool = pool;
    this.storage = storage;
    this.cfg = cfg;
    this.available = cfg.keySecret.length >= MIN_SECRET_LENGTH && /^https?:\/\//.test(cfg.url);
  }

  async stop(): Promise<void> {
    this.abort.abort();
    await Promise.all(this.running.values());
  }

  // ---------- 연결 ----------

  async status(userId: string): Promise<PortalStatusDTO> {
    const res = this.available
      ? await this.pool.query<{ nickname: string | null; connected_at: Date }>(
          'SELECT nickname, connected_at FROM portal_connections WHERE user_id = $1',
          [userId],
        )
      : null;
    const row = res?.rows[0];
    return {
      available: this.available,
      connected: Boolean(row),
      nickname: row?.nickname ?? null,
      connectedAt: row?.connected_at.toISOString() ?? null,
    };
  }

  async connect(userId: string, key: string): Promise<PortalStatusDTO> {
    this.assertAvailable();
    let me: { nickname?: string | null };
    try {
      me = await this.call<{ nickname?: string | null }>(key, 'GET', '/me');
    } catch (err) {
      if (err instanceof RemoteError) throw new PortalError(err.status === 0 || err.status >= 500 ? 502 : 400, 'PORTAL_KEY', err.message);
      throw err;
    }
    await this.pool.query(
      `INSERT INTO portal_connections (user_id, key_enc, nickname) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET key_enc = $2, nickname = $3, connected_at = now()`,
      [userId, encryptText(key, this.cfg.keySecret, userId), me.nickname ?? null],
    );
    return this.status(userId);
  }

  async disconnect(userId: string): Promise<void> {
    await this.pool.query('DELETE FROM portal_connections WHERE user_id = $1', [userId]);
  }

  // ---------- 게시 ----------

  async publish(userId: string, memoId: string, input: PublishInput): Promise<PortalTransferDTO> {
    this.assertAvailable();
    const known = await this.find(userId, input.id);
    if (known) return this.toDTO(known);
    await this.keyOf(userId);

    const memo = await loadMemoById(this.pool, userId, memoId);
    if (!memo || memo.trashedAt) throw new PortalError(404, 'NOT_FOUND', '메모를 찾을 수 없습니다.');
    if (memo.revision !== input.revision) {
      throw new PortalError(409, 'MEMO_CHANGED', '확인하는 사이 메모가 바뀌었습니다. 다시 열어 확인해 주세요.');
    }
    const payload = buildPayload(memo, input);
    const res = await this.pool.query<TransferRow>(
      `INSERT INTO portal_transfers (id, user_id, memo_id, payload, files) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
       ON CONFLICT (id) DO NOTHING RETURNING *`,
      [input.id, userId, memoId, JSON.stringify(payload), JSON.stringify(payload.files.map((f) => ({ id: f.ref, filename: f.filename, state: 'waiting' })))],
    );
    const row = res.rows[0];
    if (!row) {
      // 같은 요청이 거의 동시에 두 번 왔다. 남의 전송 ID 였다면 찾을 수 없다고 답한다
      const other = await this.find(userId, input.id);
      if (!other) throw new PortalError(404, 'NOT_FOUND', '전송 기록을 찾을 수 없습니다.');
      return this.toDTO(other);
    }
    this.run(row);
    return this.toDTO(row);
  }

  async resume(userId: string, id: string): Promise<PortalTransferDTO> {
    this.assertAvailable();
    const row = await this.find(userId, id);
    if (!row) throw new PortalError(404, 'NOT_FOUND', '전송 기록을 찾을 수 없습니다.');
    if (this.running.has(id) || row.status === 'ready' || row.status === 'closed' || !row.payload) return this.toDTO(row);
    await this.keyOf(userId);
    // 기다리는 사이 다른 요청이 먼저 시작했을 수 있다
    if (!this.running.has(id)) {
      this.run(row);
    }
    return { ...this.toDTO(row), status: 'sending', message: null };
  }

  async transfer(userId: string, id: string): Promise<PortalTransferDTO | null> {
    const row = await this.find(userId, id);
    return row && this.toDTO(row);
  }

  async transfersOf(userId: string, memoId: string): Promise<PortalTransferDTO[]> {
    const res = await this.pool.query<TransferRow>(
      'SELECT * FROM portal_transfers WHERE user_id = $1 AND memo_id = $2 ORDER BY created_at DESC LIMIT 5',
      [userId, memoId],
    );
    return res.rows.map((r) => this.toDTO(r));
  }

  // ---------- 보내기 ----------

  private run(row: TransferRow): void {
    const job = this.send(row)
      .catch((err: unknown) => this.saveError(row.id, err))
      .catch(() => {})
      .finally(() => this.running.delete(row.id));
    this.running.set(row.id, job);
  }

  private async send(row: TransferRow): Promise<void> {
    await this.pool.query(`UPDATE portal_transfers SET status = 'sending', message = NULL, updated_at = now() WHERE id = $1`, [row.id]);
    const key = await this.keyOf(row.user_id);
    const payload = row.payload!;
    let receipt = await this.call<Receipt>(key, 'POST', '/transfers', JSON.stringify({ key: row.id, ...payload }), 'application/json');
    await this.saveReceipt(row.id, receipt, 'sending');

    const localErrors = new Map<string, string>();
    for (const f of payload.files) {
      const state = receipt.files.find((x) => x.ref === f.ref)?.state;
      if (state !== 'waiting' && state !== 'failed') continue;
      const data = await this.readFile(row.user_id, f.ref);
      if (!data) {
        localErrors.set(f.ref, '모아에서 이 파일을 읽지 못했습니다.');
        continue;
      }
      try {
        receipt = await this.call<Receipt>(key, 'PUT', `/transfers/${encodeURIComponent(receipt.id)}/files/${encodeURIComponent(f.ref)}`, data, 'application/octet-stream');
      } catch (err) {
        // 이 파일만 받을 수 없다는 답이면 이유를 남기고 나머지를 계속 보낸다
        if (!(err instanceof RemoteError) || !['file_rejected', 'excluded', 'too_large'].includes(err.code)) throw err;
        localErrors.set(f.ref, err.message);
      }
    }
    receipt = await this.call<Receipt>(key, 'GET', `/transfers/${encodeURIComponent(receipt.id)}`);
    for (const f of receipt.files) if (f.state !== 'received' && f.state !== 'excluded') f.error ??= localErrors.get(f.ref);
    await this.saveReceipt(row.id, receipt, receipt.ready ? 'ready' : 'incomplete');
  }

  private async readFile(userId: string, attachmentId: string): Promise<Buffer | null> {
    const res = await this.pool.query<{ storage_key: string }>(
      `SELECT storage_key FROM attachments WHERE id = $1 AND user_id = $2 AND status = 'ready'`,
      [attachmentId, userId],
    );
    if (!res.rows[0]) return null;
    return this.storage.getBuffer(res.rows[0].storage_key).catch(() => null);
  }

  private async saveReceipt(id: string, r: Receipt, status: PortalTransferDTO['status']): Promise<void> {
    const files: PortalFileResultDTO[] = r.files.map((f) => ({ id: f.ref, filename: f.filename, state: f.state, ...(f.error ? { error: f.error } : {}) }));
    await this.pool.query(
      `UPDATE portal_transfers SET status = $2, remote_id = $3, edit_url = $4, notes = $5::jsonb, files = $6::jsonb, message = NULL,
              payload = CASE WHEN $2 = 'ready' THEN NULL ELSE payload END, updated_at = now()
        WHERE id = $1`,
      [id, status, r.id, this.safeEditUrl(r.editUrl), JSON.stringify(r.notes), JSON.stringify(files)],
    );
  }

  private async saveError(id: string, err: unknown): Promise<void> {
    const known = err instanceof RemoteError || err instanceof PortalError;
    // 포탈에서 지웠거나 내용이 맞지 않으면 이어서 보낼 수 없다
    const closed = err instanceof RemoteError && ['deleted', 'key_reused', 'invalid', 'too_long', 'files_missing'].includes(err.code);
    await this.pool.query(
      `UPDATE portal_transfers SET status = $2, message = $3, payload = CASE WHEN $2 = 'closed' THEN NULL ELSE payload END, updated_at = now() WHERE id = $1`,
      [id, closed ? 'closed' : 'failed', known ? err.message : '보내지 못했습니다. 잠시 후 다시 보내 주세요.'],
    );
  }

  /** 화면에 링크로 보여 주므로 포탈의 주소만 받는다. */
  private safeEditUrl(url: string): string | null {
    try {
      return new URL(url).origin === new URL(this.cfg.url).origin ? url : null;
    } catch {
      return null;
    }
  }

  private async call<T>(key: string, method: string, path: string, body?: string | Buffer, type?: string): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.request<T>(key, method, path, body, type);
      } catch (err) {
        const retry = err instanceof RemoteError && (err.status === 0 || err.status === 429 || err.status >= 500);
        if (!retry || attempt >= RETRY_DELAYS_MS.length || this.abort.signal.aborted) throw err;
        await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
      }
    }
  }

  private async request<T>(key: string, method: string, path: string, body?: string | Buffer, type?: string): Promise<T> {
    let status = 0;
    let json: unknown = null;
    try {
      const res = await fetch(`${this.cfg.url}/api/moa${path}`, {
        method,
        headers: { authorization: `Bearer ${key}`, ...(type ? { 'content-type': type } : {}) },
        body: typeof body === 'string' || body === undefined ? body : new Uint8Array(body),
        // 다른 주소로 넘어가면 연결 키가 새어 나갈 수 있다
        redirect: 'error',
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(type === 'application/octet-stream' ? 120_000 : 20_000)]),
      });
      status = res.status;
      json = await res.json().catch(() => null);
    } catch {
      throw new RemoteError(0, 'network', '누니 포탈에 연결하지 못했습니다. 잠시 후 다시 보내 주세요.');
    }
    const data = (json && typeof json === 'object' ? json : {}) as { error?: unknown; message?: unknown };
    if (status >= 200 && status < 300 && json && typeof json === 'object') return json as T;
    throw new RemoteError(
      status >= 200 && status < 300 ? 502 : status,
      typeof data.error === 'string' ? data.error : 'http',
      typeof data.message === 'string' ? data.message.slice(0, 300) : `누니 포탈이 요청을 처리하지 못했습니다 (${status}).`,
    );
  }

  // ---------- 도우미 ----------

  private assertAvailable(): void {
    if (!this.available) throw new PortalError(503, 'PORTAL_OFF', '누니 포탈 게시가 설정되지 않았습니다.');
  }

  private async keyOf(userId: string): Promise<string> {
    const res = await this.pool.query<{ key_enc: string }>('SELECT key_enc FROM portal_connections WHERE user_id = $1', [userId]);
    const key = res.rows[0] && decryptText(res.rows[0].key_enc, this.cfg.keySecret, userId);
    if (!key) throw new PortalError(409, 'PORTAL_NOT_CONNECTED', '설정의 연동 메뉴에서 누니 포탈을 먼저 연결해 주세요.');
    return key;
  }

  private async find(userId: string, id: string): Promise<TransferRow | null> {
    const res = await this.pool.query<TransferRow>('SELECT * FROM portal_transfers WHERE id = $1 AND user_id = $2', [id, userId]);
    return res.rows[0] ?? null;
  }

  private toDTO(r: TransferRow): PortalTransferDTO {
    // 서버가 다시 시작되면 보내던 작업은 사라지고 기록만 남는다
    const interrupted = r.status === 'sending' && !this.running.has(r.id);
    return {
      id: r.id,
      status: interrupted ? 'failed' : r.status,
      editUrl: r.edit_url,
      notes: r.notes,
      files: r.files,
      message: interrupted ? '보내는 중에 멈췄습니다. 이어서 보내 주세요.' : r.message,
      createdAt: r.created_at.toISOString(),
    };
  }
}

function buildPayload(memo: MemoDTO, input: PublishInput): Payload {
  const chosen = new Set(input.attachmentIds);
  const files = memo.attachments.filter((a) => chosen.has(a.id));
  if (files.length !== chosen.size) throw new PortalError(400, 'VALIDATION_ERROR', '이 메모에 없는 파일이 있습니다.');
  const large = files.find((f) => f.sizeBytes > PORTAL_MAX_FILE_BYTES);
  if (large) throw new PortalError(400, 'FILE_TOO_LARGE', `${large.originalFilename}: 포탈에는 30MB까지 보낼 수 있습니다.`);
  if (input.coverId && !files.some((f) => f.id === input.coverId && f.mimeType.startsWith('image/'))) {
    throw new PortalError(400, 'VALIDATION_ERROR', '대표 이미지는 보낼 사진 중에서 골라 주세요.');
  }
  const own = new Set(memo.tags.map((t) => t.fullPath));
  // 폴더를 겸하는 태그(생활/여행)는 개인 분류이므로 보내지 않는다
  if (input.tags.some((t) => !own.has(t) || t.includes('/'))) throw new PortalError(400, 'VALIDATION_ERROR', '보낼 수 없는 태그가 있습니다.');
  return {
    title: input.title,
    html: filterAllowedAttachmentImages(memo.contentHtml, chosen),
    tags: input.tags,
    cover: input.coverId,
    files: files.map((f) => ({ ref: f.id, filename: f.originalFilename, mime: f.mimeType, size: f.sizeBytes, sha256: f.sha256 })),
  };
}
