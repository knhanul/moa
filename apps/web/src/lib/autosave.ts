import type { MemoDTO } from '@nuni-moa/core';

/** What the person has written, as sent to the server. */
export interface MemoSavePayload {
  contentHtml: string;
  customTitle: string | null;
  tagIds: string[];
  tagPaths: string[];
  attachmentIds: string[];
}

export type SaveStatus =
  | { kind: 'saved' }
  | { kind: 'empty' } // nothing worth saving yet
  | { kind: 'pending' } // typed, waiting for a pause
  | { kind: 'saving' }
  | { kind: 'offline' } // no answer from the server; retried automatically
  | { kind: 'error'; message: string } // refused by the server; retried on the next edit
  | { kind: 'conflict'; current: MemoDTO };

export interface SaveRequest {
  /** null while the memo has not been created yet. */
  memoId: string | null;
  revision: number | null;
  payload: MemoSavePayload;
  /** Same id on every retry of the same request, so the server applies it once. */
  saveId: string;
  /** True for background saves; false when the person saves or leaves the memo. */
  autosave: boolean;
  keepVersion: boolean;
  keepalive: boolean;
}

export interface AutosaverOptions {
  memo: { id: string; revision: number } | null;
  payload: MemoSavePayload;
  /** When false (e.g. memo in trash), only an explicit save sends anything. */
  auto: boolean;
  send: (req: SaveRequest) => Promise<MemoDTO>;
  onStatus: (status: SaveStatus) => void;
  onSaved: (memo: MemoDTO, req: SaveRequest) => void;
  debounceMs?: number;
  maxWaitMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
}

export interface FlushOptions {
  /** The person is done for now: let the server turn typed #tags into folders. */
  finalize?: boolean;
  /** Send even if nothing changed. */
  force?: boolean;
  /** The page may be closing. */
  keepalive?: boolean;
}

/** The editor adds or drops trailing empty paragraphs by itself; that is not an edit. */
export function normalizeHtml(html: string): string {
  return html.replace(/(?:<p(?:\s[^>]*)?>(?:\s|&nbsp;|<br[^>]*>)*<\/p>\s*)+$/i, '').trim();
}

export function payloadKey(p: MemoSavePayload): string {
  return JSON.stringify([
    normalizeHtml(p.contentHtml),
    p.customTitle ?? '',
    [...p.tagIds].sort(),
    [...p.tagPaths].sort(),
    p.attachmentIds,
  ]);
}

export function isEmptyPayload(p: MemoSavePayload): boolean {
  if (p.customTitle?.trim() || p.attachmentIds.length > 0) return false;
  if (/<img\b[^>]*data-attachment-id=/i.test(p.contentHtml)) return false;
  return p.contentHtml.replace(/<[^>]*>/g, '').replace(/&nbsp;|\u00A0/g, ' ').trim() === '';
}

function isTransient(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  // No HTTP status means that the request never got an answer.
  return status === undefined || status === 408 || status === 429 || status >= 500;
}

/**
 * Saves one memo in the background. Requests go out strictly one at a time, and text typed
 * while one is in flight is sent by the next. It does not depend on React, so it can finish
 * its work after the person has moved on to another memo.
 */
export class MemoAutosaver {
  memoId: string | null;
  revision: number | null;
  status: SaveStatus = { kind: 'saved' };

  /** The request the server is working on right now. */
  inflight: SaveRequest | null = null;
  /** The person has left this memo; the saver only finishes what is left. */
  detached = false;
  /** Where this memo's unsent content is kept in the browser. */
  draftKey = '';

  private readonly opts: Required<AutosaverOptions>;
  private payload: MemoSavePayload;
  private savedKey: string;
  /** A request without an answer. It is repeated as is before anything newer is sent. */
  private unanswered: SaveRequest | null = null;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirtySince: number | null = null;
  private retries = 0;
  private finalizeWanted = false;
  private forceWanted = false;
  private keepVersionNext = false;
  /** Typed #tags were stored as plain text by a background save. */
  private tagsUnprocessed = false;
  disposed = false;

  constructor(opts: AutosaverOptions) {
    this.opts = { debounceMs: 2000, maxWaitMs: 10_000, retryBaseMs: 3000, retryMaxMs: 60_000, ...opts };
    this.memoId = opts.memo?.id ?? null;
    this.revision = opts.memo?.revision ?? null;
    this.payload = opts.payload;
    this.savedKey = payloadKey(opts.payload);
  }

