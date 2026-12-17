# ZIP v2 수동 파일 교환 규격 (`nuni-moa-package-v2`)

망분리 환경(예: 회사 PC 오프라인 앱 ↔ 인터넷망 웹)에서 사용자가 승인된 자료를 수동으로 옮기기 위한 표준 규격입니다.  
**웹 업로드/내보내기는 회사의 반출 승인을 대신하지 않습니다.**

## 1. ZIP 내부 구조

```
manifest.json
tags.json
checksums.json
memos/
  {memo_uuid}.html
metadata/
  {memo_uuid}.json
attachments/
  {attachment_uuid}.{ext}
```

- 인코딩: UTF-8
- 식별자: UUID v4 (`source_store_id`는 설치 시 생성한 임의 UUID이며 PC 이름·사번을 넣지 않음)
- 시각: UTC ISO 8601
- JSON Schema: `schemas/manifest.v2.schema.json`, `schemas/metadata.v2.schema.json`, `schemas/tags.v2.schema.json`, `schemas/checksums.v2.schema.json`

## 2. 무결성 검사 vs 발신자 인증

- `checksums.json`은 자기 자신을 제외한 모든 파일의 SHA-256 해시를 기록합니다.
- 이는 **전송 중 손상 또는 단순 변조(무결성)**를 탐지하지만, **누가 패키지를 생성했는지(발신자 인증/부인 방지)**를 증명하지는 않습니다.
- 신뢰할 수 있는 출처 확인은 별도의 조직 반출 절차에 따릅니다.

## 3. 해시 계산 정규화 규칙 (`canonicalizeMemoForHash`)

Windows/Linux/macOS 간 동일한 해시를 얻기 위해 환경별 값(전송 시각, 내부 DB ID, revision)은 제외합니다.

1. `contentHtml`: Unicode NFC 정규화 → `\r\n` / `\r`를 `\n`으로 통일 → 태그 사이 공백(`>\s+<`) 제거 → `trim()`.
2. `customTitle`: null이 아니면 NFC 정규화 후 `trim()`.
3. `tags`: 각 경로를 Unicode NFKC + `trim()` + 소문자 변환 → 중복 제거 → 사전순 정렬.
4. `attachments`: `sortOrder` 오름차순(동률 시 `sha256` 오름차순) 정렬, `{ isInline, sha256(lowercase), sortOrder }`.
5. 아래 키 순서대로 JSON 직렬화 후 SHA-256(hex, lowercase) 계산:
   `{"attachments":[...],"contentHtml":"...","customTitle":...,"schemaVersion":1,"tags":[...]}`

## 4. 충돌 판정 규칙 (3-way 해시)

매핑 키: `(user_id, source_store_id, source_memo_id)`  
마지막 반영 시점의 `last_external_hash`와 `last_server_hash`를 각각 보관합니다.

| 외부 해시 vs last_external | 서버 해시 vs last_server | 상태 | 기본 동작 |
|---|---|---|---|
| 매핑 없음 | - | `new` | 신규 생성 (`is_imported=true`, `external_ai_allowed=false`) |
| 동일 | 동일 | `unchanged` | 건너뜀 |
| 동일 | 변경됨 | `server_only` | 서버 유지 |
| 변경됨 | 동일 | `update` | 갱신 (부분 내보내기인 경우 기본 유지) |
| 변경됨 (또는 기준 없음) | 변경됨 | `conflict` | **기존 유지(원본 보존)** — 선택: `keep_server`, `replace`, `keep_both`, `skip` |

- 패키지에 없는 메모나 첨부는 **삭제 지시로 해석하지 않습니다.**
- 동일 충돌 쌍의 결정은 `import_conflict_decisions`에 기록되어 `keep_both` 사본이 반복 생성되지 않습니다.

## 5. HTML 내 첨부 참조 변환

- 내보낼 때 `<img data-attachment-id="{id}">`에 `src="../attachments/{id}.{ext}"`를 부여하여 ZIP을 해제해 로컬 폴더에서 열어도 이미지가 표시됩니다.
- 첨부 제외 내보내기 시 `[첨부 제외됨: {파일명}]` 문구로 대체하고 `is_partial: true`로 표시합니다.
- 가져올 때 외부 HTML의 `src`는 신뢰하지 않으며, 첨부파일을 새 로컬 논리 ID로 저장한 뒤 `data-attachment-id`를 다시 매핑하고 `src`를 제거합니다.
