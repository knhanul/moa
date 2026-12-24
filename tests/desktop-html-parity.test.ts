import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  bindHashtagNodesInHtml,
  deriveAutoTitle,
  extractInlineAttachmentIds,
  extractPlainText,
  extractTagsFromHtml,
  hasMeaningfulContent,
  sanitizeMemoHtml,
  stripStandaloneHashtagBlocks,
} from '../apps/api/src/security/sanitize.js';

/**
 * Windows 앱은 정화·제목·태그 규칙을 Rust로 구현한다(apps/desktop/src-tauri/src/html.rs).
 * 이 테스트는 공유 기준 파일이 서버 구현의 결과와 같은지 확인하고, Rust 테스트는 같은 파일을 읽어 비교한다.
 * 규칙을 바꿨다면: UPDATE_VECTORS=1 npx vitest run tests/desktop-html-parity.test.ts
 */
const FILE = fileURLToPath(new URL('../apps/desktop/src-tauri/tests/html-vectors.json', import.meta.url));

const TAG = '11111111-1111-4111-8111-111111111111';
const GONE = '99999999-9999-4999-8999-999999999999';
const ATT = '22222222-2222-4222-8222-222222222222';
const tag = { id: TAG, fullPath: '업무/회의' };

const INPUTS: Record<string, string> = {
  empty: '',
  'blank paragraphs': '<p></p><p><br></p><p>&nbsp;</p>',
  'korean line': '<p>안녕하세요 &amp; 반갑습니다 &lt;끝&gt;</p>',
  marks:
    '<h2 style="text-align: center">제목</h2><p><strong>굵게</strong> <em>기울임</em> <u>밑줄</u> <s>취소</s> <code>code #아님</code></p>',
  colors:
    '<p><span style="color: #fc6719; font-size: 19px">색</span> <mark data-color="#fef08a" style="background-color: #fef08a; color: inherit">강조</mark> <span style="color: rgb(1, 2, 3); position: fixed; font-size: 99px">위치</span></p>',
  'task list':
    '<ul data-type="taskList"><li data-checked="true" data-type="taskItem"><label><input type="checkbox" checked="checked"><span></span></label><div><p>완료</p></div></li><li data-checked="false" data-type="taskItem"><label><input type="checkbox"><span></span></label><div><p>남음</p></div></li></ul>',
  table:
    '<table style="min-width: 75px"><colgroup><col style="min-width: 25px"><col style="width: 120px"></colgroup><tbody><tr><th colspan="1" rowspan="1"><p>이름</p></th><th colspan="1" rowspan="1"><p>값</p></th></tr><tr><td colspan="1" rowspan="1" colwidth="120"><p>가</p></td><td colspan="1" rowspan="1"><p>1</p></td></tr></tbody></table>',
  'code block': '<pre><code class="language-js">const a = "#태그";\nif (a &lt; 1) {}</code></pre><p>뒤</p>',
  lists: '<ul><li><p>하나</p><ul><li><p>둘</p></li></ul></li></ul><ol><li><p>셋</p></li></ol><blockquote><p>인용</p></blockquote><hr>',
  links:
    '<p><a target="_blank" rel="noopener" href="https://example.com/a?b=1&amp;c=2">예시</a> <a href="mailto:a@b.co">메일</a> <a href="javascript:alert(1)">나쁨</a> <a href="//evil.test">프로토콜</a> <a href="ftp://x.test">ftp</a> <a href=" jav&#x09;ascript:alert(1)">숨김</a></p>',
  'link only': '<p><a href="https://example.com/guide/한글">https://example.com/guide/한글</a></p>',
  'raw url': '<p>https://example.com/path?q=1</p>',
  images: `<p>앞</p><img data-attachment-id="${ATT}" alt="캡처 &quot;1&quot;" data-width="50%" src="http://moa-file.localhost/${ATT}" loading="lazy" class="moa-inline-image" style="width:50%;height:auto;"><p>뒤</p><img src="https://evil.test/t.png"><img src="data:image/png;base64,AAAA"><img data-attachment-id="nope">`,
  'image only': `<img data-attachment-id="${ATT}" data-width="100%">`,
  scripts:
    '<p onclick="alert(1)">안전</p><script>alert(1)</script><style>p{}</style><iframe src="https://evil.test"></iframe><form><p>폼</p><input type="text"></form><textarea>숨은 글</textarea><svg onload="x()"></svg>',
  'unknown wrappers': '<section><article><p>본문</p></article></section><font color="red">글꼴</font>',
  'bound hashtag': `<p>오늘 <span data-type="hashtag" data-tag-id="${TAG}" data-tag-path="옛이름" class="moa-hashtag-node">#옛이름</span> 정리</p>`,
  'unbound hashtag': '<p>오늘 <span data-tag-path="업무/회의" data-type="hashtag">#업무/회의</span> 정리</p>',
  'new hashtag': '<p>메모 <span data-tag-path="새폴더/하위" data-type="hashtag">#새폴더/하위</span></p>',
  'deleted hashtag': `<p>지운 <span data-type="hashtag" data-tag-id="${GONE}" data-tag-path="지움">#지움</span> 태그</p>`,
  'typed hashtags': '<p>글 속 #업무/회의, 그리고 #처음 #fff https://a.test/#frag</p><p><a href="https://a.test/#x">https://a.test/#x</a></p>',
  'standalone hashtag line': `<p>할 일</p><p><span data-type="hashtag" data-tag-id="${TAG}" data-tag-path="업무/회의">#업무/회의</span> </p>`,
  'typed standalone line': '<p>#업무/회의</p><p>내용</p>',
  'hashtag only': '<p>#업무/회의</p>',
  'line breaks': '<p>첫째<br>둘째</p><p>  여러   칸  </p>',
  'nbsp and quotes': '<p>"따옴표"&nbsp;\'작은\'&nbsp;</p>',
  emoji: '<p>😀 안녕 👨‍👩‍👧</p>',
  'long first line': `<p>${'가'.repeat(200)}</p>`,
};

const AT = new Date('2026-12-24T09:05:00Z');

function compute(input: string) {
  const sanitized = sanitizeMemoHtml(input);
  const byPath = new Map([[tag.fullPath, tag]]);
  const byId = new Map([[tag.id, tag]]);
  const bound = bindHashtagNodesInHtml(sanitized, byPath, byId);
  const text = extractPlainText(sanitized);
  const title = deriveAutoTitle(sanitized, text, null, AT);
  return {
    input,
    sanitized,
    text,
    // 날짜 제목은 실행하는 PC의 시간대에 따라 달라 비워 둔다.
    title: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(title) ? null : title,
    meaningful: hasMeaningfulContent(sanitized, 0),
    inlineIds: extractInlineAttachmentIds(sanitized),
    tags: extractTagsFromHtml(sanitized),
    structuredTags: extractTagsFromHtml(sanitized, { plainText: false }),
    bound,
    boundAutosave: bindHashtagNodesInHtml(sanitized, byPath, byId, { plainText: false }),
    stripped: stripStandaloneHashtagBlocks(bound),
  };
}

describe('Windows 앱과 공유하는 HTML 규칙', () => {
  it('기준 파일이 서버 구현과 같다', () => {
    const actual = {
      tag,
      cases: Object.entries(INPUTS).map(([name, input]) => ({ name, ...compute(input) })),
    };
    if (process.env.UPDATE_VECTORS) fs.writeFileSync(FILE, `${JSON.stringify(actual, null, 2)}\n`);
    expect(JSON.parse(fs.readFileSync(FILE, 'utf8'))).toEqual(actual);
  });
});
