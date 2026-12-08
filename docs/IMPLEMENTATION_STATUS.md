# v0.3.0 구현/검증 상태

기준: 첨부된 NUNI_MOA_full_source_v0.2.zip을 실제 추출한 뒤 수정. 기존 마이그레이션 0001, 0002 보존. 신규 0003은 additive. 기존 서버 접근/배포 없음.

## 작성된 코드
- `lib/tags.mjs`: 태그 문법, 계층, 별칭 해석, 모호성 처리, 구조 변경 검증.
- `lib/external.mjs`: 인증 토큰, scope, 외부 v1 API, AI 분석 저장, 태그 제안 및 웹 승인.
- `server.mjs`: 외부 라우팅, 원본 우선 저장, 트랜잭션 중복 방지, 계층 검색, 사용자별 태그 연결, 기존 API 보존.
- `public/app.js`, `style.css`: 기존 3단 UI 및 PWA 유지; 태그 트리, 간편 입력, AI 정리실, API 키 발급/폐기, 개별 태그 승인.
- `db/migrations/0003_external_tags.sql`: 키/태그/별칭/이벤트/계획 테이블과 제안 컬럼.
- `.env.example`: 서버 자체 AI 기본 비활성화, 별도 봇 토큰 미사용 권고.

## 수행한 검증
- Node.js 22.16.0: npm run check 통과.
- npm test: 25개 통과 (기존 7 + 태그 9 + 외부 API 모의 테스트 9). 실제 PostgreSQL 연결 없이 pure function 및 fake DB/controller 테스트. 실 DB 소유권 검사와 파일 저장, SQL 마이그레이션 성공을 보증하지 않는다.
- npm ci --offline: ENOTCACHED (xtend 등의 캐시가 없음). 의존성 설치 및 서버 구동 미완료.

## 배포 전 미검증
- 복제 PostgreSQL DB에서 migration, 이전 계정/메모/첨부 복구 및 CRUD, 실제 파일/데이터 트랜잭션, 동시 요청과 키 폐기, 사용자 간 데이터 격리, 버전 충돌, 태그 재구성, 파일 업로드 용량. 테스트용 smoke script 별도 실행.
- PC/모바일 UI 브라우저 렌더링, 갤럭시 공유, Telegram 및 Grok 실연동, Docker/nginx, 기존 저메모리 서버 부하.
- 기존 주제/프로젝트의 자동 태그 전환, OpenClaw PC 스킬, 모델 호출 전 비공개 분기, 원격 비밀 전달/보관은 구현하지 않았다.
- 공개 운영용 개인정보 정책, 강한 DB RLS, 계정 삭제/전체 파일 백업, 태그 변경 실행 취소, 대규모 사용자 성능·모니터링은 후속 범위.
- 사용자별 배열 및 태그 그래프 방식은 개인/소규모 환경을 우선한 설계. 기존 인증·파일 저장 방식을 유지하지만 실제 운영 보안 감사 전 다중 사용자 공개 금지 권장.
