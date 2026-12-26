# API 명세 (`/api/v1`)

모든 세션 기반 변경 요청(`POST`, `PUT`, `PATCH`, `DELETE`)은 로그인/조회 시 발급받은 `X-CSRF-Token` 헤더와 세션 쿠키를 함께 전송해야 합니다.  
외부 수집(`/api/v1/ingest`)은 `Authorization: Bearer <TOKEN>`(범위 `ingest:write`)을 지원합니다.

## 엔드포인트 요약

### 상태 / 인증
- `GET /api/v1/health` — DB 및 저장소 상태 확인
- `GET /api/v1/auth/me` — 현재 사용자, CSRF 토큰, 서버 기능(`capabilities`)
- `POST /api/v1/auth/login` — 로그인 (`{ username, password }`, Rate limit 적용)
- `POST /api/v1/auth/logout` — 로그아웃 (세션 삭제 및 쿠키 제거)
- `GET /api/v1/auth/sessions` — 활성 세션 목록

### 메모
- `GET /api/v1/counts` — 좌측 스마트 뷰 개수(`all`, `uncategorized`, `favorites`, `recent`, `trash`)
- `GET /api/v1/memos` — 목록/검색 (커서 페이지 조회). 쿼리: `scope`, `tagId`, `includeDescendants`, `tagIds`, `tagMode`, `q`, `hasImage`, `hasFile`, `hasLink`, `favorite`, `from`, `to`, `sort`, `cursor`, `limit`
- `GET /api/v1/memos/:id` — 단건 조회 (`ETag: "<revision>"`, `last_viewed_at` 갱신)
- `POST /api/v1/memos` — 생성 (`Idempotency-Key` 헤더로 중복 저장 방지)
- `PUT /api/v1/memos/:id` — 수정 (`If-Match: "<revision>"` 또는 body `revision`으로 동시 수정 검사, 충돌 시 `409`)
  - `autosave: true` — 백그라운드 저장. 본문에 글자로 입력 중인 `#태그`를 폴더로 바꾸지 않음
  - `saveId: <uuid>` — 응답을 받지 못한 저장을 다시 보낼 때 같은 값을 쓰면 충돌로 처리하지 않음
  - `keepVersion: true` — 덮어쓰는 내용을 항상 수정 기록에 남김
- `GET /api/v1/memos/:id/versions` — 수정 기록 목록 (최신순, 메모당 최대 50개)
- `GET /api/v1/memos/:id/versions/:versionId` — 수정 기록 한 건의 내용
- `POST /api/v1/memos/:id/versions/:versionId/restore` — 이전 내용으로 되돌리기 (`If-Match` 지원, 충돌 시 `409`)
- `PATCH /api/v1/memos/:id/favorite` — 즐겨찾기 토글 (`{ isFavorite }`)
- `POST /api/v1/memos/:id/tags` — 태그 추가/이동 (`{ tagId, mode: 'add'|'move', fromTagId? }`)
- `DELETE /api/v1/memos/:id` — 휴지통 이동 (`?permanent=true` 시 영구 삭제)
- `POST /api/v1/memos/:id/restore` — 휴지통 복원
- `POST /api/v1/memos/bulk` — 일괄 작업 (`trash`, `restore`, `delete`, `add_tag`, `remove_tag`, `move_tag`, `replace_folder`, `favorite`, `unfavorite`)
- `POST /api/v1/memos/bulk-folder` — 특정 폴더(하위 포함 선택)·미분류·선택 메모의 폴더를 다른 폴더(또는 신규 계층 경로·폴더 해제)로 일괄 변경하며, 본문 해시태그 표시 갱신 및 비게 된 미등록 폴더 자동 삭제 수행

### 태그 (폴더)
- `GET /api/v1/tags` — 트리(`tree`) 및 평면 목록(`flat`, 중복 제거된 `memoCount` 포함). `tags:read` 토큰 허용.
- `GET /api/v1/tags/taxonomy` — 외부 봇/분류기용 경량 분류표(`folders`, `topics`, `rules`, `updatedAt`). `tags:read` 토큰 허용, `ETag` / `If-None-Match` (`304`) 지원.
- `GET /api/v1/tags/search?q=` — 자동완성 (최근/즐겨찾기 가중치). `tags:read` 토큰 허용.
- `POST /api/v1/tags` — 수동 폴더 생성 (`{ path }` 또는 `{ name, parentId }`)
- `POST /api/v1/tags/presets` — 계층형 해시태그 폴더 구조 일괄 사전 등록 (`{ paths: string | string[] }`, 메모가 0건이어도 폴더 계층 미리 생성 및 유지)
- `DELETE /api/v1/tags/:id/preset` — 폴더 구조 사전 등록 해제 (`?cascade=true|false`, 빈 폴더는 즉시 자동 정리, 연결된 메모가 있으면 메모 삭제 시 자동 정리)
- `PATCH /api/v1/tags/:id` — 이름 변경, 이동(순환/8단계 검사), 즐겨찾기
- `POST /api/v1/tags/:id/merge` — 대상 폴더로 병합 (`{ targetTagId }`)
- `GET /api/v1/tags/:id/impact` — 삭제 시 하위 폴더 및 영향 메모 건수
- `DELETE /api/v1/tags/:id?mode=cascade|reparent` — 폴더 삭제 (메모 원본 유지)
- `POST /api/v1/tags/cleanup` — 빈 자동 생성 태그 정리

### 첨부파일
- `GET /api/v1/attachments?kind=all|image|file|orphan` — 파일 목록 및 총 용량
- `POST /api/v1/attachments` — multipart 파일 업로드 (매직 바이트 MIME 검증, 실패 시 보상 삭제)
- `GET /api/v1/attachments/:id/content` — 스트리밍 조회 (`?download=true` 강제 다운로드, `X-Content-Type-Options: nosniff`)
- `DELETE /api/v1/attachments/:id` — 영구 삭제

