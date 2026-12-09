# NUNI MOA v0.5.0 — 웹 통합 개발본

**기준:** 보관된 `NUNI_MOA_full_source_v0.3.zip` 전체 소스. 현재 OVHCloud의 실제 WebDAV 적용본은 제공되지 않아 직접 병합하지 못했다. WebDAV와 로컬(마운트 NAS 포함) 어댑터를 이 소스에서 새로 제공한다. 운영 설정을 확인한 뒤 스테이징에 먼저 배포한다.

## 범위
- 계층형 태그: 짧은 이름/자동완성, 중복 이름의 전체 경로 선택, 다중 분류, AND/OR, 빈 폴더 숨김, 미사용 태그 정리, 기존 이동/병합 승인, 변경 영향 미리보기, 이력 및 이전 경로 별칭.
- 일반 텍스트와 Markdown 원문/미리보기, 체크리스트, 기본 서식, 이미지/파일 참조, 최초 수집 본문과 사용자 편집 및 AI 분석 분리.
- 첨부파일 라이브러리, 파일 추가/삭제/다운로드, 저장소 상태, 실패 파일 정리 대기열.
- TXT/MD 가져오기, 자체 ZIP 패키지(첨부 포함) 가져오기/내보내기, 선택 내보내기, 첫 태그 계층 폴더, 상대 첨부 경로.
- UUID 위키링크, 직접 연결, 역방향 연결, 미연결 제목, 언급, AI 추천 승인/거절, 전체/개별 그래프.
- 외부 OpenClaw API v1 유지, AI 추천 제출 경로 추가. 기존 봇은 그대로 사용 가능하나 추천 요청은 스킬을 추가해야 한다.
- **제외:** Alibaba→OVH 데이터/첨부 이전, Windows 포스트잇, 전용 데스크톱 API, 오프라인·양방향 동기화. 운영 서버 이전 작업 자체도 수행하지 않는다.

## 실행
Node.js 22 이상, PostgreSQL, npm 필요.
```sh
cp .env.example .env
# .env를 실제 환경에 맞게 편집. 기존 비밀키를 덮어쓰지 말 것.
npm ci
npm run migrate
npm run dev
```
`npm run migrate`는 현재 연결된 DB의 스키마를 준비하는 명령으로, 다른 서버 데이터 복사/복원과 다르다. 운영 DB에 접속하기 전에 환경변수를 확인한다. 최초 관리자 생성은 아래 `docs/V05_DEPLOY.md` 참고.

## 검증
```sh
npm run check
npm test
```
기존 25개 + 신규 11개 = 36개 단위/모의 테스트 통과. 이 제작 환경에서는 npm registry DNS 해석 실패로 pg/bcryptjs 설치 불가, 실제 DB·Docker·NAS·브라우저 통합 시험은 미수행. `scripts/staging-smoke.mjs`는 두 개의 별도 테스트 토큰으로 실행하는 기존 외부 API 통합 시험이며 자동 실행되지 않는다.

- [배포 및 주의사항](docs/V05_DEPLOY.md)
- [기능 구현 범위 및 제약](docs/V05_STATUS.md)
- [기존 API 명세](docs/API_SPEC.md) / [신규 API](docs/V05_API.md)
- [OpenClaw 기존 연동](docs/OPENCLAW_HANDOFF.md)

`DEPLOY.md` 및 과거 버전 문서는 v0.3 당시 자료이며 이번 배포에는 V05_DEPLOY.md를 우선한다.
