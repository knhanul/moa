# 누니 모아 2.0 Web (NUNI MOA 2.0)

개인용 한국어 반응형 메모·자료 보관 웹서비스입니다.  
외부 유료 API, NAS, 외부 로그인, AI 없이 로컬 PostgreSQL과 디스크(또는 선택적 WebDAV)만으로 모든 핵심 기능을 실행할 수 있습니다.

> **범위 안내**: 이번 저장소는 웹서비스(PWA, API, PostgreSQL, 로컬/WebDAV, ZIP v2 교환)를 다룹니다. Windows 포스트잇 앱은 `apps/desktop`에서 개발 중이며([설치와 실행](docs/desktop/INSTALL.md), [진행 상황](docs/desktop/STATUS.md)), Android 네이티브 앱은 향후 별도 개발 예정입니다. 편집기(`@nuni-moa/editor`)·문서 규칙(`@nuni-moa/core`)·교환 규격(`@nuni-moa/transfer`) 경계가 분리되어 있습니다.

---

## 주요 기능

- **입력창 하나로 작성/편집**: 새 메모 즉시 포커스, 제목/분류 강요 없음, 텍스트·링크·사진·파일·표·체크리스트·코드·HTML 소스 편집(Tiptap 3), 클립보드 이미지 붙여넣기, 한글 IME 조합 보호, 사용자별 IndexedDB 임시 초안 복구.
- **해시태그가 곧 폴더**: `#생활/부동산/트라움/201호` 최대 8단계 계층, NFKC/대소문자 정규화, `#` 자동완성, 다중 폴더 연결(원본 단일 유지), 폴더 삭제 시 메모 보존, 상위 폴더 개수 중복 제거, 드래그 앤 드롭(기본 추가 / Shift+드롭 이동).
- **PC 3단 UI & 모바일**: 오렌지(`#FC6719`) 포인트 웜 라이트 테마, 너비 조절/접힘/전체 화면 편집, 리스트·카드·갤러리(라이트박스), 모바일 하단 메뉴(전체·폴더·새 메모·검색·설정).
- **보안 & 격리**: Argon2id 비밀번호 해시, 서버 세션(`HttpOnly`/`SameSite=Lax`, 운영 HTTPS `Secure`), CSRF 토큰 검증, 로그인 요청 제한, 사용자별 데이터/파일/검색/가져오기 완전 격리, HTML 허용 목록 정화, 논리 첨부 ID(`data-attachment-id`).
- **저장소 & PWA & 외부 수집**: 로컬 디스크 기본 + WebDAV 구현, PWA manifest/service worker(정적 셸만 캐시), Web Share Target POST(미인증 시 임시 보관 후 재개), 범위 제한 API 토큰(`ingest:write`) 외부 수집 API(중복 방지).
- **망분리 수동 파일 교환**: `nuni-moa-package-v2` ZIP(JSON Schema + SHA-256 체크섬 + 정규화 해시), HTML/TXT/Markdown/JSON 내보내기·가져오기, 미리보기 경고, ZIP-slip/중복/심볼릭링크/압축폭탄 차단, 3-way 해시 기반 충돌 해결.

---

## 1. 빠른 시작 (Docker Compose — 권장)

사전 요구사항: Docker Desktop 또는 Docker Engine + Docker Compose v2

```bash
# 1) 환경변수 파일 복사 및 비밀번호 수정
cp .env.example .env
# .env에서 POSTGRES_PASSWORD와 DATABASE_URL의 비밀번호를 안전한 값으로 변경하세요.

# 2) 빌드 및 실행 (DB 기동 -> 마이그레이션 자동 실행 -> 앱 시작)
docker compose up --build -d

# 3) 상태 확인
curl http://localhost:3000/api/v1/health

# 4) 최초 사용자 생성 (대화형 — 비밀번호는 명령 인자로 전달하지 않음)
docker compose exec app node apps/api/dist/cli/create-user.js
```

브라우저에서 `http://localhost:3000`으로 접속해 로그인합니다.

---

## 2. 로컬 개발 환경 실행 (Node.js 22 LTS)

```bash
# 1) 의존성 설치
npm install

# 2) 환경변수 복사
cp .env.example .env

# 3) PostgreSQL만 Docker로 실행
docker compose up -d db

# 4) DB 마이그레이션 및 최초 계정 생성
npm run db:migrate
npm run user:create

# 5) 개발 서버 실행 (API :3000 + Vite :5173 프록시)
npm run dev
```

