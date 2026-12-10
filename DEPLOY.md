# 운영 배포 — OVH (2026-12-10 부터)

> moa.nuni.co.kr 은 2026-12-10 Alibaba(8.219.243.65) → **OVH 51.79.248.184** 로 이전했다. Alibaba 는 해지 예정이라 배포·되돌리기에 쓰지 않는다.
> 아래 "기존 PostgreSQL과 연결해 배포하기" 이하는 Alibaba 시절(v0.3) 자료다. 기능 점검 항목은 `docs/V05_DEPLOY.md` 참고.

| 항목 | 값 |
|---|---|
| 위치 | `/srv/moa/` (`docker-compose.yml`, `.env` root 600, `app/` = 배포 커밋 소스, `CURRENT`) |
| 컨테이너 | `moa` (이미지 `local/moa:<커밋>`, node 사용자 uid 1000, 256MB, read-only) — 외부 포트 없음 |
| 프록시/TLS | Caddy 컨테이너(`web` 네트워크) → `moa:3000`. 사이트 블록 `/srv/caddy/conf/pending/moa.caddy` (`deploy/ovh/moa.caddy`), 인증서 자동 |
| DB | 공용 Postgres 17 `nuni-db` 안의 `moa` DB/역할 (네트워크 `nuni-db`, internal). 매일 03:40 `nuni-db-backup` 이 덤프 |
| 첨부파일 | NAS `Nuni-service/moa` → `/srv/moa/nas/uploads` (CIFS, uid 1000, fstab) → 컨테이너 `/data/uploads`. 같은 폴더가 `/mnt/nas-svc/moa` 로도 보임 |
| NAS 미연결 시 | 마운트 자리 폴더가 root 000 + `chattr +i` 라 업로드가 바로 오류(로컬 디스크에 저장 안 됨). NAS 복구 후 자동으로 다시 보임(rslave) |

## 로그인 — 누니 ID(카카오) (2026-12-10 부터)
- 로그인 화면에는 **"카카오로 로그인 (nuni-id)"** 버튼만 있다. 비밀번호 로그인·가입(`/api/auth/login`, `/api/auth/register`, `/api/admin/bootstrap`)은 410.
- 흐름: `/auth/nuni/login` → id.nuni.co.kr(카카오, `idp_hint=kakao`) → `/auth/nuni/callback` → id_token(RS256, JWKS) 검증 → `users.nuni_sub` 로 사용자 찾기/만들기 → 기존과 같은 `moa_session` 쿠키(30일). 코드: `lib/nuni-auth.mjs`, `lib/nuni-id.mjs`(누니날씨 클라이언트와 같은 코드).
- 누니 ID 클라이언트: `nuni-moa-web` (브랜드 `nuni`, first-party, redirect `https://moa.nuni.co.kr/auth/nuni/callback`, 로그아웃 후 `https://moa.nuni.co.kr/login`). 시크릿은 `/srv/moa/.env` 에만. 카카오 콘솔 변경 불필요(카카오에는 id.nuni.co.kr 콜백만 등록).
- 관리자: `MOA_ADMIN_NUNI_SUB`(승희님 누니 회원 ID)로 처음 로그인하면 admin 계정 생성. 그 밖의 사람은 설정 > 회원가입 정책: 개인 전용(기본, 거절) / 초대 전용(설정에서 만든 초대 링크 `/login?invite=…` 필요) / 공개(누구나 빈 계정).
- 로그아웃: moa 세션 삭제 + 누니 ID 세션도 종료(`end_session`), 다음 로그인 1회는 카카오 계정을 다시 묻는다.
- 비상 로그인(기본 꺼짐): `/srv/moa/.env` 에 `MOA_EMERGENCY_LOGIN_SECRET=<24자 이상 무작위>` 추가 → `cd /srv/moa && sudo APP_REV=$(cat CURRENT) docker compose up -d --no-build` → `https://moa.nuni.co.kr/login?emergency=1` 에서 키 입력 → 관리자 계정으로 12시간 로그인. 쓴 뒤 줄을 지우고 다시 up.
- `/api/v1` 외부 API(사용자별 토큰)는 그대로.

## 배포 (OVH 에서 빌드 — RAM 3.8GB 라 충분)
```bash
# 박스/PC 에서: 배포할 커밋 소스를 /srv/moa/app 으로
git archive <커밋> | ssh ubuntu@51.79.248.184 'sudo bash -c "rm -rf /srv/moa/app.new && mkdir /srv/moa/app.new && tar -C /srv/moa/app.new -xf - && rm -rf /srv/moa/app.prev && { [ -d /srv/moa/app ] && mv /srv/moa/app /srv/moa/app.prev || true; } && mv /srv/moa/app.new /srv/moa/app"'
# OVH 에서: NAS 마운트 확인 → 빌드 → 마이그레이션(추가만) → 교체 → 헬스 확인
sudo /srv/moa/deploy.sh <커밋>
```
`deploy/ovh/` 의 `docker-compose.yml`, `deploy.sh`, `rollback.sh` 가 서버 `/srv/moa/` 에 있는 파일과 같다.

