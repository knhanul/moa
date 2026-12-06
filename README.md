# 누니 모아 NUNI MOA 0.2
**Memory Organization Assistant — 모아두세요. 정리는 누니가 할게요.**

기존 `moa-main.zip`의 PostgreSQL 스키마·bcrypt 비밀번호·서명 쿠키 형식·URL·업로드 볼륨을 유지하는 경량 재구현입니다. 기존 Next.js 대신 Node.js 22 HTTP 서버 + HTML/CSS/JavaScript를 선택했습니다. 이유는 첨부된 운영 문서의 1GB 미만 서버 및 256MB 앱 제한이며, 실제 메모리 측정은 아직 하지 못했습니다. 사용자는 기존 웹 UI의 대체 버전으로 검토한 후 배포해야 합니다. 기존 저장소와 운영 서버에는 변경하지 않았습니다.

## 로컬 개발
Node.js 22 이상, PostgreSQL 16 권장(기존 운영 버전), npm 필요. 별도 테스트 DB를 만든 후:
```bash
npm ci
cp .env.example .env
# .env에 테스트 DB URL, 랜덤 SESSION_SECRET (32자 이상), BOOTSTRAP_SECRET 설정
# 로컬 http에 한해 COOKIE_SECURE=false, APP_URL=http://localhost:3000, UPLOAD_DIR=./uploads
npm run migrate
npm run dev
```
초기 관리자가 없는 경우에만 `/api/admin/bootstrap` POST(JSON `secret,email,password,name`)로 생성. 기존 관리자 계정은 그대로 사용. 비밀번호는 8자 이상, UTF-8 72바이트 이하. 기존 SESSION_SECRET이 32자 미만이면 충분히 긴 값으로 변경하고 다시 로그인해야 함. 기본 비밀번호는 없음. 브라우저에서 `http://localhost:3000/login` 접속.

## 기능
- 텍스트, 링크, 복수 파일, 이미지, 붙여넣기/드래그 업로드, 검색/분류/태그/프로젝트/고정/활용 상태, 휴지통/복원/영구삭제, 관련 메모, JSON 내보내기.
- PC 3단 레이아웃, 모바일 반응형, 실제 DB 통계 기반 브리핑, 개인 정리 지침, 개인·초대·공개 가입 모드.
- Android PWA manifest 및 multipart 공유 POST, Telegram 웹훅/계정 연결/파일 수집.
- OpenAI 공식 API를 사용한 실제 텍스트·이미지 분석, 자동 분류/요약/추정 의도, DB 영속 큐와 재시도/일일 호출 한도. 동의한 최근 30개 메모를 대상으로 AI 질문. URL 원문 자동 크롤링은 하지 않음.
- AI 기본 동의는 꺼져 있음. 설정에서 활성화하거나 웹 메모별 허용. PWA/Telegram은 계정 기본 설정을 적용. 이미지 3장·합계 12MB까지 분석, GIF·일반 파일 내용 분석 제외.

## 검증 상태 및 배포
`npm run check`, `npm test`는 외부 모듈 설치 없이 실행 가능. 실제 DB/외부 API/스마트폰 테스트 결과는 `docs/IMPLEMENTATION_STATUS.md` 참조. 운영 배포 절차는 `DEPLOY.md`, 구조와 UI 원칙은 `docs/ARCHITECTURE.md` 및 `docs/UI_UX_GUIDELINES.md`. 원래 요구사항 전체는 `docs/PRODUCT_SPEC_ORIGINAL.md`에 보존.