개발 환경에서는 `http://localhost:5173`으로 접속합니다.

---

## 3. 종료 및 재시작

데이터는 Docker 볼륨(`pgdata`, `appdata`)에 저장되므로 재시작해도 유지됩니다.

```bash
# 종료 (데이터 유지)
docker compose down

# 재시작
docker compose up -d

# 로그 확인
docker compose logs -f app
```

---

## 4. 백업 및 복원 (DB + 첨부파일 일관성)

DB와 첨부파일이 어긋나지 않도록 쓰기 트래픽을 잠시 중단한 뒤 백업하는 것을 권장합니다.

```bash
# 백업 폴더 생성
mkdir -p backups/$(date +%Y%m%d)

# 1) 앱 일시 중지 (쓰기 정지)
docker compose stop app

# 2) PostgreSQL 덤프
docker compose exec -T db pg_dump -U nuni_moa -d nuni_moa_dev -Fc > backups/$(date +%Y%m%d)/db.dump

# 3) 첨부파일 볼륨 백업
docker run --rm -v moa_appdata:/data -v "$(pwd)/backups/$(date +%Y%m%d)":/backup alpine \
  tar czf /backup/appdata.tar.gz -C /data .

# 4) 앱 재시작
docker compose start app
```

### 복원
```bash
docker compose stop app
cat backups/YYYYMMDD/db.dump | docker compose exec -T db pg_restore -U nuni_moa -d nuni_moa_dev --clean --if-exists
docker run --rm -v moa_appdata:/data -v "$(pwd)/backups/YYYYMMDD":/backup alpine \
  sh -c "rm -rf /data/* && tar xzf /backup/appdata.tar.gz -C /data"
docker compose start app
```

---

## 5. NAS WebDAV 연동 (선택)

WebDAV 자격증명은 **서버 환경변수로만** 설정합니다(브라우저나 DB에 저장하지 않음).

```env
STORAGE_BACKEND=webdav
WEBDAV_URL=https://nas.example.com:5006
WEBDAV_USERNAME=moa_user
WEBDAV_PASSWORD=your_strong_password
WEBDAV_BASE_PATH=/nuni-moa
```

---

## 6. OVHCloud 배포 예시 (HTTPS + Caddy)

> 실제 운영 배포는 이 저장소에서 자동 수행하지 않습니다. 아래는 참고용 구성입니다.

1. Ubuntu VPS에 Docker 및 Compose 설치, 방화벽에서 `80`, `443`만 개방(`5432`는 외부 차단).
2. `.env`에 운영 도메인과 `COOKIE_SECURE=true`, `TRUST_PROXY=true`, `NODE_ENV=production` 설정.
3. `compose.yaml`의 `app` 포트 매핑을 `127.0.0.1:3000:3000`으로 제한.
4. Caddyfile 예시:
   ```caddy
   moa.example.com {
     encode gzip zstd
     reverse_proxy 127.0.0.1:3000
   }
   ```

---

## 6-1. 카카오 로그인 (누니 ID 연동)

- 로그인 화면의 **카카오로 로그인** 버튼은 누니 ID(`id.nuni.co.kr`)를 거친다. Authorization Code + PKCE(S256) + state + nonce, id_token(RS256)은 JWKS 로 검증하고 `brand_id=nuni` 인지 확인한다 (rent.nuni.co.kr 와 같은 방식). refresh token 은 받자마자 폐기한다.
- 처음 온 누니 회원은 **일반(user) 계정**이 자동으로 만들어진다(비밀번호 없음). 연결은 누니 회원 ID(`sub`)로만 하며(`user_identities` 표, 마이그레이션 `002_nuni_id.sql`), 이메일·이름으로는 연결하지 않는다.
- 이미 있는 계정(예: 관리자)은 **설정 → 일반 → 카카오 계정 연결**로 연결한다. 비밀번호가 있는 계정만 연결 해제할 수 있다.
- 카카오로 들어온 세션을 로그아웃하면 누니 ID 세션도 끝낸다(`NUNI_ID_LOGOUT_SSO=1`).
- 콜백 뒤에는 `/` 로 303 이동하며 주소에 토큰을 남기지 않는다. 흐름 정보는 서명된 HttpOnly 쿠키(`/auth/nuni` 경로, 10분)에 둔다.
- 클라이언트 등록(누니 ID 서버): `node scripts/admin.mjs create-client --brand nuni --platform web --first-party --name "누니 모아 웹" --client-id nuni-moa-web --redirect-uri https://moa.nuni.co.kr/auth/nuni/callback --post-logout-uri https://moa.nuni.co.kr/ --secret-out <600 파일>` → 그 값을 서버 `.env` 의 `NUNI_ID_CLIENT_ID`/`NUNI_ID_CLIENT_SECRET` 에 넣는다(Git 금지). 비어 있으면 카카오 버튼이 숨겨진다.

