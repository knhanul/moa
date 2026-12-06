# 기존 PostgreSQL과 연결해 배포하기

기존 ZIP의 DEPLOY.md 기준으로 `moa` 전용 DB/역할, `moa_net`, DB 별칭 `moa-db`, `/opt/moa/.env`, `/opt/moa/uploads`, nginx `127.0.0.1:3001 → 컨테이너 3000`을 재사용하도록 구성. 실제 환경은 운영자가 확인해야 함. 기존 PostgreSQL 서비스 자체를 변경·초기화하거나 다른 DB에 마이그레이션하지 말 것.

## 1. 백업 및 준비
기존 배포에 사용한 `/opt/moa/run.sh`, CURRENT 태그, nginx 설정, DB 덤프 및 업로드 디렉터리를 별도 보호된 경로에 백업. 운영 중 백업 시 파일/DB 일관성 확보 필요. 먼저 기존 DB의 복사본으로 테스트 권장. `/opt/moa/.env`에서 기존 `DATABASE_URL`, `SESSION_SECRET`, `UPLOAD_DIR`을 재사용한다. `APP_URL=https://moa.nuni.co.kr`과 `COOKIE_SECURE=true` 추가. 환경변수 파일은 권한 600. 비밀값 출력 금지.

## 2. 다른 PC에서 빌드 (메모리 부족 서버 보호)
```bash
# 소스 프로젝트 루트, Docker 설치된 PC
# 기존 서버 아키텍처 확인: uname -m (x86_64이면 linux/amd64)
docker build --platform linux/amd64 -t local/moa:0.2.0 .
docker save local/moa:0.2.0 | gzip > moa-0.2.0-image.tar.gz
```
이미지를 기존 서버의 보호된 디렉터리로 전송. 아래는 서버에서 실행할 예시. 기존 run.sh 동작을 확인한 뒤 사용하며, 아직 운영 서버에는 실행하지 않음.
```bash
gunzip -c moa-0.2.0-image.tar.gz | docker load
# 테스트 DB에서 먼저 migration 및 앱 실행 확인 필수
# 실제 DB 백업 완료 뒤, 앱 교체 전 additive migration 수행
docker run --rm --network moa_net --env-file /opt/moa/.env local/moa:0.2.0 node migrate.mjs
# 기존 run.sh가 이미지 태그를 받는다는 기존 문서 전제
/opt/moa/run.sh 0.2.0
```
기존 run.sh가 신규 이미지에서도 `--network moa_net`, `--env-file /opt/moa/.env`, `-p 127.0.0.1:3001:3000`, `-v /opt/moa/uploads:/data/uploads`, restart 정책을 유지하는지 검사한다. Node 컨테이너 사용자(UID 1000)가 업로드 경로에 읽고 쓸 수 있어야 한다. 신규 Dockerfile은 Next.js 빌드 산출물이 필요 없고 기존 `deploy/Dockerfile.runtime`은 사용하지 않는다. nginx의 `client_max_body_size 20m`와 AI 질문에 필요한 `proxy_read_timeout 100s`는 **해당 moa 사이트에만** 설정. nginx config test 후 reload. 기존 256MB 메모리 제한에서 최대 첨부/AI 동시 요청을 실측한다(필요 시 별도 서버로 분리).

## 3. 실제 테스트
- `curl -fsS https://moa.nuni.co.kr/health` 성공, 기존 계정 로그인, 기존 메모 유지.
- 새 텍스트/PNG 공유 저장, 다시 접속 후 조회, 수정, 휴지통 복원, 첨부 다운로드.
- 일반 계정 두 개 생성(초대 모드 테스트) 후 다른 계정의 메모/파일 UUID로 API 호출 시 404, 관리자 화면에 본문 노출 없는지 검증. 다시 개인 모드로 변경.
- Android Chrome PWA 설치 → 갤러리/캡처/링크 공유. 인증 만료와 오프라인일 때 저장 실패가 명확히 표시되는지 확인. 공유 전송은 Chrome 구현에 의존하며 실기기 미검증.
- AI 키 등록, 설정 기본 허용 또는 개별 허용, 실제 이미지·텍스트 분석, 재시도 및 잘못된 키, AI 제외 메모, 사용량 한도 테스트. 분석되지 않은 기존 메모는 편집에서 허용 후 분석 요청.
- 메모리, 컨테이너 로그 및 다른 서비스 상태 확인. 불안정 시 기존 이미지로 되돌리고 DB는 백업 유지.

## 4. AI 및 Telegram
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
