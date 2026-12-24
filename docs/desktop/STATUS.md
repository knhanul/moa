# Windows 포스트잇 앱 개발 현황

- 범위: 1차 개발 MOA-PC-01 ~ 04
- 브랜치: `claude/project-thread-mwifuk` ([PR 2](https://github.com/knhanul/moa/pull/2)). `main`에는 반영하지 않음
- 운영 서버 배포, 운영 DB·NAS 접근: 하지 않음
- 설치와 실행: [INSTALL.md](INSTALL.md)

## 진행표

| 단계 | 내용 | 구현 | 확인 |
|---|---|---|---|
| PC-01 | 최소 실행 경로: 기존 편집기 → SQLite → 재실행 | 완료 | Windows에서 통과 |
| PC-02 | 로컬 원본: DB, 첨부, 초안, 위치 변경 | 완료 | Windows에서 통과 |
| PC-03 | 편집: 자동 저장, 붙여넣기, 태그, 종료 전 저장 | 완료 | Windows에서 통과 |
| PC-04 | 포스트잇: 여러 창, 트레이, 단축키, 자리 복원 | 완료 | Windows에서 통과, 일부는 직접 확인 필요 |
| PC-05 이후 | 관리 화면, 백업, ZIP 교환, 서버 전송, 동기화 | 시작 안 함 | |

## 단계별 변경 파일과 근거

**PC-01**
- `apps/desktop/`(Tauri 2, React, Vite), `apps/desktop/src-tauri/`(Rust), 루트 `package.json`의 `desktop:*` 스크립트
- 루트 `build`와 `typecheck`는 Rust나 Windows SDK를 부르지 않는다.
- `Dockerfile`은 바꾸지 않았다. 데스크톱 manifest 없이 `npm ci`, `apps/desktop` 없이 `npm run build`가 되는 것을 확인했고, `.dockerignore`에서 `apps/desktop`을 뺐다. Docker 데몬이 없어 실제 이미지 빌드는 하지 않았다.

**PC-02**
- `src-tauri/migrations/001_init.sql`, `src/store.rs`, `src/files.rs`, `src/lifecycle.rs`, `src/protocol.rs`
- SQLite는 WAL, `synchronous=FULL`, 외래키를 켠다. 본문·연결·revision은 한 트랜잭션으로 저장하고, 예상 revision과 저장 ID로 오래된 저장과 중복 저장을 막는다.
- 첨부는 UUID로만 읽는 `moa-file` 프로토콜로 보여 준다. 임의 경로는 읽을 수 없다.

**PC-03**
- `src/note/`, `src-tauri/src/html.rs`, `tags.rs`, `hash.rs`, `state.rs`
- 웹의 `MemoEditor`를 그대로 쓴다. 자동 저장기는 `packages/core/src/autosave.ts`로, 본문 태그 정리는 `packages/editor/src/hashtag-html.ts`로 옮겨 웹과 함께 쓴다. 이 때문에 `apps/web/src/lib/autosave.ts`와 `MemoPane.tsx`가 바뀌었다.
- HTML 정화 규칙은 서버와 같은 입력으로 비교한다(`tests/desktop-html-parity.test.ts`, `src-tauri/tests/html-vectors.json`). 서버 규칙을 바꾸면 `UPDATE_VECTORS=1 npx vitest run tests/desktop-html-parity.test.ts`로 갱신한다.
- 종료할 때 모든 창의 저장 완료를 Rust에서 확인한다. 실패하면 `drafts`에 초안을 남기고 다시 시도한다.

**PC-04**
- `src-tauri/src/notes.rs`, `geometry.rs`, `tray.rs`, `shortcuts.rs`, `src/ListWindow.tsx`, `SettingsWindow.tsx`
- 단일 인스턴스, 메모별 창, 8색, 글자 크기, 투명도, 항상 위, 전체 숨김, 화면 밖 창 되돌리기

**공통**: `.github/workflows/desktop-windows.yml`, `apps/desktop/e2e/`, `README.md`, `docs/desktop/`

## 테스트

개발 전 기준(`main` 6868089): 빌드·타입·린트 통과, Vitest 43개 중 42개 통과. 실패한 "core flow 2 & 3"(400을 기대하지만 404)은 이번 작업 전부터 있던 문제다.

| 명령 | 환경 | 결과 |
|---|---|---|
| `npm run build`, `typecheck`, `lint` | Linux | 통과 |
| `npm test` | Linux, PostgreSQL 16 | 49개 중 48개 통과, 실패 1개는 위의 기존 문제 |
| `npm run test:e2e` (기존 웹) | Linux | 7/7 통과 |
| `npm run desktop:check` | Linux | 통과 |
| `cargo test` | Linux | 34/34 통과 |
| `node apps/desktop/e2e/run.mjs <실행 파일>` | Linux 디버그 빌드 | 16/16 통과 |
| 같은 명령, 외부 네트워크 차단 | Linux | 16/16 통과 |

### Windows 확인

2026-12-24, GitHub Actions `windows-latest`(Windows Server, 관리자 권한), [실행 51543230199](https://github.com/knhanul/moa/actions/runs/51543230199), 커밋 902dd47

| 확인 | 결과 |
|---|---|
| `npm run desktop:test` (화면 6개, Rust 34개) | 통과 |
| `npm run desktop:build` | 통과. `누니 모아_0.1.0_x64-setup.exe` 4.92MiB |
| 설치 파일로 조용히 설치 | 통과 |
| 설치된 앱을 실제로 조작 (`apps/desktop/e2e/run.mjs`) | 18/18 통과 |
| 제거한 뒤 사용자 자료가 남는지 | 통과 |

- 설치된 앱에서 확인한 것: 로그인 없는 첫 실행, 한글 입력과 자동 저장(조합 입력은 모의), 태그, 클립보드 캡처를 `Ctrl+V`로 붙여넣기, 여러 창·색·고정, 닫기와 전체 숨김, 단일 실행, 외부 연결 없음, 입력 직후 종료, 재실행 복원, 강제 종료, DB 잠김 때 초안, 목록 검색, 휴지통, 트레이 상주, DB 무결성
- SHA-256: `7343ee6795cb045e80e5a0c8d0b01b78432984cb9d1f05662481d37d4204244d`. 다시 빌드하면 바뀌므로 내려받은 묶음의 `SHA256SUMS.txt`와 비교한다.
- 처음 두 번의 실행은 확인 도구 문제로 실패했고 앱 코드는 바꾸지 않았다. 관리자 권한에서는 WebView2가 디버깅 포트 환경 변수를 무시하고, 창을 숨겨도 `visibilityState`가 그대로였다.

### 아직 확인하지 않은 것

- 일반 사용자 권한의 Windows 10/11 PC (자동 확인은 Windows Server의 관리자 권한에서 했다)
- 실제 한글 IME 타이핑, 트레이 클릭, 여러 모니터와 배율 변경, PC 재시작 뒤 복원과 자동 실행, 다른 프로그램과의 단축키 충돌
- WebView2를 포함한 오프라인 설치 파일의 빌드와 설치 (`npm run desktop:build:offline` 구성만 있음)
- 이전 버전 위에 덮어 설치하기

직접 확인할 목록은 [INSTALL.md 4번](INSTALL.md#4-직접-확인할-항목)에 있다.

## 알려진 한계

- 설치 파일에 코드 서명이 없어 SmartScreen 경고가 나올 수 있다.
- 목록 창은 간단한 검색·열기·휴지통만 된다. 3단 관리 화면은 PC-05에서 만든다.
- 이전 버전은 저장하지만 볼 수 있는 화면이 없다.
- 백업 화면이 없다. 그때까지는 종료 후 `data` 폴더를 복사한다.
- 트레이의 "파일 교환"은 준비 중으로 꺼져 있다(PC-07).
- 첨부는 100MB까지이며 실행 파일은 넣을 수 없다.

## 다음 작업

1. 사용자가 Windows에서 직접 확인한 결과 반영
2. PC-05 전체 메모 관리 화면, PC-06 백업과 복원
3. PC-07 선택 ZIP 교환
4. PC-08 ~ 09 선택 전송과 동기화, PC-10 오프라인 설치 파일과 업그레이드 확인
