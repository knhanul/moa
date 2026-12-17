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
- `PATCH /api/v1/memos/:id/favorite` — 즐겨찾기 토글 (`{ isFavorite }`)
- `POST /api/v1/memos/:id/tags` — 태그 추가/이동 (`{ tagId, mode: 'add'|'move', fromTagId? }`)
- `DELETE /api/v1/memos/:id` — 휴지통 이동 (`?permanent=true` 시 영구 삭제)
- `POST /api/v1/memos/:id/restore` — 휴지통 복원
- `POST /api/v1/memos/bulk` — 일괄 작업 (`trash`, `restore`, `delete`, `add_tag`, `remove_tag`, `move_tag`, `favorite`, `unfavorite`)

### 태그 (폴더)
- `GET /api/v1/tags` — 트리(`tree`) 및 평면 목록(`flat`, 중복 제거된 `memoCount` 포함)
- `GET /api/v1/tags/search?q=` — 자동완성 (최근/즐겨찾기 가중치)
- `POST /api/v1/tags` — 수동 폴더 생성 (`{ path }` 또는 `{ name, parentId }`)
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
- `GET /api/v1/tokens`, `POST /api/v1/tokens` (평문 1회 반환), `DELETE /api/v1/tokens/:id` (폐기)
- `POST /api/v1/memos/:id/ocr` — OCR 작업 요청 (제공자 미설정 시 `503`)

### 외부 수집 & PWA 공유
- `POST /api/v1/ingest` — JSON 또는 multipart(`text`, `url`, `title`, `files`, `tags`, `source`, `external_event_id`)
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
# 외부 수집 (JSON)
curl -X POST "http://localhost:3000/api/v1/ingest" \
  -H "Authorization: Bearer nmoa_..." \
  -H "Content-Type: application/json" \
  -d '{
    "text": "회의 메모 내용입니다.",
    "url": "https://example.com",
    "tags": ["수집/텔레그램"],
    "source": "telegram",
    "external_event_id": "tg-987654"
  }'

# 외부 수집 (파일 포함 multipart)
curl -X POST "http://localhost:3000/api/v1/ingest" \
  -H "Authorization: Bearer nmoa_..." \
  -F "text=영수증 첨부" \
  -F "tags=생활/영수증" \
  -F "source=openclaw" \
  -F "external_event_id=oc-42" \
  -F "files=@receipt.png"
```
