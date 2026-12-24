import { MemoAutosaver } from '@nuni-moa/core';

export {
  isEmptyPayload,
  MemoAutosaver,
  normalizeHtml,
  payloadKey,
  type AutosaverOptions,
  type FlushOptions,
  type MemoSavePayload,
  type SaveRequest,
  type SaveStatus,
} from '@nuni-moa/core';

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
