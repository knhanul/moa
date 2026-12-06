# 누니 모아(moa) 운영 배포 방법

비밀값(DB 비밀번호, SESSION_SECRET, BOOTSTRAP_SECRET 등)은 이 문서·git에 절대 넣지 않습니다.

## 운영 구성 (2026-12-06 기준)

| 항목 | 값 |
|---|---|
| 주소 | https://moa.nuni.co.kr |
| 서버 | Alibaba 8.219.243.65 (stock·repo·posidai30과 같은 서버, 메모리 1GB 미만) |
| 앱 | Docker 컨테이너 `moa` (이미지 `local/moa:<커밋>`), `127.0.0.1:3001 → 3000`, 메모리 256MB 제한, `--restart unless-stopped` |
| 웹서버 | 호스트 nginx `/etc/nginx/sites-available/moa.nuni.co.kr` → 127.0.0.1:3001, HTTPS는 certbot(자동 갱신) |
| DB | 기존 `repo-db-1`(PostgreSQL 16) 안의 별도 DB `moa` + 전용 역할 `moa` (다른 DB 권한 없음) |
| DB 연결 | 도커 네트워크 `moa_net` (repo-db-1을 별칭 `moa-db`로 연결) |
| 설정 파일 | `/opt/moa/.env` (권한 600, root만) |
| 업로드 파일 | `/opt/moa/uploads` → 컨테이너 `/data/uploads` |
| 실행 스크립트 | `/opt/moa/run.sh <이미지태그>` (네트워크 연결·컨테이너 재생성), 현재 태그는 `/opt/moa/CURRENT` |
| 배포 백업 | `/var/backups/moa/<날짜-시간>/` (nginx 설정, DB 역할 목록, 메모리 기록, `rollback.sh`) |

## 왜 서버에서 빌드하지 않나

서버 메모리가 작아 `next build`(수백 MB 사용)를 돌리면 stock 등 다른 서비스가 죽을 수 있습니다.
그래서 **다른 PC(박스)에서 빌드 → 결과물만 서버로 복사 → 서버에서는 가벼운 런타임 이미지(`deploy/Dockerfile.runtime`)만 생성**합니다.

## 배포 순서

1. 빌드 (개발 PC/박스)
   ```bash
   git pull --ff-only
   npm ci
   NEXT_PUBLIC_APP_URL=https://moa.nuni.co.kr npm run build
   TAG=$(git rev-parse --short HEAD)
   rm -rf pkg && mkdir pkg
   cp -r .next/standalone pkg/standalone && cp -r .next/static pkg/static && cp -r public pkg/public
   cp deploy/Dockerfile.runtime pkg/Dockerfile && cp db/migrations/*.sql pkg/
   tar czf moa-$TAG.tgz -C pkg .
   scp moa-$TAG.tgz root@8.219.243.65:/tmp/
   ```
2. 서버 백업
   ```bash
   B=/var/backups/moa/$(date +%Y%m%d-%H%M%S); mkdir -p $B; chmod 700 $B
   tar czf $B/etc-nginx.tgz -C /etc nginx
   docker exec repo-db-1 sh -c 'pg_dump -U "$POSTGRES_USER" -Fc moa' > $B/moa-db.dump
   free -m > $B/mem-before.txt; chmod 600 $B/*
   ```
3. 이미지 생성·교체
   ```bash
   mkdir -p /opt/moa/releases/$TAG && tar xzf /tmp/moa-$TAG.tgz -C /opt/moa/releases/$TAG
   cd /opt/moa/releases/$TAG && docker build -t local/moa:$TAG .
   /opt/moa/run.sh $TAG
   ```
4. DB 마이그레이션이 추가된 경우 (`db/migrations/`의 새 파일만, `moa` 역할로)
   ```bash
   set -a; . /opt/moa/.env; set +a
   PGPASSWORD="$MOA_DB_PASSWORD" docker run --rm -i --network moa_net -e PGPASSWORD postgres:16-alpine \
     psql -v ON_ERROR_STOP=1 -h moa-db -U moa -d moa < /opt/moa/releases/$TAG/<새파일>.sql
   ```
5. 확인
   - `curl -I https://moa.nuni.co.kr/login` → 200
   - `curl -I https://moa.nuni.co.kr/memos` → 로그인 안 했으면 307(/login)
   - `docker logs --tail 20 moa`, `docker stats --no-stream`, `free -m`
   - 다른 서비스: stock(401=비번창 정상), repo, posidai30

## 되돌리기

- 이전 버전으로: `/opt/moa/run.sh <이전태그>` (이미지는 `docker images local/moa`)
- 배포 자체를 없애기: `/var/backups/moa/<날짜-시간>/rollback.sh` (컨테이너·nginx 사이트만 제거, DB 데이터는 남김)

## 첫 관리자 계정 만들기 (한 번만)

관리자가 하나도 없을 때만 동작합니다. `BOOTSTRAP_SECRET` 값은 서버 `/opt/moa/.env`에 있습니다.

```bash
# 서버에서 (비밀값이 화면·기록에 남지 않게 파일에서 읽음)
set -a; . /opt/moa/.env; set +a
read -p "이메일: " EMAIL; read -s -p "비밀번호(8자 이상): " PW; echo
printf '{"secret":"%s","email":"%s","password":"%s"}' "$BOOTSTRAP_SECRET" "$EMAIL" "$PW" | \
  curl -s -X POST http://127.0.0.1:3001/api/admin/bootstrap -H 'content-type: application/json' --data-binary @-
unset PW
```
그다음 https://moa.nuni.co.kr/login 에서 로그인합니다. 관리자가 생긴 뒤에는 이 주소가 403을 돌려줍니다.

## 선택 기능

- OpenAI·Telegram: `/opt/moa/.env`의 키가 비어 있으면 꺼져 있습니다. 넣은 뒤 `/opt/moa/run.sh $(cat /opt/moa/CURRENT)`로 재시작.
- 실험용 브라우저 AI(`EXPERIMENTAL_AI_*`, Playwright): 운영 서버에서는 켜지 않습니다(메모리 부족, 크로미움 미설치, 각 서비스 약관 위반 가능).
