import { describe, expect, it } from 'vitest';
import {
  deriveAutoTitle,
  extractPlainText,
  extractTagsFromHtml,
  hasMeaningfulContent,
  sanitizeMemoHtml,
  stripStandaloneHashtagBlocks,
} from '../apps/api/src/security/sanitize.js';
import { sniffMimeType } from '../apps/api/src/services/attachments.js';

describe('HTML sanitization and extraction', () => {
  it('strips scripts, event handlers, javascript URLs, and external/base64 images', () => {
    const dirty = `
      <p onclick="alert(1)">안전한 텍스트</p>
      <script>alert('xss')</script>
      <iframe src="https://evil.test"></iframe>
      <a href="javascript:alert(1)">악성 링크</a>
      <a href="https://example.com">정상 링크</a>
      <img src="https://evil.test/track.png" />
      <img src="data:image/png;base64,AAAA" />
      <img data-attachment-id="11111111-2222-4333-8444-555555555555" src="/api/v1/attachments/11111111-2222-4333-8444-555555555555/content" alt="ok" />
    `;
    const clean = sanitizeMemoHtml(dirty);
    expect(clean).toContain('안전한 텍스트');
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('<iframe');
    expect(clean).not.toContain('javascript:');
    expect(clean).not.toContain('evil.test');
    expect(clean).not.toContain('data:image');
    expect(clean).toContain('data-attachment-id="11111111-2222-4333-8444-555555555555"');
    // Stored HTML must NOT keep `src` on logical attachment images
    expect(clean).not.toContain('src="/api/v1/attachments');
  });

  it('preserves formatting, checklists, and tables', () => {
    const html = `
      <h2>제목</h2>
      <ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>완료</p></li></ul>
      <table><tbody><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>
    `;
    const clean = sanitizeMemoHtml(html);
    expect(clean).toContain('<h2>제목</h2>');
    expect(clean).toContain('data-checked="true"');
    expect(clean).toContain('<table>');
    const text = extractPlainText(clean);
    expect(text).toContain('[x] 완료');
    expect(text).toContain('A | B');
  });

  it('ignores hashtags inside code and pre blocks', () => {
    const html = '<p>정상 #태그1 <code>#코드태그</code></p><pre><code>#블록태그</code></pre>';
    const extracted = extractTagsFromHtml(html);
    expect(extracted.tagPaths).toEqual(['태그1']);
  });

  it('rejects formatting-only empty documents but allows attachment-only', () => {
    expect(hasMeaningfulContent('<p><br></p><p>   </p>', 0)).toBe(false);
    expect(hasMeaningfulContent('<p></p>', 1)).toBe(true);
  });

  it('derives auto-title in priority order: line -> URL -> filename -> date', () => {
    const now = new Date('2026-12-17T09:05:00Z');
    expect(deriveAutoTitle('<p>첫 줄</p><p>둘째 줄</p>', '첫 줄\n둘째 줄', 'a.png', now)).toBe('첫 줄');
    expect(deriveAutoTitle('<p><a href="https://example.com/guide">가이드</a></p>', '가이드', null, now)).toBe('가이드');
    expect(deriveAutoTitle('<p></p>', '', '영수증.jpg', now)).toBe('영수증.jpg');
    expect(deriveAutoTitle('<p></p>', '', null, now)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it('sniffs MIME types and neutralizes SVG/HTML uploads', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(sniffMimeType(png, 'application/octet-stream', 'pic.png')).toBe('image/png');
    expect(sniffMimeType(Buffer.from('<svg></svg>'), 'image/svg+xml', 'x.svg')).toBe('application/octet-stream');
    expect(sniffMimeType(Buffer.from('<html></html>'), 'text/html', 'x.html')).toBe('text/plain');
  });

  it('strips standalone hashtag-only blocks while preserving inline prose hashtags', () => {
    const html =
      '<p><span data-type="hashtag" data-tag-id="11111111-1111-4111-8111-111111111111" data-tag-path="자료">#자료</span></p>' +
      '<h1><strong><span data-type="hashtag" data-tag-id="22222222-2222-4222-8222-222222222222" data-tag-path="자료/웃긴이야기">#자료/웃긴이야기</span></strong></h1>' +
      '<p>오늘 본 <span data-type="hashtag" data-tag-id="33333333-3333-4333-8333-333333333333" data-tag-path="연애">#연애</span> 요약</p>';
    const stripped = stripStandaloneHashtagBlocks(html);
    expect(stripped).not.toContain('#자료');
    expect(stripped).not.toContain('자료/웃긴이야기');
    expect(stripped).toContain('오늘 본');
    expect(stripped).toContain('#연애');
    expect(stripped).toContain('요약');
  });
});
