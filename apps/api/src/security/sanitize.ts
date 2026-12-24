import sanitizeHtml from 'sanitize-html';
import * as cheerio from 'cheerio';
import {
  extractHashtagsFromPlainText,
  formatFallbackDateTitle,
  isValidUuid,
} from '@nuni-moa/core';

const SAFE_COLOR_RE =
  /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(?:0|1|0?\.\d+)\s*\)|transparent|inherit)$/;
const SAFE_FONT_SIZE_RE = /^(?:1[0-9]|2[0-9]|3[0-6])(?:px)$|^(?:0\.[789]|1(?:\.[0-9]+)?|2(?:\.[0-5])?)(?:em|rem)$/;
const SAFE_ALIGN_RE = /^(?:left|center|right|justify)$/;
const SAFE_WIDTH_RE = /^\d{1,4}(?:px|%)$/;

export function sanitizeMemoHtml(rawHtml: string): string {
  const cleaned = sanitizeHtml(rawHtml ?? '', {
    allowedTags: [
      'h1',
      'h2',
      'h3',
      'p',
      'br',
      'hr',
      'strong',
      'b',
      'em',
      'i',
      'u',
      's',
      'del',
      'strike',
      'sub',
      'sup',
      'blockquote',
      'pre',
      'code',
      'ul',
      'ol',
      'li',
      'label',
      'input',
      'div',
      'span',
      'mark',
      'a',
      'img',
      'table',
      'colgroup',
      'col',
      'thead',
      'tbody',
      'tfoot',
      'tr',
      'th',
      'td',
    ],
    allowedAttributes: {
      '*': ['style'],
      a: ['href', 'target', 'rel'],
      img: ['alt', 'title', 'width', 'height', 'data-attachment-id', 'data-width', 'data-align'],
      code: ['class'],
      pre: ['class'],
      ul: ['data-type'],
      li: ['data-type', 'data-checked'],
      input: ['type', 'checked'],
      span: ['data-type', 'data-tag-id', 'data-tag-path', 'style'],
      mark: ['data-color', 'style'],
      th: ['colspan', 'rowspan', 'colwidth', 'style'],
      td: ['colspan', 'rowspan', 'colwidth', 'style'],
      col: ['style'],
    },
    allowedStyles: {
      '*': {
        'text-align': [SAFE_ALIGN_RE],
        color: [SAFE_COLOR_RE],
        'background-color': [SAFE_COLOR_RE],
        'font-size': [SAFE_FONT_SIZE_RE],
        width: [SAFE_WIDTH_RE],
        'min-width': [SAFE_WIDTH_RE],
      },
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: {
      a: ['http', 'https', 'mailto'],
      img: [], // Never allow external URLs or data: Base64 in stored img src
    },
    allowProtocolRelative: false,
    enforceHtmlBoundary: true,
    disallowedTagsMode: 'discard',
    transformTags: {
      a: (tagName, attribs) => {
        const href = (attribs.href ?? '').trim();
        if (!href || /^(?:javascript|vbscript|data):/i.test(href)) {
          return { tagName: 'span', attribs: {} as Record<string, string> };
        }
        const next: Record<string, string> = {
          href,
          target: '_blank',
          rel: 'noopener noreferrer nofollow',
        };
        return { tagName, attribs: next };
      },
      input: (tagName, attribs) => {
        // Only allow checkbox inputs inside Tiptap task items
        if (attribs.type !== 'checkbox') {
          return { tagName: 'span', attribs: {} as Record<string, string> };
        }
        const next: Record<string, string> = { type: 'checkbox' };
        if (attribs.checked !== undefined) next.checked = 'checked';
        return { tagName, attribs: next };
      },
      img: (tagName, attribs) => {
        const attId = (attribs['data-attachment-id'] ?? '').trim();
        if (!attId || !isValidUuid(attId)) {
          // Block arbitrary external images or permanent data: URIs
          return { tagName: 'span', attribs: {} as Record<string, string> };
        }
        const next: Record<string, string> = { 'data-attachment-id': attId };
        if (attribs.alt) next.alt = attribs.alt.slice(0, 300);
        if (attribs.title) next.title = attribs.title.slice(0, 300);
        if (attribs.width && /^\d{1,4}$/.test(attribs.width)) next.width = attribs.width;
        if (attribs['data-width'] && SAFE_WIDTH_RE.test(attribs['data-width'])) {
          next['data-width'] = attribs['data-width'];
        }
        return { tagName, attribs: next };
      },
      code: (tagName, attribs) => {
        const cls = attribs.class ?? '';
        const safe = /^language-[a-z0-9_+-]{1,32}$/i.test(cls) ? cls : '';
        const next: Record<string, string> = safe ? { class: safe } : {};
        return { tagName, attribs: next };
      },
      span: (tagName, attribs) => {
        if (attribs['data-type'] === 'hashtag') {
          const next: Record<string, string> = { 'data-type': 'hashtag' };
          if (attribs['data-tag-id'] && isValidUuid(attribs['data-tag-id'])) {
            next['data-tag-id'] = attribs['data-tag-id'];
          }
          if (attribs['data-tag-path']) {
            next['data-tag-path'] = attribs['data-tag-path'].slice(0, 520);
          }
          return { tagName, attribs: next };
        }
        const next: Record<string, string> = {};
        if (attribs.style) next.style = attribs.style;
        return { tagName, attribs: next };
      },
    },
  });

  // Remove empty <span></span> created when dropping disallowed elements
  const $ = cheerio.load(`<div id="__moa_root__">${cleaned}</div>`, null, false);
  const root = $('#__moa_root__');
  root.find('span').each((_, el) => {
    const $el = $(el);
    if (
      Object.keys(el.attribs ?? {}).length === 0 &&
      $el.children().length === 0 &&
      $el.text() === ''
    ) {
      $el.remove();
    }
  });
  // Normalize <img> without src (always stored without src)
  root.find('img').each((_, el) => {
    $(el).removeAttr('src');
  });

  return root.html() ?? '';
}

export function extractInlineAttachmentIds(sanitizedHtml: string): string[] {
  const $ = cheerio.load(`<div id="__moa_root__">${sanitizedHtml}</div>`, null, false);
  const ids: string[] = [];
  const seen = new Set<string>();
  $('#__moa_root__ img[data-attachment-id]').each((_, el) => {
    const id = $(el).attr('data-attachment-id')?.trim();
    if (id && isValidUuid(id) && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  });
  return ids;
}

export interface ExtractedBodyTags {
  tagIds: string[];
  tagPaths: string[];
}

export function extractTagsFromHtml(sanitizedHtml: string, opts: { plainText?: boolean } = {}): ExtractedBodyTags {
  const $ = cheerio.load(`<div id="__moa_root__">${sanitizedHtml}</div>`, null, false);
  const root = $('#__moa_root__');
  const tagIds = new Set<string>();
  const tagPaths = new Set<string>();

  // 1. Structured hashtag nodes
  root.find('span[data-type="hashtag"]').each((_, el) => {
    const $el = $(el);
    const id = $el.attr('data-tag-id')?.trim();
    const p = $el.attr('data-tag-path')?.trim() || $el.text().trim().replace(/^#+/, '');
    if (id && isValidUuid(id)) {
      tagIds.add(id);
    } else if (p) {
      tagPaths.add(p);
    }
    // Remove from DOM clone before plain-text scan so we don't double-parse or resurrect deleted tags
    $el.replaceWith(' ');
  });

  if (opts.plainText === false) {
    return { tagIds: [...tagIds], tagPaths: [...tagPaths] };
  }

  // 2. Remove code, pre, and links before plain-text hashtag scan
  root.find('pre, code').remove();
  root.find('a').each((_, el) => {
    const $a = $(el);
    // Replace URL-like text with space so URL fragments aren't parsed as hashtags
    const text = $a.text();
    if (/https?:\/\/|www\./i.test(text)) {
      $a.replaceWith(' ');
    }
  });

  // 3. Plain-text hashtags (e.g., uncommitted hashtag typed at the end before saving)
  const plain = htmlNodeToText($, root);
  for (const p of extractHashtagsFromPlainText(plain)) {
    tagPaths.add(p);
  }

  return {
    tagIds: [...tagIds],
    tagPaths: [...tagPaths],
  };
}

/**
 * Replaces plain-text hashtags in HTML (outside pre/code/a/existing hashtag spans)
 * with structured <span data-type="hashtag" data-tag-id="..." data-tag-path="...">#path</span>.
 */
export function bindHashtagNodesInHtml(
  sanitizedHtml: string,
  tagByNormalizedPath: Map<string, { id: string; fullPath: string }>,
  tagById: Map<string, { id: string; fullPath: string }>,
  opts: { plainText?: boolean } = {},
): string {
  const $ = cheerio.load(`<div id="__moa_root__">${sanitizedHtml}</div>`, null, false);
  const root = $('#__moa_root__');

  // Update existing structured hashtag spans
  root.find('span[data-type="hashtag"]').each((_, el) => {
    const $el = $(el);
    const id = $el.attr('data-tag-id')?.trim();
    if (id && tagById.has(id)) {
      const info = tagById.get(id)!;
      $el.attr('data-tag-id', info.id);
      $el.attr('data-tag-path', info.fullPath);
      $el.text(`#${info.fullPath}`);
      return;
    }
    const rawPath = ($el.attr('data-tag-path') ?? $el.text()).trim().replace(/^#+/, '');
    const norm = rawPath.normalize('NFKC').trim().toLowerCase();
    const resolved = tagByNormalizedPath.get(norm);
    if (resolved) {
      $el.attr('data-tag-id', resolved.id);
      $el.attr('data-tag-path', resolved.fullPath);
      $el.text(`#${resolved.fullPath}`);
    } else if (id) {
      // Deleted tag: convert back to plain text without re-creating tag node (prevents resurrection on re-edit)
      // Wait: strip leading '#' or keep as plain non-node? Keep as span without hashtag? Actually removing tag chip text
      // or keeping neutral text; spec says "삭제한 태그가 과거 문자열에서 자동 부활하지 않도록 한다."
      $el.remove();
    }
  });

  // Replace plain-text hashtags in text nodes outside pre, code, a, span[data-type="hashtag"]
  const hashtagRe = /(^|[\s([{"'.,!?;:])#([\p{L}\p{N}_\-+]+(?:\/[\p{L}\p{N}_\-+]+)*)/gu;

  function walk(node: ReturnType<typeof $>) {
    node.contents().each((_, child) => {
      if (child.type === 'tag') {
        const tag = child.tagName.toLowerCase();
        if (tag === 'pre' || tag === 'code' || tag === 'a') return;
        if (tag === 'span' && child.attribs?.['data-type'] === 'hashtag') return;
        walk($(child));
      } else if (child.type === 'text') {
        const text = child.data ?? '';
        if (!text.includes('#')) return;
        let replaced = false;
        const htmlParts = text.replace(hashtagRe, (full, prefix: string, body: string) => {
          const norm = body.normalize('NFKC').trim().toLowerCase();
          const info = tagByNormalizedPath.get(norm);
          if (!info) return escapeHtml(full);
          replaced = true;
          return `${escapeHtml(prefix)}<span data-type="hashtag" data-tag-id="${escapeAttr(info.id)}" data-tag-path="${escapeAttr(info.fullPath)}">#${escapeHtml(info.fullPath)}</span>`;
        });
        if (replaced) {
          $(child).replaceWith(htmlParts);
        }
      }
    });
  }

  if (opts.plainText !== false) walk(root);
  return root.html() ?? '';
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}

function htmlNodeToText($: cheerio.CheerioAPI, root: ReturnType<typeof $>): string {
  const lines: string[] = [];
  let current = '';

  const flush = () => {
    const trimmed = current.replace(/[ \t]+/g, ' ').trim();
    if (trimmed) lines.push(trimmed);
    current = '';
  };

  function visit(node: ReturnType<typeof $>) {
    node.contents().each((_, child) => {
      if (child.type === 'text') {
        current += child.data ?? '';
        return;
      }
      if (child.type !== 'tag') return;
      const tag = child.tagName.toLowerCase();
      const $c = $(child);
      if (tag === 'br') {
        flush();
      } else if (tag === 'td' || tag === 'th') {
        visit($c);
        current += ' | ';
      } else if (tag === 'tr') {
        visit($c);
        current = current.replace(/\s*\|\s*$/, '');
        flush();
      } else if (tag === 'li') {
        const checked = $c.attr('data-checked');
        const prefix = checked === 'true' ? '[x] ' : checked === 'false' ? '[ ] ' : '';
        if (prefix) current += prefix;
        visit($c);
        flush();
      } else if (
        ['p', 'div', 'h1', 'h2', 'h3', 'blockquote', 'pre', 'hr', 'ul', 'ol', 'table'].includes(tag)
      ) {
        if (current !== '[x] ' && current !== '[ ] ') flush();
        visit($c);
        flush();
      } else {
        visit($c);
      }
    });
  }

  visit(root);
  flush();
  return lines.join('\n');
}

export function extractPlainText(sanitizedHtml: string): string {
  const $ = cheerio.load(`<div id="__moa_root__">${sanitizedHtml}</div>`, null, false);
  return htmlNodeToText($, $('#__moa_root__'));
}

export function hasMeaningfulContent(sanitizedHtml: string, attachmentCount: number): boolean {
  if (attachmentCount > 0) return true;
  if (extractInlineAttachmentIds(sanitizedHtml).length > 0) return true;
  const text = extractPlainText(sanitizedHtml).replace(/\u00A0/g, ' ').trim();
  return text.length > 0;
}

export function deriveAutoTitle(
  sanitizedHtml: string,
  plainText: string,
  firstFilename: string | null,
  createdAt: Date,
): string {
  // 1. First meaningful line (prefer text excluding bare hashtag-only lines if another exists)
  const lines = plainText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    // Strip URLs only if checking for non-URL text
    const withoutTags = line.replace(/#[\p{L}\p{N}_\-+]+(?:\/[\p{L}\p{N}_\-+]+)*/gu, '').trim();
    if (withoutTags && !/^https?:\/\/\S+$/i.test(withoutTags)) {
      return withoutTags.slice(0, 120);
    }
  }

  // 2. URL display text or hostname
  const $ = cheerio.load(`<div id="__moa_root__">${sanitizedHtml}</div>`, null, false);
  const firstLink = $('#__moa_root__ a[href]').first();
  if (firstLink.length > 0) {
    const label = firstLink.text().trim();
    const href = firstLink.attr('href') ?? '';
    if (label && label !== href) return label.slice(0, 120);
    try {
      const u = new URL(href);
      return `${u.hostname}${u.pathname !== '/' ? u.pathname : ''}`.slice(0, 120);
    } catch {
      return href.slice(0, 120);
    }
  }

  // Check raw URL in text
  for (const line of lines) {
    const urlMatch = line.match(/https?:\/\/\S+/i);
    if (urlMatch) {
      try {
        const u = new URL(urlMatch[0]);
        return `${u.hostname}${u.pathname !== '/' ? u.pathname : ''}`.slice(0, 120);
      } catch {
        return urlMatch[0].slice(0, 120);
      }
    }
  }

  // If there was a hashtag-only line
  if (lines[0]) {
    return lines[0].slice(0, 120);
  }

  // 3. First filename
  if (firstFilename && firstFilename.trim()) {
    return firstFilename.trim().slice(0, 120);
  }

  // 4. Fallback date
  return formatFallbackDateTitle(createdAt);
}

/**
 * Strips any <img data-attachment-id="..."> whose ID is not in allowedIds (prevents referencing other users' files).
 */
export function filterAllowedAttachmentImages(sanitizedHtml: string, allowedIds: Set<string>): string {
  const $ = cheerio.load(`<div id="__moa_root__">${sanitizedHtml}</div>`, null, false);
  $('#__moa_root__ img[data-attachment-id]').each((_, el) => {
    const id = $(el).attr('data-attachment-id')?.trim();
    if (!id || !allowedIds.has(id)) {
      $(el).remove();
    }
  });
  return $('#__moa_root__').html() ?? '';
}

/**
 * Removes a specific hashtag node by tagId from stored HTML, or updates its display path on rename/move.
 */
export function updateHashtagInHtml(
  sanitizedHtml: string,
  tagId: string,
  newFullPath: string | null,
): string {
  const $ = cheerio.load(`<div id="__moa_root__">${sanitizedHtml}</div>`, null, false);
  $(`#__moa_root__ span[data-type="hashtag"][data-tag-id="${tagId}"]`).each((_, el) => {
    if (newFullPath === null) {
      $(el).remove();
    } else {
      $(el).attr('data-tag-path', newFullPath);
      $(el).text(`#${newFullPath}`);
    }
  });
  return $('#__moa_root__').html() ?? '';
}

export function replaceHashtagIdInHtml(
  sanitizedHtml: string,
  fromTagId: string,
  toTagId: string,
  toFullPath: string,
): string {
  const $ = cheerio.load(`<div id="__moa_root__">${sanitizedHtml}</div>`, null, false);
  $(`#__moa_root__ span[data-type="hashtag"][data-tag-id="${fromTagId}"]`).each((_, el) => {
    $(el).attr('data-tag-id', toTagId);
    $(el).attr('data-tag-path', toFullPath);
    $(el).text(`#${toFullPath}`);
  });
  return $('#__moa_root__').html() ?? '';
}

/**
 * Removes top-level paragraph/heading/div blocks that contain ONLY structured hashtag nodes
 * (and whitespace / <br>), so standalone classification tags are promoted cleanly to the top chip bar
 * while hashtags written inside prose sentences stay inline.
 */
export function stripStandaloneHashtagBlocks(boundHtml: string): string {
  const $ = cheerio.load(`<div id="__moa_root__">${boundHtml}</div>`, null, false);
  const root = $('#__moa_root__');

  function inspectOnlyHashtags(node: ReturnType<typeof $>): { hasHashtag: boolean; onlyHashtags: boolean } {
    let hasHashtag = false;
    let onlyHashtags = true;

    node.contents().each((_, child) => {
      if (!onlyHashtags) return;
      if (child.type === 'text') {
        const cleaned = (child.data ?? '').replace(/\u00A0/g, ' ').trim();
        if (cleaned.length > 0) {
          onlyHashtags = false;
        }
        return;
      }
      if (child.type !== 'tag') return;
      const tag = child.tagName.toLowerCase();
      if (tag === 'br') return;
      if (tag === 'span' && child.attribs?.['data-type'] === 'hashtag') {
        hasHashtag = true;
        return;
      }
      if (['strong', 'b', 'em', 'i', 'u', 's', 'span', 'mark'].includes(tag)) {
        const sub = inspectOnlyHashtags($(child));
        if (!sub.onlyHashtags) onlyHashtags = false;
        if (sub.hasHashtag) hasHashtag = true;
        return;
      }
      // Any other element (img, a, table, code, etc.) means this block is NOT hashtag-only
      onlyHashtags = false;
    });

    return { hasHashtag, onlyHashtags };
  }

  root.children('p, div, h1, h2, h3').each((_, el) => {
    const $el = $(el);
    const { hasHashtag, onlyHashtags } = inspectOnlyHashtags($el);
    if (hasHashtag && onlyHashtags) {
      $el.remove();
    }
  });

  return root.html() ?? '';
}
