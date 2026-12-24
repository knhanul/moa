import type { AttachmentDTO } from '@nuni-moa/core';

const DB_NAME = 'nuni-moa-drafts-v1';
const STORE_NAME = 'drafts';

export interface MemoDraft {
  key: string; // `${userId}:${memoId}` or `${userId}:new:${sessionId}`
  userId: string;
  memoId: string | null;
  contentHtml: string;
  customTitle: string;
  tagIds: string[];
  attachmentIds: string[];
  tagPaths?: string[];
  attachments?: AttachmentDTO[];
  /** Server revision that this draft was written on top of. */
  baseRevision?: number | null;
  /** Save request that carried exactly this content, if one was sent. */
  saveId?: string | null;
  updatedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        store.createIndex('userId', 'userId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function makeDraftKey(userId: string, memoId: string | null, sessionId?: string): string {
  if (memoId) return `${userId}:${memoId}`;
  return sessionId ? `${userId}:new:${sessionId}` : `${userId}:new`;
}

export async function saveDraft(draft: MemoDraft): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(draft);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'QuotaExceededError') {
      throw new Error('브라우저 임시 저장소 용량이 부족합니다. 불필요한 임시 초안을 정리해 주세요.');
    }
  }
}

export async function getDraft(userId: string, memoId: string | null): Promise<MemoDraft | null> {
  try {
    const db = await openDb();
    const res = await new Promise<MemoDraft | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(makeDraftKey(userId, memoId));
      req.onsuccess = () => resolve((req.result as MemoDraft | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return res;
  } catch {
    return null;
  }
}

/** The latest draft of a memo that never reached the server. */
export async function getLatestNewDraft(userId: string, inUse: Set<string>): Promise<MemoDraft | null> {
  const drafts = (await listUserDrafts(userId)).filter((d) => d.memoId === null && !inUse.has(d.key));
  return drafts.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}

export async function deleteDraft(key: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore cleanup errors
  }
}

export async function listUserDrafts(userId: string): Promise<MemoDraft[]> {
  try {
    const db = await openDb();
    const res = await new Promise<MemoDraft[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const idx = tx.objectStore(STORE_NAME).index('userId');
      const req = idx.getAll(userId);
      req.onsuccess = () => resolve((req.result as MemoDraft[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return res;
  } catch {
    return [];
  }
}

export async function clearUserDrafts(userId: string): Promise<void> {
  try {
    const drafts = await listUserDrafts(userId);
    if (drafts.length === 0) return;
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const d of drafts) store.delete(d.key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore
  }
}
