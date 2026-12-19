import type { TagNode, TagRecord } from './types.js';

export const MAX_TAG_DEPTH = 8;
export const MAX_TAG_SEGMENT_LENGTH = 64;

// eslint-disable-next-line no-control-regex
const FORBIDDEN_SEGMENT_CHARS = /[#\s\\<>:"|?*\u0000-\u001F\u007F]/;
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const PURE_NUMBER_HASH_RE = /^#\d+$/;

export function isHexColor(token: string): boolean {
  return HEX_COLOR_RE.test(token);
}

export function normalizeTagSegment(raw: string): string {
  return raw.normalize('NFKC').trim().toLowerCase();
}

export interface ParsedTagPath {
  valid: boolean;
  segments: string[];
  normalizedSegments: string[];
  displayPath: string;
  normalizedPath: string;
  error?: string;
}

export function parseTagPath(raw: string): ParsedTagPath {
  const trimmed = raw.trim().replace(/^#+/, '');
  if (!trimmed) {
    return {
      valid: false,
      segments: [],
      normalizedSegments: [],
      displayPath: '',
      normalizedPath: '',
      error: '태그 이름이 비어 있습니다.',
    };
  }

  if (trimmed.startsWith('/') || trimmed.endsWith('/') || trimmed.includes('//')) {
    return {
      valid: false,
      segments: [],
      normalizedSegments: [],
      displayPath: trimmed,
      normalizedPath: '',
      error: '태그 경로에 빈 구간(/)이 있습니다.',
    };
  }

  const rawSegments = trimmed.split('/');
  if (rawSegments.length > MAX_TAG_DEPTH) {
    return {
      valid: false,
      segments: [],
      normalizedSegments: [],
      displayPath: trimmed,
      normalizedPath: '',
      error: `태그는 최대 ${MAX_TAG_DEPTH}단계까지 지원합니다.`,
    };
  }

  const segments: string[] = [];
  const normalizedSegments: string[] = [];

  for (const seg of rawSegments) {
    const clean = seg.trim();
    if (!clean) {
      return {
        valid: false,
        segments: [],
        normalizedSegments: [],
        displayPath: trimmed,
        normalizedPath: '',
        error: '태그 경로에 빈 구간이 있습니다.',
      };
    }
    if (clean === '.' || clean === '..') {
      return {
        valid: false,
        segments: [],
        normalizedSegments: [],
        displayPath: trimmed,
        normalizedPath: '',
        error: '태그 이름에 . 또는 ..은 사용할 수 없습니다.',
      };
    }
    if (clean.length > MAX_TAG_SEGMENT_LENGTH) {
      return {
        valid: false,
        segments: [],
        normalizedSegments: [],
        displayPath: trimmed,
        normalizedPath: '',
        error: `태그 이름은 ${MAX_TAG_SEGMENT_LENGTH}자 이하이어야 합니다.`,
      };
    }
    if (FORBIDDEN_SEGMENT_CHARS.test(clean)) {
      return {
        valid: false,
        segments: [],
        normalizedSegments: [],
        displayPath: trimmed,
        normalizedPath: '',
        error: '태그 이름에 사용할 수 없는 문자가 포함되어 있습니다.',
      };
    }
    segments.push(clean);
    normalizedSegments.push(normalizeTagSegment(clean));
  }

  return {
    valid: true,
    segments,
    normalizedSegments,
    displayPath: segments.join('/'),
    normalizedPath: normalizedSegments.join('/'),
  };
}

export interface BatchParsedTagPaths {
  validPaths: ParsedTagPath[];
  errors: Array<{ input: string; error: string }>;
}

/**
 * Parses a newline- or comma-separated list (or string array) of hashtag paths,
 * deduplicating by normalizedPath while preserving input order.
 */
export function parseBatchTagPaths(input: string | string[]): BatchParsedTagPaths {
  const rawItems = Array.isArray(input) ? input : [input];
  const tokens: string[] = [];
  for (const item of rawItems) {
    for (const part of item.split(/[\r\n,]+/)) {
      const trimmed = part.trim();
      if (trimmed) tokens.push(trimmed);
    }
  }

  const validPaths: ParsedTagPath[] = [];
  const errors: Array<{ input: string; error: string }> = [];
  const seen = new Set<string>();

  for (const token of tokens) {
    const parsed = parseTagPath(token);
    if (!parsed.valid) {
      errors.push({ input: token, error: parsed.error ?? '유효하지 않은 태그 경로입니다.' });
      continue;
    }
    if (!seen.has(parsed.normalizedPath)) {
      seen.add(parsed.normalizedPath);
      validPaths.push(parsed);
    }
  }

  return { validPaths, errors };
}

/**
 * Extracts hashtag paths from plain text (already excluding code blocks, URLs, HTML attributes).
 * Matches # followed by non-whitespace, non-punctuation-only Unicode segments separated by '/'.
 */
const HASHTAG_TEXT_RE =
  /(^|[\s([{"'.,!?;:])#([\p{L}\p{N}_\-+]+(?:\/[\p{L}\p{N}_\-+]+)*)/gu;

export function extractHashtagsFromPlainText(text: string): string[] {
  // Strip URLs so fragments like https://example.com/page#section are ignored
  const withoutUrls = text.replace(/https?:\/\/\S+|www\.\S+/gi, ' ');
  const results: string[] = [];
  const seen = new Set<string>();

  for (const match of withoutUrls.matchAll(HASHTAG_TEXT_RE)) {
    const rawBody = match[2];
    if (!rawBody) continue;
    const token = `#${rawBody}`;
    // Skip CSS hex colors like #fff or #1a2b3c
    if (isHexColor(token)) continue;
    // Skip bare numeric issue/color references like #123 only? Wait: spec mentions #201 as search,
    // allow #201호 (has Korean), skip nothing if valid? Wait: #123 could be intentional, keep except hex.
    void PURE_NUMBER_HASH_RE;

    const parsed = parseTagPath(rawBody);
    if (parsed.valid && !seen.has(parsed.normalizedPath)) {
      seen.add(parsed.normalizedPath);
      results.push(parsed.displayPath);
    }
  }
  return results;
}

export function buildTagPathMap(tags: Array<{ id: string; parentId: string | null; name: string }>): Map<string, string> {
  const byId = new Map(tags.map((t) => [t.id, t]));
  const cache = new Map<string, string>();

  function resolve(id: string, visiting = new Set<string>()): string {
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    const tag = byId.get(id);
    if (!tag) return '';
    if (visiting.has(id)) return tag.name;
    visiting.add(id);
    const path = tag.parentId ? `${resolve(tag.parentId, visiting)}/${tag.name}` : tag.name;
    cache.set(id, path);
    return path;
  }

  for (const t of tags) {
    resolve(t.id);
  }
  return cache;
}

export function buildTagTree(tags: TagRecord[]): TagNode[] {
  const nodes = new Map<string, TagNode>();
  for (const t of tags) {
    nodes.set(t.id, { ...t, children: [] });
  }
  const roots: TagNode[] = [];
  for (const node of nodes.values()) {
    if (node.parentId && nodes.has(node.parentId)) {
      nodes.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortNodes = (list: TagNode[]) => {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ko'));
    for (const item of list) {
      sortNodes(item.children);
    }
  };
  sortNodes(roots);
  return roots;
}

export function isDescendantTag(
  tags: Array<{ id: string; parentId: string | null }>,
  candidateId: string,
  ancestorId: string,
): boolean {
  if (candidateId === ancestorId) return true;
  const byId = new Map(tags.map((t) => [t.id, t]));
  let current = byId.get(candidateId);
  const visited = new Set<string>();
  while (current && current.parentId) {
    if (current.parentId === ancestorId) return true;
    if (visited.has(current.parentId)) break;
    visited.add(current.parentId);
    current = byId.get(current.parentId);
  }
  return false;
}

export function getTagDepth(
  tags: Array<{ id: string; parentId: string | null }>,
  tagId: string | null,
): number {
  if (!tagId) return 0;
  const byId = new Map(tags.map((t) => [t.id, t]));
  let depth = 0;
  let current = byId.get(tagId);
  const visited = new Set<string>();
  while (current) {
    depth += 1;
    if (!current.parentId || visited.has(current.parentId)) break;
    visited.add(current.parentId);
    current = byId.get(current.parentId);
  }
  return depth;
}

export function getSubtreeHeight(
  tags: Array<{ id: string; parentId: string | null }>,
  rootId: string,
): number {
  const childrenMap = new Map<string, string[]>();
  for (const t of tags) {
    if (t.parentId) {
      const arr = childrenMap.get(t.parentId) ?? [];
      arr.push(t.id);
      childrenMap.set(t.parentId, arr);
    }
  }
  const visited = new Set<string>();
  function dfs(id: string): number {
    if (visited.has(id)) return 0;
    visited.add(id);
    const children = childrenMap.get(id) ?? [];
    if (children.length === 0) return 1;
    let maxChild = 0;
    for (const c of children) {
      maxChild = Math.max(maxChild, dfs(c));
    }
    return 1 + maxChild;
  }
  return dfs(rootId);
}