  get dirty(): boolean {
    return this.unanswered !== null || payloadKey(this.payload) !== this.savedKey;
  }

  get busy(): boolean {
    return this.running !== null;
  }

  /** Declares this content to be what the server has. */
  rebase(payload: MemoSavePayload, revision?: number): void {
    this.payload = payload;
    this.savedKey = payloadKey(payload);
    this.dirtySince = null;
    this.retries = 0;
    if (revision !== undefined) {
      this.revision = revision;
      this.unanswered = null;
    }
    this.clearTimer();
    this.setStatus({ kind: 'saved' });
  }

  /** Records the current content and schedules a save when it differs from the saved one. */
  change(payload: MemoSavePayload): void {
    this.payload = payload;
    if (this.disposed || this.status.kind === 'conflict' || this.running) return;
    if (!this.dirty) {
      if (this.status.kind !== 'saved') {
        this.dirtySince = null;
        this.clearTimer();
        this.setStatus({ kind: 'saved' });
      }
      return;
    }
    if (!this.opts.auto) {
      this.setStatus({ kind: 'pending' });
      return;
    }
    // While the server is unreachable the retry timer decides, not the keyboard.
    if (this.unanswered) return;
    this.schedule();
  }

  /** Saves now and waits for the answer. Resolves to whether everything typed is on the server. */
  async flush(opts: FlushOptions = {}): Promise<boolean> {
    if (this.status.kind === 'conflict' || this.disposed) return false;
    if (opts.finalize) this.finalizeWanted = true;
    if (opts.force) this.forceWanted = true;
    this.clearTimer();
    for (let attempt = 0; attempt < 5; attempt++) {
      if (!this.running) {
        if (!this.needsSend()) break;
        this.start(opts.keepalive ?? false);
      }
      await this.running;
      if (this.status.kind !== 'saved' && this.status.kind !== 'pending') break;
    }
    this.finalizeWanted = false;
    this.forceWanted = false;
    return !this.dirty;
  }

  /** Tries again at once, e.g. when the network is back. */
  retryNow(): void {
    if (this.disposed || this.running || this.status.kind !== 'offline') return;
    this.clearTimer();
    this.start(false);
  }

  /** Ends a conflict by replacing the server's content, which the server keeps as a version. */
  overwrite(current: MemoDTO): Promise<boolean> {
    this.revision = current.revision;
    this.unanswered = null;
    this.keepVersionNext = true;
    this.status = { kind: 'pending' };
    return this.flush({ finalize: true, force: true });
  }

  /** Repeats a creation that was cut off, so the memo is not made twice if it did reach the server. */
  resumeCreate(payload: MemoSavePayload, saveId: string): void {
    if (this.memoId || this.running) return;
    this.unanswered = {
      memoId: null, revision: null, payload, saveId, autosave: true, keepVersion: false, keepalive: false,
    };
    void this.flush();
  }

  keepVersionOnNextSave(): void {
    this.keepVersionNext = true;
  }

  /** Stops for good. Unsent content is left to the local draft. */
  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  private needsSend(): boolean {
    if (this.dirty || this.forceWanted) return true;
    return this.finalizeWanted && this.tagsUnprocessed;
  }

