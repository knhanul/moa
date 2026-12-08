# NUNI MOA (누니 모아) v0.3.0

**모아두세요. 정리는 누니가 할게요.**

기존 v0.2 전체 소스를 기반으로 한 업그레이드 개발 버전. PostgreSQL/Node.js 경량 구조, 사용자 계정, 기존 업로드 저장소와 PWA를 유지한다. 서버 자체 AI는 기본 꺼짐. OpenClaw + Grok에서 필요 시 실시간 또는 일괄 분석하고 HTTP API로 결과를 등록한다.

## 주요 변경
- 폴더 대신 계층형 해시태그 사이드바 (`#생활/부동산/임대관리`), 상위 경로에서 하위 메모 조회.
- 짧은 태그의 유일한 이름/별칭 매칭, 모호한 이름은 검토 대기. 새 사용자 태그는 그대로 생성, AI의 신규 태그는 사용자 승인 제안.
- 원본(텍스트/이미지/파일)을 먼저 저장하고 AI 분석은 별도 등록. `source_id` 중복 방지, `revision` 충돌 확인.
- 사용자별 API Key 발급, 만료, 폐기, 최소 권한. 토큰은 SHA-256 해시로만 저장; 생성 시 한 번만 표시.
- AI 정리실에서 태그 생성, 이동·병합, 별칭과 AI의 구조 변경 제안 검토. 외부 토큰으로 전체 구조 변경 불가. 기존 주제/프로젝트는 호환용으로 유지.
- 기존 계정/세션/원본/파일 유지. DB migration 0003은 테이블 및 컬럼 추가 방식.

## 시작 (테스트 DB 우선)
Node.js 22+, 기존 PostgreSQL, 업로드 폴더가 필요하다. `.env.example`을 `.env`로 복사하고 **테스트 전용 DB**와 기존과 동일한 설정을 입력한다. 운영 DB에 먼저 실행하지 않는다.

```bash
npm ci
npm run check
npm test
npm run migrate
npm run dev
```

기본 로컬 주소 http://localhost:3000 (HTTP 환경은 COOKIE_SECURE=false). 운영은 HTTPS, COOKIE_SECURE=true. 기존 계정이 있다면 그대로 로그인. 신규 설치만 `/login` 초기 관리자 생성 절차와 BOOTSTRAP_SECRET을 사용한다. 기존 bootstrap 정책 유지.

## OpenClaw 연결
1. 테스트 환경에서 설정 → 외부 AI / OpenClaw 연동 → API Key 발급. 실시간 저장 최소 권한: memos:write, tags:read, analysis:write. 일괄 분석에는 memos:read, attachments:read; 태그 구조 제안에는 organize:propose 추가.
2. `docs/API_SPEC.md`를 OpenClaw 개발 담당자에게 전달한다. 양쪽이 동일 규격을 사용해야 한다. 현재 OpenClaw 쪽에서 작성한 명세서는 전달받지 못했으므로 서버에서 신규로 정의한 계약이다.
3. OpenClaw PC의 안전한 비밀 저장소에 `MOA_API_BASE_URL=https://moa.nuni.co.kr/api/v1`, `MOA_API_TOKEN` 설정. 실제 비밀값을 Telegram 채팅, AI 프롬프트, Git, 로그에 넣지 않는다.
4. `/health`, `/me` 확인 후 테스트 메모 등록 → AI 결과 등록 → 화면 확인. 기존 OpenClaw 봇의 Telegram 토큰을 이 서버에 복제하지 말 것.

## 문서
- `docs/API_SPEC.md`: 양쪽 개발용 요청·응답 계약.
- `docs/OPENCLAW_HANDOFF.md`: OpenClaw PC 개발 지시서.
- `DEPLOY.md`: 기존 Docker + PostgreSQL 환경 배포, 백업 및 롤백.
- `docs/PRODUCT_SPEC.md`: 기존 요구사항 보존. v0.3 변경 우선순위는 `docs/V03_UPGRADE.md` 참조.
- `docs/IMPLEMENTATION_STATUS.md`: 테스트 결과 및 미검증 항목.

## 검증 범위
이 패키지는 개발 소스이며 운영 서버에 배포된 완제품이 아니다. Node 구문 검사와 25개 단위/모의 API 테스트를 통과했다. 이 환경에 PostgreSQL과 npm 의존성 캐시가 없어 DB 통합, 브라우저, 모바일 실기기, Docker 이미지, Grok/Telegram 실제 연동은 검증하지 못했다. 공개 서비스 전에는 보안·성능·개인정보 검토가 필요하다. 기존 서버의 업로드 용량, 인증 만료, 메모리 제약도 실제 테스트한다.