## 되돌리기 (OVH 안에서)
- 앱만: `sudo /srv/moa/rollback.sh image <이전커밋>` (이전 이미지가 남아 있어야 함, `docker images local/moa`)
- DB 까지: `sudo /srv/moa/rollback.sh db /var/backups/moa/<폴더>` — 지금 DB 를 먼저 덤프해 두고 되돌림
- 백업: `/var/backups/moa/` (이전 때 받은 Alibaba 덤프·첨부 tar), `/var/backups/nuni-db/<날짜>/moa.dump` (매일)

## 확인
```bash
curl -fsS https://moa.nuni.co.kr/health
curl -fsS https://moa.nuni.co.kr/api/v1/health
```

---

# 기존 PostgreSQL과 연결해 배포하기

기존 ZIP의 DEPLOY.md 기준으로 `moa` 전용 DB/역할, `moa_net`, DB 별칭 `moa-db`, `/opt/moa/.env`, `/opt/moa/uploads`, nginx `127.0.0.1:3001 → 컨테이너 3000`을 재사용하도록 구성. 실제 환경은 운영자가 확인해야 함. 기존 PostgreSQL 서비스 자체를 변경·초기화하거나 다른 DB에 마이그레이션하지 말 것.

## 1. 백업 및 준비
기존 배포에 사용한 `/opt/moa/run.sh`, CURRENT 태그, nginx 설정, DB 덤프 및 업로드 디렉터리를 별도 보호된 경로에 백업. 운영 중 백업 시 파일/DB 일관성 확보 필요. 먼저 기존 DB의 복사본으로 테스트 권장. `/opt/moa/.env`에서 기존 `DATABASE_URL`, `SESSION_SECRET`, `UPLOAD_DIR`을 재사용한다. `APP_URL=https://moa.nuni.co.kr`과 `COOKIE_SECURE=true` 추가. 환경변수 파일은 권한 600. 비밀값 출력 금지.

## 2. 다른 PC에서 빌드 (메모리 부족 서버 보호)
```bash
# 소스 프로젝트 루트, Docker 설치된 PC
# 기존 서버 아키텍처 확인: uname -m (x86_64이면 linux/amd64)
docker build --platform linux/amd64 -t local/moa:0.3.0 .
docker save local/moa:0.3.0 | gzip > moa-0.3.0-image.tar.gz
```
이미지를 기존 서버의 보호된 디렉터리로 전송. 아래는 서버에서 실행할 예시. 기존 run.sh 동작을 확인한 뒤 사용하며, 아직 운영 서버에는 실행하지 않음.
```bash
gunzip -c moa-0.3.0-image.tar.gz | docker load
# 테스트 DB에서 먼저 migration 및 앱 실행 확인 필수
# 실제 DB 백업 완료 뒤, 앱 교체 전 additive migration 수행
docker run --rm --network moa_net --env-file /opt/moa/.env local/moa:0.3.0 node migrate.mjs
# 기존 run.sh가 이미지 태그를 받는다는 기존 문서 전제
/opt/moa/run.sh 0.3.0
```
기존 run.sh가 신규 이미지에서도 `--network moa_net`, `--env-file /opt/moa/.env`, `-p 127.0.0.1:3001:3000`, `-v /opt/moa/uploads:/data/uploads`, restart 정책을 유지하는지 검사한다. Node 컨테이너 사용자(UID 1000)가 업로드 경로에 읽고 쓸 수 있어야 한다. 신규 Dockerfile은 Next.js 빌드 산출물이 필요 없고 기존 `deploy/Dockerfile.runtime`은 사용하지 않는다. nginx의 `client_max_body_size 20m`와 AI 질문에 필요한 `proxy_read_timeout 100s`는 **해당 moa 사이트에만** 설정. nginx config test 후 reload. 기존 256MB 메모리 제한에서 최대 첨부/AI 동시 요청을 실측한다(필요 시 별도 서버로 분리).

## 3. 실제 테스트
- `curl -fsS https://moa.nuni.co.kr/health` 성공, 기존 계정 로그인, 기존 메모 유지.
- 새 텍스트/PNG 공유 저장, 다시 접속 후 조회, 수정, 휴지통 복원, 첨부 다운로드.
- 일반 계정 두 개 생성(초대 모드 테스트) 후 다른 계정의 메모/파일 UUID로 API 호출 시 404, 관리자 화면에 본문 노출 없는지 검증. 다시 개인 모드로 변경.
- Android Chrome PWA 설치 → 갤러리/캡처/링크 공유. 인증 만료와 오프라인일 때 저장 실패가 명확히 표시되는지 확인. 공유 전송은 Chrome 구현에 의존하며 실기기 미검증.
- AI 키 등록, 설정 기본 허용 또는 개별 허용, 실제 이미지·텍스트 분석, 재시도 및 잘못된 키, AI 제외 메모, 사용량 한도 테스트. 분석되지 않은 기존 메모는 편집에서 허용 후 분석 요청.
- 메모리, 컨테이너 로그 및 다른 서비스 상태 확인. 불안정 시 기존 이미지로 되돌리고 DB는 백업 유지.

