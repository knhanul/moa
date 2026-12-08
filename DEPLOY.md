# 누니 모아(moa) 운영 배포 방법

비밀값(DB 비밀번호, SESSION_SECRET, BOOTSTRAP_SECRET, API 키 등)은 이 문서·git에 절대 넣지 않습니다.
(원본 일반 가이드는 `docs/DEPLOY_GUIDE_CHATGPT.md`)

## 운영 구성

| 항목 | 값 |
|---|---|
| 주소 | https://moa.nuni.co.kr |
| 서버 | Alibaba 8.219.243.65 (stock·repo·posidai30과 같은 서버, 메모리 1GB 미만) |
| 앱 | Node 22 단일 서버(`server.mjs`, 프레임워크 없음, v0.3.0) Docker 컨테이너 `moa`, 이미지 `local/moa:<커밋>`, `127.0.0.1:3001 → 3000`, 메모리 256MB 제한, `--restart unless-stopped` |
| 웹서버 | 호스트 nginx `/etc/nginx/sites-available/moa.nuni.co.kr` → 127.0.0.1:3001, HTTPS는 certbot |
| DB | 기존 `repo-db-1`(PostgreSQL 16) 안의 별도 DB `moa` + 전용 역할 `moa` |
| DB 연결 | 도커 네트워크 `moa_net` (repo-db-1을 별칭 `moa-db`로 연결) |
| 설정 파일 | `/opt/moa/.env` (권한 600). `DATABASE_URL, SESSION_SECRET, BOOTSTRAP_SECRET, UPLOAD_DIR, APP_URL` 등 |
| 업로드 | `/opt/moa/uploads` → 컨테이너 `/data/uploads` (UID 1000) |
| 실행 스크립트 | `/opt/moa/run.sh <이미지태그>`, 현재 태그 `/opt/moa/CURRENT` |
| 백업 | `/var/backups/moa/<날짜-시간>/` (DB dump, nginx, 이전 이미지 태그, `rollback.sh`) |

## 서버에서 빌드하지 않는 이유

서버 메모리가 작아 서버에서 `npm ci`/빌드를 돌리면 다른 서비스가 위험합니다.
다른 PC(박스)에서 `npm ci --omit=dev`로 `node_modules`를 만들고, 서버에서는 `deploy/Dockerfile.runtime`으로 이미지만 만듭니다(순수 JS 패키지라 그대로 동작).

## 배포 순서

1. 빌드 PC
   ```bash
   git pull --ff-only
   npm ci && npm run check && npm test
   rm -rf pkg && mkdir pkg && npm ci --omit=dev --no-audit --no-fund
   TAG=$(git rev-parse --short HEAD)
   cp -r node_modules package.json package-lock.json server.mjs migrate.mjs lib public db pkg/   # scripts/ 는 불필요
   cp deploy/Dockerfile.runtime pkg/Dockerfile
   tar czf moa-$TAG.tgz -C pkg . && scp moa-$TAG.tgz root@8.219.243.65:/tmp/
   ```
2. 서버 백업
   ```bash
   B=/var/backups/moa/$(date +%Y%m%d-%H%M%S); mkdir -p $B; chmod 700 $B
   cat /opt/moa/CURRENT > $B/PREV_IMAGE
   tar czf $B/etc-nginx.tgz -C /etc nginx
   docker exec repo-db-1 sh -c 'pg_dump -U "$POSTGRES_USER" -Fc moa' > $B/moa-db.dump
   free -m > $B/mem-before.txt; chmod 600 $B/*
   ```
3. 이미지 생성 → 마이그레이션 → 교체
   ```bash
   mkdir -p /opt/moa/releases/$TAG && tar xzf /tmp/moa-$TAG.tgz -C /opt/moa/releases/$TAG
   cd /opt/moa/releases/$TAG && docker build -t local/moa:$TAG .
   docker run --rm --network moa_net --env-file /opt/moa/.env -e NODE_OPTIONS= local/moa:$TAG node migrate.mjs   # 추가형, 여러 번 실행해도 안전
   /opt/moa/run.sh $TAG
   ```
4. 확인: `curl https://moa.nuni.co.kr/health`, 로그인, 메모 저장/조회, `docker logs --tail 20 moa`, `free -m`, 다른 서비스(stock 401, repo 303, posidai30, bus).

## 업로드 백업(권장, 첨부가 있는 경우)

```bash
tar czf $B/uploads.tgz -C /opt/moa uploads && chmod 600 $B/uploads.tgz
```

## 되돌리기

- 이전 버전: `/opt/moa/run.sh <이전태그>` (`docker images local/moa`). 마이그레이션은 컬럼·테이블 추가만이라 이전 버전과 호환됩니다.
- 전체: `/var/backups/moa/<날짜-시간>/rollback.sh` (DB 데이터는 남김. 복원은 dump를 `pg_restore --clean`, 이후 입력 메모가 사라지니 확인 후에만).

## 첫 관리자 / 가입

- 관리자가 이미 있으면 `/api/admin/bootstrap`은 거절합니다. 기존 관리자 계정(이메일/비밀번호)과 세션 비밀키는 그대로 유지됩니다.
- 새 설치: `BOOTSTRAP_SECRET`(서버 `/opt/moa/.env`)으로 `POST /api/admin/bootstrap` (JSON `secret,email,password,name`).
- 가입은 기본 비공개(private). 관리자 화면에서 초대/공개 전환.

## v0.3 외부 연동 API (OpenClaw 등)

- `https://moa.nuni.co.kr/api/v1/*` 는 웹 로그인이 아니라 **사용자별 API 토큰**(`Authorization: Bearer moa_...`)으로만 접근됩니다. 토큰은 웹 설정 화면에서 발급(30/90/365일 만료, 폐기 가능), 원문은 발급 시 한 번만 표시됩니다.
- 토큰이 없으면 `/api/v1/*` 는 401이고 `/api/v1/health` 만 공개입니다. 외부 조회는 "AI 허용"으로 저장된 메모만 반환합니다.
- 태그 일괄 정리는 외부에서 제안만 하고, 적용은 웹 화면에서 승인해야 합니다.
- 서버 자체 AI 호출은 기본 꺼짐(`SERVER_AI_ENABLED=false`).
- 자세한 규격은 `docs/API_SPEC.md`, `docs/OPENCLAW_HANDOFF.md`.

## 선택 기능 (기본 꺼짐)

- OpenAI 분석: `OPENAI_API_KEY` 가 비어 있으면 꺼짐. 사용자 설정에서 동의해야 동작. 유료 API 키가 필요합니다.
- Telegram: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET` 이 있어야 하며 웹훅 등록은 운영자가 수동으로 합니다.