  private setStatus(status: SaveStatus): void {
    this.status = status;
    this.opts.onStatus(status);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    if (isEmptyPayload(this.payload)) {
      this.clearTimer();
      this.setStatus({ kind: 'empty' });
      return;
    }
    const now = Date.now();
    this.dirtySince ??= now;
    const wait = Math.max(0, Math.min(this.opts.debounceMs, this.dirtySince + this.opts.maxWaitMs - now));
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.start(false);
    }, wait);
    if (this.status.kind !== 'pending') this.setStatus({ kind: 'pending' });
  }

  private start(keepalive: boolean): void {
    if (this.running) return;
    this.running = this.run(keepalive).finally(() => {
      this.running = null;
    });
  }

  private nextRequest(keepalive: boolean): SaveRequest | null {
    if (this.unanswered) return { ...this.unanswered, keepalive };
    if (!this.needsSend()) return null;
    if (isEmptyPayload(this.payload)) {
      this.finalizeWanted = false;
      this.forceWanted = false;
      this.setStatus({ kind: 'empty' });
      return null;
    }
    const req: SaveRequest = {
      memoId: this.memoId,
      revision: this.revision,
      payload: this.payload,
      saveId: crypto.randomUUID(),
      autosave: !this.finalizeWanted,
      keepVersion: this.keepVersionNext,
      keepalive,
    };
    this.finalizeWanted = false;
    this.forceWanted = false;
    this.keepVersionNext = false;
    return req;
  }

  private async run(keepalive: boolean): Promise<void> {
    for (;;) {
      if (this.disposed) return;
      const req = this.nextRequest(keepalive);
      if (!req) return;
      this.dirtySince = null;
      this.setStatus({ kind: 'saving' });
      this.inflight = req;
      let saved: MemoDTO;
      try {
        saved = await this.opts.send(req);
      } catch (err) {
        this.inflight = null;
        this.handleFailure(req, err);
        return;
      }
      this.inflight = null;
      this.unanswered = null;
      this.retries = 0;
      this.memoId = saved.id;
      this.revision = saved.revision;
      this.savedKey = payloadKey(req.payload);
      this.tagsUnprocessed = req.autosave && req.payload.contentHtml.includes('#');
      this.opts.onSaved(saved, req);
      if (this.disposed) return;
      if (!this.dirty && !this.finalizeWanted && !this.forceWanted) {
        this.setStatus({ kind: 'saved' });
        return;
      }
      if (!this.finalizeWanted && !this.forceWanted) {
        if (this.opts.auto) this.schedule();
        else this.setStatus({ kind: 'pending' });
        return;
      }
      if (!this.needsSend()) {
        this.finalizeWanted = false;
        this.setStatus({ kind: 'saved' });
        return;
      }
    }
  }

  private handleFailure(req: SaveRequest, err: unknown): void {
    const e = err as { status?: number; code?: string; message?: string; payload?: { current?: MemoDTO } };
    if (e.status === 409 && e.code === 'CONFLICT' && e.payload?.current) {
      this.unanswered = null;
      this.setStatus({ kind: 'conflict', current: e.payload.current });
      return;
    }
    if (isTransient(err)) {
      this.unanswered = req;
      if (!this.disposed) {
        const wait = Math.min(this.opts.retryBaseMs * 2 ** this.retries, this.opts.retryMaxMs);
        this.retries += 1;
        this.clearTimer();
        this.timer = setTimeout(() => {
          this.timer = null;
          this.start(false);
        }, wait);
      }
      this.setStatus({ kind: 'offline' });
      return;
    }
    this.unanswered = null;
    if (req.keepVersion) this.keepVersionNext = true;
    this.setStatus(
      e.code === 'EMPTY_MEMO'
        ? { kind: 'empty' }
        : { kind: 'error', message: e.message || '저장에 실패했습니다.' },
    );
  }
}

/** Every saver that may still have something to send, including those of memos already left. */
const activeSavers = new Set<MemoAutosaver>();

export function registerSaver(saver: MemoAutosaver): void {
  activeSavers.add(saver);
}

export function unregisterSaver(saver: MemoAutosaver): void {
  saver.dispose();
  activeSavers.delete(saver);
}

/** Drops savers left behind for this memo when it is opened again; its local draft takes over. */
export function releaseDetachedSavers(memoId: string): void {
  for (const s of activeSavers) if (s.detached && s.memoId === memoId) unregisterSaver(s);
}

export function releaseAllSavers(): void {
  for (const s of activeSavers) unregisterSaver(s);
}

/** Drafts of memos that are still being saved in the background. */
export function draftKeysInUse(): Set<string> {
  return new Set([...activeSavers].map((s) => s.draftKey));
}

export function retryAllSavers(): void {
  for (const s of activeSavers) s.retryNow();
}

/** True when closing the page now would leave something only in this browser. */
export function hasStuckSaves(): boolean {
  return [...activeSavers].some((s) => s.dirty && ['offline', 'error', 'conflict'].includes(s.status.kind));
}

/** Saves open memos (or just one) before an action that reads or changes them on the server. */
export async function flushSaves(memoId?: string): Promise<void> {
  await Promise.all(
    [...activeSavers]
      .filter((s) => memoId === undefined || s.memoId === memoId)
      .map((s) => s.flush({ finalize: true })),
  );
}
