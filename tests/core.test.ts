import { describe, expect, it } from 'vitest';
import {
  canonicalizeMemoForHash,
  extractHashtagsFromPlainText,
  MAX_TAG_DEPTH,
  normalizeTagSegment,
  parseBatchTagPaths,
  parseTagPath,
} from '@nuni-moa/core';

describe('@nuni-moa/core tags', () => {
  it('parses valid 4-level and 8-level Korean paths and rejects 9-level', () => {
    const p4 = parseTagPath('#생활/부동산/트라움/201호');
    expect(p4.valid).toBe(true);
    expect(p4.segments).toEqual(['생활', '부동산', '트라움', '201호']);
    expect(p4.displayPath).toBe('생활/부동산/트라움/201호');

    const p8 = parseTagPath('a/b/c/d/e/f/g/h');
    expect(p8.valid).toBe(true);
    expect(p8.segments).toHaveLength(MAX_TAG_DEPTH);

    const p9 = parseTagPath('a/b/c/d/e/f/g/h/i');
    expect(p9.valid).toBe(false);
    expect(p9.error).toContain('8단계');
  });

  it('rejects empty segments and invalid characters', () => {
    expect(parseTagPath('')).toMatchObject({ valid: false });
    expect(parseTagPath('a//b')).toMatchObject({ valid: false });
    expect(parseTagPath('/a/b')).toMatchObject({ valid: false });
    expect(parseTagPath('a/b/')).toMatchObject({ valid: false });
    expect(parseTagPath('a/../b')).toMatchObject({ valid: false });
    expect(parseTagPath('a/b:c')).toMatchObject({ valid: false });
  });

  it('normalizes Unicode NFKC and case while preserving display name', () => {
    expect(normalizeTagSegment('  ＡＢＣ  ')).toBe('abc');
    const parsed = parseTagPath('Work/Project-A');
    expect(parsed.displayPath).toBe('Work/Project-A');
    expect(parsed.normalizedPath).toBe('work/project-a');
  });

  it('extracts hashtags while ignoring URL fragments and CSS hex colors', () => {
    const text =
      '참고 https://example.com/doc#section-2 색상은 #fff #1a2b3c 그리고 #생활/부동산/트라움/201호 와 #메모_1';
    expect(extractHashtagsFromPlainText(text)).toEqual(['생활/부동산/트라움/201호', '메모_1']);
  });

  it('parses batch preset tag paths across newlines/commas with deduplication and error reporting', () => {
    const res = parseBatchTagPaths('#업무/기획\n#업무/회의록, 생활/부동산/201호\n업무/기획');
    expect(res.errors).toEqual([]);
    expect(res.validPaths.map((p) => p.displayPath)).toEqual([
      '업무/기획',
      '업무/회의록',
      '생활/부동산/201호',
    ]);

    const bad = parseBatchTagPaths(['#정상/경로', '#a//b', '1/2/3/4/5/6/7/8/9']);
    expect(bad.validPaths.map((p) => p.displayPath)).toEqual(['정상/경로']);
    expect(bad.errors).toHaveLength(2);
  });
});

describe('@nuni-moa/core canonical hash', () => {
  it('produces identical canonical JSON across CRLF/LF and tag ordering', () => {
    const a = canonicalizeMemoForHash({
      customTitle: '테스트',
      contentHtml: '<p>안녕</p>\r\n  <p>하세요</p>',
      tagPaths: ['업무/회의', '공유'],
      attachments: [
        { sha256: 'AAAA', sortOrder: 1, isInline: false },
        { sha256: 'bbbb', sortOrder: 0, isInline: true },
      ],
    });
    const b = canonicalizeMemoForHash({
      customTitle: '테스트',
      contentHtml: '<p>안녕</p>\n<p>하세요</p>',
      tagPaths: ['공유', '업무/회의'],
      attachments: [
        { sha256: 'BBBB', sortOrder: 0, isInline: true },
        { sha256: 'aaaa', sortOrder: 1, isInline: false },
      ],
    });
    expect(a).toBe(b);
  });
});