## 4. 선택형 서버 AI 및 별도 Telegram 봇 (OpenClaw와 분리)

**이번 업그레이드에서는 기존 OpenClaw 봇을 서버에 등록하지 않는다.** `SERVER_AI_ENABLED=false`, `AI_AUTO_ENABLED=false`를 기본 적용하고, 기존 OpenClaw 토큰을 `TELEGRAM_BOT_TOKEN`에 등록하거나 setWebhook 하지 않는다. OpenClaw는 외부 REST API를 사용한다. 기존 별도 서버 봇을 운영하는 경우에만 아래 v0.2 연동 절차 적용. 서버 AI를 별도로 사용할 경우 `SERVER_AI_ENABLED=true`와 키를 설정하고, 자동 실행은 `AI_AUTO_ENABLED=true`일 때만 신규 등록/수정에서 큐에 넣는다. 활성화 시 기존 대기 작업이 실행될 수 있으므로 먼저 점검한다.

설정 화면에서 OpenClaw용 API Key를 발급하고 `docs/API_SPEC.md` 기준으로 staging에서 시험한다. API 키는 비밀 저장소에 보관. 기존 bot webhook 변경 금지.
`.env`에서 OpenAI API 키·모델 지정, 서버 재시작. ChatGPT 구독과 API 과금은 별개. 기본 모델은 변경 가능하며 이미지 입력 및 JSON 출력 지원 모델이 필요.
Telegram BotFather에서 봇 토큰을 얻고 `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, 충분히 긴 무작위 `TELEGRAM_WEBHOOK_SECRET` 지정. 웹훅은 운영자가 설정:
```bash
# 비밀키가 히스토리에 남지 않도록 보호된 환경에서 실행
curl -sS -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
 --data-urlencode "url=https://moa.nuni.co.kr/api/telegram/webhook" \
 --data-urlencode "secret_token=${TELEGRAM_WEBHOOK_SECRET}"
```
웹 설정에서 계정 연결 링크 생성 후 개인 봇에 /start. 직접 사진을 보내면 압축될 수 있으므로 원본은 파일로 전송. 앨범은 개별 메모로 저장. 연결 해제 후 새 수신 차단. 외부 API 실연동 미검증.

## 5. 롤백
기존 이미지와 실행 스크립트 사용, 기존 버전은 추가 컬럼을 무시하도록 설계됨. DB 마이그레이션은 컬럼 추가 중심이며 원본을 지우지 않지만, 운영 복사본에서 호환성을 확인하지 않은 상태임. 업그레이드 후 생긴 메모를 잃지 않도록 DB 복원은 별도로 판단해야 함. 이 문서의 명령은 예시이며 서버에 직접 실행하지 않았음.

## 6. v0.3 추가 점검
- 실제 서버에서 `GET /api/v1/health` → `version: 0.3.0` 확인. 기존 DB 복사본에서 0003 migration 적용 확인.
- 설정에서 별도 테스트 키 발급. 미인증/잘못된 키/권한 부족/폐기 키 거부. 두 계정의 메모 및 첨부 ID 교차 접근 거부.
- 태그 `생활/부동산/임대관리` 생성, `#임대관리` 저장, 상위 `생활` 조회 확인. 같은 이름 두 개 생성 후 모호한 태그 검토 확인.
- 테스트용 OpenClaw 메시지 등록, 이미지 multipart, 중복 source_id 동일 ID, ai_allowed=false 거부, 분석 revision 충돌, 정리 제안 승인 및 stale plan 검증.
- 태그 이동은 기존 배열 값도 변경하므로 v0.2 롤백은 화면·코드만 되돌리며 새로운 태그 분류를 되돌리지 않는다. 백업 및 필요 시 수동 역변경 필요.
- 새 서버의 실제 npm 의존성 설치/SQL 구동은 아직 확인하지 않았다. 운영 교체 전 staging에서 반드시 완료한다.

### 선택형 staging 스모크 테스트
두 개의 폐기 가능한 staging 계정에 모든 외부 API scope가 포함된 키를 각각 생성한 뒤, 보호된 셸 환경에 `MOA_API_BASE_URL`, `MOA_API_TOKEN`, `MOA_SECOND_TOKEN`, `MOA_CONFIRM_STAGING=yes` 설정. `node scripts/staging-smoke.mjs` 실행. 실제 테스트 메모를 두 계정 중 첫 번째에 작성하며 웹에서 수동 삭제한다. 운영 서버에 실행하지 않는다. 이 스크립트는 이번 작성 환경에서 구문 검사만 수행했다.