### 설정 / 토큰 / OCR
- `GET /api/v1/settings`, `PATCH /api/v1/settings`
- `GET /api/v1/tokens`, `POST /api/v1/tokens` (평문 1회 반환, 허용 스코프: `ingest:write`, `tags:read`), `DELETE /api/v1/tokens/:id` (폐기)
- `POST /api/v1/memos/:id/ocr` — OCR 작업 요청 (제공자 미설정 시 `503`)

### AI (설정은 [AI.md](AI.md))
제안만 돌려주고 메모는 바꾸지 않는다. AI 미설정 `503`, 동의 전 `403`.
- `POST /api/v1/ai/organize` `{ memoIds }` : 미분류 메모(한 번에 5개까지)의 제목·폴더·태그 제안
- `POST /api/v1/memos/:id/ai/summary` : 요약
- `PATCH /api/v1/memos/:id/ai-access` `{ allowed }` : 이 메모를 AI에 보낼 수 있는지

### 누니 포탈에 게시
- `GET /api/v1/portal` : 사용 가능 여부와 연결 상태
- `PUT /api/v1/portal/connection` `{ key }` : 포탈에서 만든 연결 키를 확인하고 저장
- `DELETE /api/v1/portal/connection` : 연결 끊기
- `GET /api/v1/memos/:id/portal` : 이 메모를 보낸 기록(최근 5건)
- `POST /api/v1/memos/:id/portal` `{ id, revision, title, tags, attachmentIds, coverId }` : 전송 시작(202). `id` 는 화면이 만든 UUID 이며 같은 값이면 한 번만 보낸다
- `GET /api/v1/portal/transfers/:id` : 진행 상태 (`sending`, `ready`, `incomplete`, `failed`, `closed`)
- `POST /api/v1/portal/transfers/:id/resume` : 끊긴 전송 이어서 보내기

### 외부 수집 & PWA 공유
- `POST /api/v1/ingest` — JSON 또는 multipart(`text`, `url`, `title`, `files`, `tags`, `tag_policy`, `allow_new_topics`, `fallback_tag`, `source`, `external_event_id`)
  - `tag_policy`: `create`(기본, 없는 태그 생성) | `existing_or_inbox`(기존 폴더만 허용, 없으면 `fallback_tag` 또는 미분류) | `existing_only`(일치 태그만 허용, 나머지 무시)
  - `allow_new_topics`: `true`이면 `/`가 없는 단일 주제 태그는 신규 생성 허용
  - `fallback_tag`: `existing_or_inbox`에서 일치 폴더가 없을 때 적용할 기본 폴더 (예: `수집/텔레그램`)
  - 응답: `{ deduplicated, memo, matched_tags, unmatched_tags, fallback_applied }`
- `POST /share-target` — PWA Web Share Target 수신 (세션 만료 시 `pending_shares`에 임시 저장)
- `GET /api/v1/share/pending/:token`, `POST /api/v1/share/pending/:token/claim`

### 내보내기 / 가져오기
- `POST /api/v1/export/preview` — 건수/용량/범위 밖 태그 경고 미리보기
- `POST /api/v1/export` — 다운로드 (`zip_v2`, `html`, `txt`, `markdown`, `json`)
- `GET /api/v1/export/history` — 내보내기 이력
- `POST /api/v1/import/preview` — multipart 업로드 검증 및 diff 분류
- `POST /api/v1/import/:jobId/confirm` — 결정(`keep_server`, `replace`, `keep_both`, `skip`) 확정 반영

## curl 예시

```bash
# 1) 현재 폴더/태그 분류 체계 조회 (ETag 캐시 지원, tags:read 필요)
curl -i -H "Authorization: Bearer nmoa_..." \
  "http://localhost:3000/api/v1/tags/taxonomy"

# 2) 외부 수집 — 기존 폴더 안에서만 분류 (JSON)
curl -X POST "http://localhost:3000/api/v1/ingest" \
  -H "Authorization: Bearer nmoa_..." \
  -H "Content-Type: application/json" \
  -d '{
    "title": "회의 메모",
    "text": "회의 메모 내용입니다.",
    "url": "https://example.com",
    "tags": ["업무/회의", "신규주제"],
    "tag_policy": "existing_or_inbox",
    "allow_new_topics": true,
    "fallback_tag": "수집/텔레그램",
    "source": "telegram",
    "external_event_id": "tg-987654"
  }'

# 3) 외부 수집 (파일 포함 multipart)
curl -X POST "http://localhost:3000/api/v1/ingest" \
  -H "Authorization: Bearer nmoa_..." \
  -F "text=영수증 첨부" \
  -F "tags=생활/영수증" \
  -F "tag_policy=existing_or_inbox" \
  -F "fallback_tag=수집/검토" \
  -F "source=openclaw" \
  -F "external_event_id=oc-42" \
  -F "files=@receipt.png"
```

## 봇(LLM) 분류 프롬프트 템플릿 예시

```text
사용자가 보낸 메모를 아래 MOA 기존 폴더 목록 안에서 가장 알맞은 폴더 1개(최대 2개)로 분류하세요.
- 기존 폴더 목록: {{folders.map(f => f.path).join(', ')}}
- 자주 쓰는 주제 태그: {{topics.map(t => t.name).join(', ')}}
- 확실히 맞는 폴더가 없으면 새 폴더를 만들지 말고 폴더는 비워 두세요([]).
- 필요하다면 `/`가 없는 단일 주제 키워드를 최대 2개까지 추가할 수 있습니다.
- 반드시 JSON {"title": "...", "tags": [...]} 형식으로만 답하세요.
```
