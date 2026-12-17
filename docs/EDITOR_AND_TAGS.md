# 편집기 허용 서식 및 해시태그 규칙

## 1. 서버 HTML 정화 허용 목록 (`apps/api/src/security/sanitize.ts`)

소스 편집, 붙여넣기, 외부 수집 API, 가져오기 모두 동일한 정화 규칙을 거칩니다.

- **허용 태그**: `h1`–`h3`, `p`, `br`, `hr`, `strong`, `b`, `em`, `i`, `u`, `s`, `del`, `strike`, `sub`, `sup`, `blockquote`, `pre`, `code`, `ul`, `ol`, `li`, `label`, `input`(checkbox 전용), `div`, `span`, `mark`, `a`, `img`, `table`, `colgroup`, `col`, `thead`, `tbody`, `tfoot`, `tr`, `th`, `td`
- **차단 항목**: `script`, `iframe`, `object`, `embed`, `form`, `style`, 모든 `on*` 이벤트 속성, `javascript:`/`vbscript:`/`data:` URL, 외부 `<img src="http...">` 및 영구 Base64 이미지.
- **이미지**: 유효한 UUID의 `data-attachment-id`를 가진 `<img>`만 허용하며, 저장 시 `src` 속성을 제거합니다. 조회 시 인증된 경로(`/api/v1/attachments/:id/content`)로 해석합니다.
- **인라인 스타일**: `text-align`, `color`, `background-color`, `font-size`, `width`, `min-width`만 정규식 검증 후 허용합니다.

## 2. 단축키 및 한글 IME 보호

- `Ctrl+S` (Mac `Cmd+S`): 저장
- `Ctrl+Enter` (`Cmd+Enter`): 저장 후 닫기
- `Ctrl+Shift+V`: 일반 텍스트만 붙여넣기
- `Esc`: 편집/팝업 닫기
- 모든 단축키와 `#` 자동완성은 `isComposing` / `keyCode === 229`를 검사하여 한글 조합 중 의도치 않은 확정·저장을 방지합니다.

## 3. 해시태그(폴더) 규칙

- 최대 깊이: **8단계** (`#a/b/c/d/e/f/g/h`), 9단계 이상은 오류 안내.
- 정규화: Unicode NFKC + `trim()` + 소문자로 중복 판정, 표시 이름은 보존.
- 제외 대상: `<code>`/`<pre>` 내부, URL 조각(`https://...#section`), CSS 16진수 색상(`#fff`, `#1a2b3c`).
- 구조화 노드: 저장 시 본문 해시태그는 `<span data-type="hashtag" data-tag-id="..." data-tag-path="...">`로 바인딩됩니다.
- 폴더 이름/경로 변경 시 본문 표시가 함께 갱신되며, 폴더 삭제 시 해당 노드를 제거하여 재편집 시 삭제된 태그가 자동 부활하지 않도록 합니다.