## 6-2. 누니 포탈에 게시

- 메모의 **더보기 → 누니 포탈에 게시**에서 제목, 태그, 파일을 고르면 포탈(www.nuni.co.kr)에 비공개 초안이 만들어진다. 공개는 포탈에서 한다.
- 본문과 파일을 복사하므로 보낸 뒤 모아의 메모를 고치거나 지워도 포탈 글은 그대로이고, 포탈의 수정·삭제도 모아에 오지 않는다. 다시 보내면 새 초안이 생긴다.
- 서버 `.env` 에 `PORTAL_KEY_SECRET`(32자 이상 무작위 값, `openssl rand -hex 32`)을 넣어야 켜진다. 비어 있으면 메뉴가 숨겨진다. `PORTAL_URL` 기본값은 `https://www.nuni.co.kr`.
- 사용자는 포탈의 **관리 → 모아 연결**에서 연결 키를 만들어 모아의 **설정 → 외부 연동**에 붙여 넣는다. 키는 암호화해 `portal_connections` 에 저장하고 화면에 다시 보여 주지 않는다.
- 끊기면 **이어서 보내기**로 같은 전송을 계속한다. 보낼 내용의 복사본은 `portal_transfers.payload` 에 두었다가 다 보내면 비운다(마이그레이션 `004_portal.sql`).
- 폴더를 겸하는 태그(`생활/여행`)는 고를 수 없고, 파일은 하나에 30MB 까지다. 압축 파일은 포탈이 받지 않는다.
- 포탈과의 약속: https://github.com/knhanul/www/blob/main/docs/moa-publish.md

## 7. 주요 npm 스크립트

| 명령 | 설명 |
|---|---|
| `npm run dev` | API(3000) + Web(5173) 동시 개발 실행 |
| `npm run build` | 전체 워크스페이스 빌드 (`core`, `transfer`, `api`, `web`) |
| `npm run typecheck` | 전체 TypeScript strict 검사 |
| `npm run lint` | ESLint 검사 |
| `npm test` | Vitest 단위/통합 테스트 실행 |
| `npm run test:e2e` | Playwright E2E 및 반응형 화면 검증 |
| `npm run db:migrate` | 순차 SQL 마이그레이션 실행 |
| `npm run user:create` | 대화형 사용자 생성 CLI |
| `npm run desktop:dev` | Windows 포스트잇 앱 개발 실행 (Rust 필요) |
| `npm run desktop:check` / `desktop:test` | 포스트잇 앱 타입·Clippy 검사 / 테스트 |
| `npm run desktop:build` | Windows 설치 파일 만들기 |

---

## 8. 문서 및 규격 목록

- [docs/STATUS.md](docs/STATUS.md) — 단계별 개발·검증 현황
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 아키텍처 및 DB 관계
- [docs/API.md](docs/API.md) — API 명세 및 curl 예시
- [docs/EDITOR_AND_TAGS.md](docs/EDITOR_AND_TAGS.md) — 편집기 허용 서식 및 태그 규칙
- [docs/TRANSFER_V2.md](docs/TRANSFER_V2.md) — ZIP v2 교환 규격 및 Windows 연동
- [docs/desktop/INSTALL.md](docs/desktop/INSTALL.md) — Windows 포스트잇 앱 설치·실행·자료 위치
- [docs/desktop/STATUS.md](docs/desktop/STATUS.md) — Windows 포스트잇 앱 단계별 현황
- [schemas/](schemas/) — ZIP v2 JSON Schema 4종
- [fixtures/windows-offline-sample.zip](fixtures/windows-offline-sample.zip) — 독립 생성기로 만든 Windows 오프라인 모사 샘플
