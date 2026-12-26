# 아키텍처 및 데이터 모델

## 1. 모노레포 구조 (npm workspaces)

```
apps/
  api/          Fastify 5 HTTP API, 인증/보안, 서비스, 로컬/WebDAV 저장소, CLI
  web/          React 19 + Vite 7 반응형 UI, PWA(manifest, sw.js), IndexedDB 초안
packages/
  core/         공유 DTO, 태그 경로 파싱/정규화/트리, 문서 해시 정규화 (런타임 무의존)
  editor/       Tiptap 3 공통 편집기 (EditorHostAdapter 주입, Windows WebView 재사용 가능)
  transfer/     ZIP v2 패키지 빌더, 엄격 검증기, Markdown/HTML 변환기
db/
  migrations/   순차 SQL 마이그레이션 (001_init.sql)
schemas/        ZIP v2 JSON Schema (Draft 2020-12)
fixtures/       검증된 샘플 ZIP 및 해시 테스트 벡터
scripts/        독립 샘플 ZIP 생성기 (웹 내보내기 코드와 분리)
tests/          Vitest 단위/통합 테스트 및 Playwright E2E
```

## 2. 향후 확장을 위한 경계 분리

- **편집기 (`@nuni-moa/editor`)**: DB, NAS 주소, 인증 쿠키, 서버 URL에 직접 의존하지 않습니다. `EditorHostAdapter`(`uploadFile`, `resolveAttachmentUrl`, `searchTags`)를 주입받으므로 Windows WebView 로컬 번들에서도 동일하게 동작합니다.
- **인증 (`users.auth_provider`, `users.auth_subject`)**: 현재는 `local`(Argon2id + 서버 세션)만 활성화되어 있으며, 향후 NUNI ID 제공자 연동 시 어댑터만 추가할 수 있습니다.
- **저장소 (`StorageProvider`)**: `LocalStorageProvider`(기본)와 `WebDAVStorageProvider`를 구현합니다. 본문 HTML에는 `data-attachment-id` 논리 ID만 저장하며 영구 Base64·NAS 주소·절대 URL은 저장하지 않습니다.
- **OCR / AI**: 기본 OFF. OCR은 `NoopOcrProvider`뿐이고, AI는 오픈클로 연결을 설정하면 `OpenClawProvider`가 쓰입니다([AI.md](AI.md)). 제공자가 없으면 UI에 작동하는 버튼을 노출하지 않습니다. OCR 결과는 `memo_ocr_results`에 본문과 분리 저장됩니다. 가져온 메모는 `external_ai_allowed = false`로 기본 보호됩니다.
- **포스트잇 기기별 설정**: `device_memo_prefs` 테이블에 기기별 위치·크기·색상을 분리 보관할 수 있도록 준비되어 있으며, 메모 본문에 섞지 않습니다.

## 3. DB 주요 관계 (`db/migrations/001_init.sql`)

```
users 1──* sessions
users 1──1 user_settings
users 1──* api_tokens
users 1──* memos 1──* memo_tags *──1 tags (self-ref parent_id)
                 1──* memo_attachments *──1 attachments
                 1──* memo_user_meta (is_favorite, last_viewed_at)
                 1──* memo_ocr_results
                 1──* sync_mappings (user_id, source_store_id, source_memo_id)
                 1──* device_memo_prefs
users 1──* export_history
users 1──* import_jobs
users 1──* import_conflict_decisions
users 1──* external_ingest_events
users 1──* idempotency_keys
```

### 주요 인덱스 및 제약
- **태그 중복 차단**: `(user_id, COALESCE(parent_id, '00000000-...'), normalized_name)` 고유 인덱스 — 루트(`parent_id IS NULL`)에서도 동일 이름 중복을 차단합니다.
- **한글 부분 검색**: `pg_trgm` 확장 + GIN 트라이그램 인덱스(`content_text`, `auto_title`, `custom_title`, `tags.name`, `attachments.original_filename`, `memo_ocr_results.extracted_text`).
- **목록 정렬**: `(user_id, updated_at DESC, id DESC) WHERE trashed_at IS NULL` 등 부분 인덱스.
