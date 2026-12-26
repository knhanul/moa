import type { TagRecord } from '@nuni-moa/core';

/** Drag data type of a sidebar folder: dropped on a folder it moves, on a memo it is assigned. */
export const TAG_DRAG_TYPE = 'application/x-moa-tag';

/**
 * Returns the set of tag IDs that act as "folders":
 * - nested path (contains '/')
 * - explicitly created as a manual folder (isManual)
 * - has at least one child tag
 *
 * Flat, auto-created single tags (e.g., #연애 written inline) are treated as topic tags.
 */
export function buildFolderTagIds(flatTags: TagRecord[]): Set<string> {
  const parents = new Set<string>();
  for (const t of flatTags) {
    if (t.parentId) parents.add(t.parentId);
  }
  const folders = new Set<string>();
  for (const t of flatTags) {
    if (Boolean(t.isRegistered) || t.isManual || t.fullPath.includes('/') || parents.has(t.id)) {
      folders.add(t.id);
    }
  }
  return folders;
}

export function splitTagPath(fullPath: string): { parent: string | null; leaf: string } {
  const idx = fullPath.lastIndexOf('/');
  if (idx === -1) return { parent: null, leaf: fullPath };
  return {
    parent: fullPath.slice(0, idx),
    leaf: fullPath.slice(idx + 1),
  };
}
