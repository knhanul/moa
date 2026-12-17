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
- **문맥 기반 하이브리드 승격**:
  - 한 줄에 해시태그만 단독으로 입력한 경우(예: `#자료/웃긴이야기/생활`), 저장 시 본문에서 제거되고 상단 칩 바로 승격됩니다.
  - 문장 중간에 섞어 입력한 해시태그(예: `오늘 본 #연애 요약`)는 본문에 고정 크기(`0.875rem`) 칩으로 유지됩니다.
  - 본문 칩을 클릭하면 `상단으로 올리기` 또는 `태그만 해제 (글자 유지)`를 선택할 수 있으며, 상단 바 `×`로 해제해도 문장 속 단어는 깨지지 않고 유지됩니다.
- **폴더 vs 주제 태그 시각 구분**: 계층(`/`)이 있거나 수동 생성·하위 태그가 있는 항목은 `내 폴더` 트리와 폴더 칩(`자료/웃긴이야기/생활`)으로, 본문에서 쓴 단일 태그는 좌측 하단 `태그` 섹션과 아웃라인 칩(`#연애`)으로 구분됩니다.

## 4. 제목 및 목록 스니펫

- 편집기 상단에 **선택적 1줄 제목칸**이 항상 표시됩니다(비워 두면 본문 첫 줄/URL/파일명/날짜 순으로 자동 생성). `Enter` 입력 시 본문으로 포커스가 이동합니다.
- 외부 수집(`/api/v1/ingest`) 및 PWA 공유(`/share-target`)의 `title`은 본문 굵은 줄이 아닌 `custom_title`에 저장됩니다.
- 목록 스니펫에서는 제목과 중복되는 첫 줄 및 `#태그` 토큰을 제외해 순수 본문 미리보기만 표시합니다.
