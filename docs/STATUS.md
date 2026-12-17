# NUNI MOA 2.0 Web — 개발 진행 현황

- 기준 문서: `NUNI-MOA-2.0-Antigravity.md`
- 마지막 갱신: 2026-12-17
- 대상 범위: 한국어 반응형 웹, PWA, Fastify API, PostgreSQL, 로컬/WebDAV 저장소, ZIP v2 교환 규격 (Windows/Android 네이티브 앱 제외)
- 원격 저장소 푸시 / 운영 배포: 사용자 요청에 따라 `origin/main` 푸시 예정 (별도 운영 서버 배포는 미수행)

## 런타임 및 기술 스택
- Node.js: v22.23.5 (LTS)
- npm: 12.2.2 (npm workspaces)
- TypeScript: 5.9.3 (strict) — TS 7(tsgo) 대신 ESLint/Tiptap/Vite 생태계 호환성이 검증된 5.9 안정선 채택
- Frontend: React 19.3, Vite 7.3, Tiptap 3.35, Lucide React
- Backend: Fastify 5.12, pg 8.23, Argon2id, Zod 4.6, sanitize-html 2.19, cheerio, webdav 5.12, jszip 3.10
- DB: PostgreSQL 16 (`postgres:16-alpine`, `pgcrypto` + `pg_trgm`)
- Test: Vitest 3.2, Playwright (시스템 Chromium/Google Chrome)

## 단계별 현황

| 단계 | 내용 | 상태 | 비고 |
|---|---|---|---|
| 1 | 프로젝트 초기화, 새 DB, 최초 계정, 로그인, 메모 CRUD/복원 | 완료 | 모노레포, `001_init.sql`, 마이그레이션/대화형 CLI, Argon2id+세션+CSRF |
| 2 | 통합 편집기(Tiptap), 사진 단독 저장, 폴더 자동 적용, 다중 태그, 미분류함 | 완료 | `@nuni-moa/editor` 분리, `#` 자동완성, IME 보호, IndexedDB 초안, `If-Match` 충돌 |
| 3 | PC 3단 UI, 모바일, 검색, 갤러리, 태그/첨부 관리, WebDAV | 완료 | 3단 리사이즈/접힘/전체화면, 리스트/카드/갤러리/라이트박스, `WebDAVStorageProvider` |
| 4 | PWA 공유 수신, 외부 수집 API, 선택형 OCR 연동 구조 | 완료 | `manifest.webmanifest`, `sw.js`, `/share-target`, `/api/v1/ingest`, OCR/AI 기본 OFF |
| 5 | ZIP v2 패키지 규격, 독립 샘플, 선택 내보내기/가져오기, 충돌 처리 | 완료 | `@nuni-moa/transfer`, JSON Schema 4종, `windows-offline-sample.zip`, 3-way 해시 충돌 |
| 6 | 회귀 테스트, Playwright 화면 검증, 문서화, Docker 패키징 | 완료 | 아래 검증 결과 참조 |

## 검증 결과

- `npm run build`: **통과** (`core`, `transfer`, `api`, `web` 4개 빌드)
- `npm run typecheck`: **통과** (5개 워크스페이스 TypeScript strict 0 오류)
- `npm run lint`: **통과** (0 오류, 0 경고)
- `npm test` (Vitest): **통과 — 5개 파일, 21/21 통과**
  - `tests/core.test.ts` (5): 태그 8단계 경계, 빈 구간/특수문자 거부, NFKC 정규화, URL 조각/Hex 색상 제외, 해시 정규화 결정성
  - `tests/sanitize.test.ts` (6): XSS/스크립트/이벤트/외부·Base64 이미지 차단, 표/체크리스트 보존, 코드 속 `#` 제외, 빈 문서 거부/첨부 단독 허용, 자동 제목 우선순위, MIME 매직 바이트 및 SVG/HTML 무력화
  - `tests/webdav.test.ts` (1): 로컬 모의 WebDAV 서버 실통신(`PUT`/`GET`/`HEAD`/`PROPFIND`/`DELETE`) 및 일시 장애 후 재시도
  - `tests/api.integration.test.ts` (6): 인증/CSRF, 멱등성(`Idempotency-Key`), 동시 수정 `409`, 휴지통/복원, 4단계 폴더/사진 단독/상위 개수 중복 제거/이름변경 반영/삭제 후 부활 방지/9단계·순환 차단, 사용자 A/B 완전 격리, 외부 수집 토큰·중복·폐기·OCR 503, 독립 샘플 ZIP v2 가져오기·재가져오기·선택 내보내기·변조·미지원 형식 차단
  - `tests/transfer-conflicts.test.ts` (3): `new → update → server_only → conflict(keep_both 중복 방지)`, ZIP-slip(`../`) 및 누락 첨부 차단, 첨부 제외 부분 내보내기 문구 대체
- `npm run test:e2e` (Playwright): **통과 — 1/1 통과**
  - 로그인, 메모 작성 + `#생활/부동산/트라움/201호`, 새로고침 영속성, 갤러리 전환, 설정→가져오기/내보내기 탭, 7개 뷰포트(`360, 390, 412, 768, 1280, 1440, 1920px`) 가로 오버플로 없음 검증
  - 화면 캡처 위치: `docs/screenshots/01-login-1280.png` ~ `07-mobile-editor-390.png`
  - 참고: 모바일 UI는 Playwright 에뮬레이션(390×844)으로 검증했으며, **실제 Android 공유 시트 / PWA 설치 / 외부 Telegram·OpenClaw 봇 계약 / 실제 NAS 장비**는 실기기·외부 환경에서 별도 확인이 필요합니다.
- PostgreSQL 쿼리 실행 계획: `EXPLAIN` 확인 완료(`pg_trgm` GIN 인덱스 생성됨; 데이터 건수가 1건일 때는 플래너가 Seq Scan을 선택하며 대량 데이터에서 GIN 인덱스 활용).
- `docker compose up --build -d`: **통과** — 멀티스테이지 `Dockerfile` 빌드 성공, `moa-db-1`(healthy) 및 `moa-app-1`(자동 마이그레이션 후 기동) 정상, `GET /api/v1/health` 200 OK (`status: ok, db: ok, storage: ok`).
