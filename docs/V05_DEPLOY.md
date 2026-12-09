# v0.5.0 배포 안내 — 신규 웹 기능만

## 운영 서버 보호
현재 서버의 최신 소스, 실제 WebDAV 설정, 컨테이너 이름 및 네트워크는 확인하지 못했다. 이 ZIP은 v0.3 기반 통합 개발본이므로 기존 소스 및 설정과 diff한 후 적용한다. `.env`는 복사하거나 덮어쓰지 않는다. 현재 운영 DB에 이미 메모가 있다면 그대로 두고 이 버전의 스키마 추가만 진행할 수 있다. 사용자가 제외한 Alibaba 데이터 복사, pg_dump/restore 기반 이전, 첨부파일 재전송은 하지 않는다. 기존 운영 DB 스키마를 변경할 때에는 복구용 백업을 확보한다.

## 저장소 환경변수
기존 운영 환경을 그대로 적용하는 것이 우선이다. 아래 값은 이 패키지의 어댑터 규격이다. 실제 NAS 주소, 포트, 인증정보 및 root는 본인이 설정한다.

### 직접 WebDAV (WireGuard 경유)
```
STORAGE_PROVIDER=webdav
WEBDAV_URL=http://NAS_내부_IP:5005
WEBDAV_ROOT=/실제/첨부파일/저장경로
WEBDAV_USERNAME=전용계정
WEBDAV_PASSWORD=전용비밀번호
WEBDAV_TIMEOUT_MS=30000
```
`WEBDAV_BASE_URL`, `WEBDAV_USER`도 호환 별칭이다. URL에 경로가 포함되어 있으면 ROOT와 중복되지 않게 한다. HTTPS는 정상 검증되는 인증서를 사용한다. WebDAV 요청 실패 시 로컬 폴백하지 않는다. NAS 폴더는 전용 경로로 지정한다. 실제 NAS 접근성은 컨테이너 내부에서 검증한다. 외부에 NAS·DB 포트 공개 금지.

### NAS가 이미 서버에 마운트된 경우
```
STORAGE_PROVIDER=local
UPLOAD_DIR=/data/uploads
```
해당 컨테이너 경로에 현재 NAS 마운트를 바인드한다. 마운트 해제 시 호스트 로컬 디스크로 쓰이는 문제를 방지하려면 컨테이너 기동 전에 마운트 확인을 별도로 수행한다. direct WebDAV와 마운트 모드를 동시에 사용하지 않는다.

## Docker (예시: 기존 v0.3 배포 규칙과 동일한 네트워크/포트일 때)
```sh
# 소스 최상위(nuni-moa)에서
# 새 태그로 빌드; 운영 컨테이너는 아직 교체하지 않음
docker build -t local/moa:0.5.0 .
# 먼저 별도의 테스트 DB를 사용하는 .env.staging 준비
# moa_net 이름은 실제 DB 네트워크로 교체
docker run --rm --network moa_net --env-file /opt/moa/.env.staging local/moa:0.5.0 node migrate.mjs
docker run -d --name moa-staging --network moa_net --env-file /opt/moa/.env.staging -p 127.0.0.1:3002:3000 local/moa:0.5.0
curl -fsS http://127.0.0.1:3002/api/v1/health
```
마운트 방식은 `-v 실제_스테이징_NAS_경로:/data/uploads` 추가. 스테이징에 반드시 별도 DB와 파일 경로를 지정. 브라우저 테스트용 HTTPS 도메인과 APP_URL/COOKIE_SECURE를 일치시킨다. 운영 서버에서 직접 테스트 계정을 등록하거나 자료를 삭제하지 않는다. 스테이징 합격 후 기존 배포 방식에 맞게 운영 DB에 `node migrate.mjs`를 한 번 실행하고 기존 `.env` 및 NAS 연결을 유지하면서 이미지 교체. Nginx 프록시의 요청 한도 20MB 유지. 기존 도메인 및 API Key 재발급 불필요(동일 DB/세션키 사용 시).

신규 빈 DB에서만 BOOTSTRAP_SECRET 설정 후 `/api/admin/bootstrap`에 JSON `{email,password,name,secret}` POST. 기존 계정이 있으면 실행하지 않는다. 이후 비밀값 폐기/보호. API 토큰은 웹 설정의 외부 연동에서 별도 발급한다.

## 스테이징 필수 수동 검증
1. 신규 DB 초기화 및 기존 v0.3 DB의 추가 스키마 적용(테스트 DB만).
2. 사용자 A/B로 로그인. 타 사용자 메모/첨부/태그 ID 접근 거절 확인.
3. 동일 이름 태그 2개 생성, 짧은 이름 자동완성으로 각각 선택, 다중 분류 및 검색/중복 수 확인. 삭제/복원 후 폴더 숨김/복원 확인.
4. 태그 이동·병합의 승인, 별칭, 메모 본문·첨부 보존 확인.
5. Markdown 체크박스와 위키링크 저장, 대상 제목 변경, 백링크, 미연결 대상 생성, 그래프 확인.
6. NAS 업로드/다운로드/삭제 및 NAS 연결 끊김 시 저장 실패 확인. 정리 대기 재시도 확인.
7. TXT/MD 및 자체 ZIP 가져오기, 첨부 상대 경로와 링크, 다른 이름의 동일 폴더명 확인.
8. OpenClaw 기존 건강 상태/인증/중복 저장/첨부/분석 및 추천 승인. 서버 AI는 실제 사용 설정 시에만 테스트.
9. 모바일 PWA 공유 및 화면 크기, 브라우저 CSP 확인.
10. 실제 메모 크기, 동시 사용 및 NAS 속도 측정 후 운영 교체.

## 롤백
기존 이미지와 운영 `.env` 유지. 새 기능 사용 중에는 스키마만 내려가는 롤백을 권장하지 않는다. 현재 버전에서 생성한 추가 필드·관계·원본 및 파일이 구버전 UI에 표시되지 않을 수 있다. 테스트 환경에서 먼저 롤백 검증.
