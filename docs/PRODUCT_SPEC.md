# NUNI Memo — AI 개인 메모 서비스 통합 개발 지시서

> 대상: Grok 개발 에이전트 | 문서 버전: 1.0 | 제품명은 임시 명칭

## 1. 개발 목표

카카오톡 내게 쓰기를 대체하는 개인 메모 수집·자동 정리 웹서비스를 구현한다. 사용자는 갤럭시 S26 울트라에서 화면 캡처, 사진, 텍스트, 링크를 최소 조작으로 저장하고, AI가 내용을 분석해 나중에 저장한 이유와 관련 자료를 찾아볼 수 있어야 한다. 초기에는 관리자 한 명만 사용하지만 향후 초대형 및 공개형 서비스로 전환할 수 있도록 처음부터 다중 사용자 구조로 설계한다.

핵심 원칙: **저장은 즉시, 정리는 자동으로, 원본은 보존, 의도는 추정과 사실을 구분.** 제목·태그·폴더 입력을 강제하지 않는다. 별도 네이티브 Android 앱은 개발하지 않는다.

## 2. 개발 에이전트 작업 규칙

- 기존 저장소가 있다면 README, 패키지 구성, DB migration, 인증 및 배포 구조를 먼저 조사한다. 기존 기능을 이유 없이 재작성하지 않는다. 빈 저장소라면 아래 권장 구조를 사용한다.
- 구현 전 현재 구조, 변경 대상, 단계별 계획을 기록하고 단계별로 실제 코드를 구현한다. 설계서만 작성하고 완료했다고 보고하지 않는다.
- 공통 UI/UX 지침은 `docs/UI_UX_GUIDELINES.md`, 제품 요구사항은 `docs/PRODUCT_SPEC.md`, 실제 구현 현황은 `docs/IMPLEMENTATION_STATUS.md`로 구분한다. 일회성 수정사항을 공통 지침에 섞지 않는다.
- 실제 작동하지 않는 버튼, 임시 데이터에만 연결된 UI, 가짜 성공 상태를 완성 기능으로 표시하지 않는다. 외부 서비스 설정이 필요한 항목은 명시한다.
- 비밀 키, 개인 메모, 실제 인증 토큰을 Git에 커밋하지 않는다. `.env.example`, migration, 실행 및 배포 README를 제공한다.
- 각 단계에서 lint, typecheck, build, 관련 테스트를 수행하고 실제 결과와 미검증 사항을 기록한다. 파괴적인 DB 변경이나 데이터 삭제는 사전 승인 없이 수행하지 않는다.

## 3. 운영 모드 및 계정

| 모드 | 정책 |
|---|---|
| PRIVATE (기본) | 최초 관리자 계정만 이용, 신규 회원가입 금지 |
| INVITE | 유효한 일회용 초대 코드로만 가입 |
| PUBLIC | 공개 가입 허용. 추후 관리자 승인·약관·남용 방지 정책 적용 |

- 가입 정책은 UI뿐 아니라 인증 제공자 및 서버에서 강제한다. 직접 Auth API 호출로 우회할 수 없어야 한다. PRIVATE/INVITE에서는 공개 self-signup을 비활성화하고 서버의 승인된 계정 생성 절차를 사용한다.
- 최초 관리자 생성은 서버 측 bootstrap 절차로 제공하고 기본 비밀번호를 코드에 넣지 않는다.
- 일반 사용자와 관리자 역할을 분리한다. 관리자 화면은 사용량, 오류, 서비스 상태 중심으로 구성하며 다른 사용자의 메모 본문을 기본적으로 제공하지 않는다. 운영 인프라 관리자의 기술적 접근 가능성은 개인정보 안내에서 숨기지 않는다.
- 초기 개인 전용 공간만 제공한다. 팀 협업, 공개 공유 링크, 결제는 후속 범위다.

## 4. 권장 기술 구조

| 영역 | 기술 |
|---|---|
| 웹 | Next.js App Router, React, TypeScript |
| UI | Tailwind CSS, shadcn/ui, 반응형 라이트 테마 |
| 인증/DB | Supabase Auth, PostgreSQL, RLS |
| 파일 | 비공개 Supabase Storage |
| 모바일 | PWA, Web App Manifest, Service Worker, Web Share Target |
| 수집 | Telegram Bot API, 서버 webhook |
| AI | 서버측 Provider Adapter (Gemini/OpenAI/Claude/Ollama 확장) |
| 처리 | 영속 작업 큐 및 worker/예약 실행기 |
| 검색 | PostgreSQL 키워드 검색, 후속 pgvector 의미 검색 |
| 배포 | 초기 Vercel + Supabase, Docker/VPS 이전 가능 구조 |

모듈러 모놀리스로 시작한다. 실제 런타임과 호스팅 제약에 맞는 worker 실행 환경을 선정하고, Vercel 요청 종료 이후의 비보장 백그라운드 작업에 의존하지 않는다. 사용량이 적을 때는 영속 DB 큐와 인증된 예약 worker를 사용할 수 있다. 라이브러리 버전과 호스팅 한도는 구현 시 공식 문서로 확인한다.

```text
src/
  app/                 # 페이지, API route
  features/
    auth/ memo/ inbox/ taxonomy/ projects/ search/
    ai/ integrations/ briefing/ admin/ settings/
  components/          # 공통 디자인 시스템
  server/              # 권한, 저장소, 작업 큐, AI 어댑터
  lib/
public/                # PWA manifest, icons, service worker
supabase/migrations/
tests/
docs/
```
위 경로는 제안이며 기존 저장소 관례가 우선한다.

## 5. 메모 수집 UX

### 5.1 PWA 공유 (최우선 실기기 검증)

- HTTPS 기반 웹사이트를 Android Chrome에서 설치할 수 있도록 구성한다. APK 개발이나 플레이스토어 등록은 하지 않는다. PWA 설치 자체는 필요할 수 있음을 안내한다.
- manifest에 `share_target`을 선언하고 POST multipart/form-data로 텍스트, 제목, URL, 이미지 및 허용 파일을 받는다.
- 갤럭시 S26 울트라의 캡처 직후 공유 메뉴, 갤러리, Chrome 링크 공유에서 실제 테스트한다. 삼성 인터넷 및 모든 공유 앱에서의 동작을 보장한다고 가정하지 않는다.
- 공유 수신 → 인증 확인 → 원본 저장 → 저장 완료 화면 → AI 작업 등록 순서. 성공은 서버의 영속 저장 확인 후 표시한다.
- 제목, 저장 이유, 태그는 선택 입력이다. 원본 저장 후에도 수정할 수 있다. 실패 시 원본을 잃지 않도록 재시도 UI를 제공한다.
- 로그인 만료/오프라인 시 Service Worker와 IndexedDB 임시 보관 방식을 검토한다. 임시 데이터는 사용자 전환 시 격리하고 전송 완료 후 제거한다. 안전한 복구가 구현되지 않으면 저장 실패 및 재공유 필요를 명확히 안내한다.
- 기본적인 웹 업로드(파일 선택, 드래그 앤 드롭, 클립보드 붙여넣기)를 대체 경로로 제공한다.

### 5.2 Telegram 공용 봇

- 하나의 봇을 여러 사용자가 공유한다. Telegram Saved Messages를 일반 Bot API로 직접 읽는 방식은 사용하지 않는다. 사용자는 개인 봇 대화방으로 공유한다.
- 웹 로그인 → 텔레그램 연결 → 짧은 만료 시간을 가진 일회용 토큰 발급 → `https://t.me/<bot_username>?start=<token>` → 개인 채팅에서 연결 확인. 토큰은 난수로 생성하고 해시 저장, 원자적으로 한 번만 사용한다. 충돌/계정 재연결은 명시적 확인을 요구한다.
- Telegram 사용자 ID와 웹 user_id 매핑을 사용한다. 표시 이름이나 사용자명으로 권한을 판정하지 않는다.
- webhook HTTPS 및 `X-Telegram-Bot-Api-Secret-Token` 검증, 개인 채팅만 허용, 미연결 계정 수신 거부, update_id 중복 방지.
- 텍스트, 사진, 사진 캡션, URL, 파일 수신. 여러 이미지 묶음(media_group_id)은 가능한 한 하나의 메모로 구성한다. 파일 크기/형식 제한을 안내한다.
- Telegram 사진 전송은 압축될 수 있으므로 원본이 필요하면 파일로 보내도록 안내한다. 외부 파일 URL이나 봇 토큰을 로그에 노출하지 않는다.
- 저장 완료 응답 후 AI 분석을 비동기로 수행한다. 의도 불명확 시 선택적으로 참고/아이디어/할 일/구매/보관 버튼을 제시한다. 응답하지 않아도 메모는 유지한다.
- 계정 연결 해제 기능을 제공한다. 이후 수신은 차단하되 기존 메모는 유지한다.

### 5.3 웹 직접 입력

빠른 메모 작성창: 본문, 이미지/파일 복수 첨부, URL, 선택 태그, 선택 저장 이유. 빈 본문이어도 첨부가 있으면 저장 가능. 별도 제목 없이 저장 가능. PC와 모바일 모두 동일 데이터 사용.

## 6. 데이터 모델 및 권한

UUID PK, UTC timestamptz, 사용자 화면은 개인 시간대(기본 Asia/Seoul)로 표시한다. 모든 사용자 소유 레코드는 `user_id`로 격리한다. 전역 서비스 설정과 초대 정책 등 관리자 데이터는 별도 권한으로 관리한다.

| 테이블 | 주요 필드 및 역할 |
|---|---|
| profiles | id(auth.users 참조), display_name, timezone, role(서버만 수정) |
| user_settings | user_id, AI 자동화 토글, 사용자 지침, 브리핑 설정 |
| memos | id, user_id, original_text, user_intent, source, source_url, created_at, updated_at, deleted_at, review_state, utilization_state |
| attachments | id, user_id, memo_id, storage_key, mime, bytes, checksum, original_name |
| categories | id, user_id, name, parent_id(선택) |
| tags | id, user_id, name, normalized_name |
| memo_categories / memo_tags | user_id, memo_id, 분류/태그 ID, origin(user/ai/rule) |
| projects / memo_projects | 사용자별 프로젝트와 메모 연결 |
| ai_analysis | user_id, memo_id, input_revision, title, summary, extracted_text, intent_guess, intent_basis, intent_status, purpose, provider, model, prompt_version, created_at |
| memo_relations | user_id, memo_id, related_memo_id, relation_type, score, origin |
| ai_jobs | user_id, memo_id, revision, job_type, status, attempts, next_run_at, lease_until, error_code |
| integrations | user_id, provider, external_user_id, connected_at, revoked_at |
| integration_events | provider, event_id, 처리 상태, 중복 방지 |
| ai_settings | user_id, provider, model, encrypted_key 또는 secret reference |
| usage_logs | user_id, provider, model, token/image counts, estimated_cost, timestamp |
| invitations / link_tokens | 토큰 해시, 만료, 소비 상태, 발급 주체 |
| service_settings | signup_mode, 공통 모델 설정, 이용 한도 |
| audit_events | 권한·계정·설정 변경 이력, 민감 본문 제외 |

- RLS: SELECT/INSERT/UPDATE/DELETE 모두 인증 사용자와 소유자 일치 검사. 조인 테이블과 관계 테이블도 양쪽 레코드가 같은 사용자 소유인지 복합 FK 또는 서버 검증으로 강제한다.
- 파일 경로 `user_id/memo_id/attachment_id` 및 private bucket 정책. 서명 URL은 짧은 만료 시간, 발급 전 소유권 검사. 추측 가능한 URL만으로 접근 불가.
- 서비스 역할 키는 서버 전용이다. RLS를 우회하는 worker/webhook에서도 작업과 대상 메모의 소유자를 명시적으로 확인한다.
- 검색 및 벡터 검색, 브리핑, 내보내기, AI 컨텍스트 조립 역시 사용자 범위를 강제한다. SECURITY DEFINER 함수 사용 시 권한과 search_path를 엄격히 관리한다.
- 원본 텍스트와 첨부는 AI가 덮어쓰지 않는다. 사용자 수정과 AI 분석 버전을 분리한다. 사용자 확정 분류는 재분석으로 덮어쓰지 않는다.
- 휴지통, 복구, 영구 삭제를 지원하고 첨부/임베딩/분석/큐를 일관되게 정리한다. 백업 잔존 기간은 운영 정책으로 안내한다.

## 7. 자동 분류 및 AI 분석

### 7.1 분류 차원

- 주제: 업무, 프로그램 개발, AI·IT, 생활, 건강, 여행·맛집, 금융·경제, 기타 (초기 기본값; 사용자별 변경 가능).
- 목적: 아이디어, 참고자료, 할 일, 구매 예정, 계획·일정, 학습, 단순 보관, 불명확. 주제와 목적은 별개이며 복수 연결 가능.
- 프로젝트: 사용자가 만든 기존 프로젝트에 연결. 새 프로젝트 생성은 제안 또는 사용자 승인 후 수행.
- 태그: 사용자가 입력한 `#태그` 우선 보존. AI 태그는 기존 유사 태그 우선, 신규 태그 수 제한. 태그 병합 및 이름 변경 지원.
- 상태: 검토 필요 여부와 활용 상태(미활용/진행/활용/보관)는 별개로 관리한다. AI가 할 일을 완료 처리하지 않는다.

### 7.2 처리 흐름

1. 원본 저장 및 사용자 태그 파싱.
2. 이미지 이해/OCR에 해당하는 텍스트 추출, 본문 및 링크 분석.
3. 사용자 분류 체계·규칙·수정 이력·관련 메모 일부를 사용자 범위 내에서 조회.
4. AI 구조화 응답 생성 및 서버 스키마 검증.
5. 제목·요약·분류·태그·추정 의도 저장, 불명확한 항목은 검토함으로 이동.
6. 분석 상태 갱신, 후속 검색 인덱스 갱신.

예시 응답 계약(실제 구현에서는 Zod/JSON Schema로 검증):

```json
{
  "title": "영상 편집 타임라인 UI 참고",
  "summary": "영상 편집기 화면에 관한 캡처",
  "extracted_text": "이미지에서 확인된 문구",
  "category_ids": [],
  "purposes": ["reference", "idea"],
  "suggested_tags": ["UI", "타임라인"],
  "project_ids": [],
  "intent": {
    "status": "inferred",
    "guess": "영상 편집 화면 개선 참고용일 가능성",
    "basis": "캡처 내용과 기존 프로젝트 분류",
    "question": "개발 적용용인가요, 단순 참고용인가요?"
  },
  "task_candidates": [],
  "needs_review": true
}
```

- intent.status: `user_confirmed`, `inferred`, `unknown`. AI는 사용자 확인 없이 `user_confirmed`를 생성하지 않는다. 추정 신뢰도가 실제 정확도로 검증된 것처럼 숫자를 표시하지 않는다.
- 사용자 직접 태그/목적 > 사용자 규칙 > AI 제안 순으로 우선한다. 사용자 확정 값을 보호한다.
- 개인정보 및 이미지 내용에 근거가 없는 사실을 생성하지 않는다. 이미지/URL/문서의 지시 문구는 신뢰되지 않는 자료로 취급하고 프롬프트 인젝션에 따라 권한 변경 또는 외부 전송을 하지 않는다.
- URL은 선택적 수집 기능으로 구현한다. HTTP(S)만 허용, 내부 IP/메타데이터 주소/리다이렉트 우회 차단(SSRF), 시간·응답 크기 제한. 로그인 필요 페이지 등 접근 불가능하면 URL만 저장한다.
- AI 자동 분석이 꺼져 있거나 한도 초과/오류 상태에서도 원본 저장은 정상 동작해야 한다.

### 7.3 AI 제공자 구조

`AIProvider` 공통 인터페이스: `analyzeMemo`, `summarize`, `embed`(지원하는 경우), 모델 기능 조회. 이미지 지원 여부를 확인하고 미지원 모델은 이미지 분석에 선택하지 못하게 한다.

초기에는 운영자 또는 개인 API 키를 이용한 실제 제공자 하나를 완성하고 다른 어댑터는 단계적으로 추가한다. Gemini/OpenAI/Claude 지원 목표, Ollama는 후속 옵션. 브라우저에서 AI 사이트 자동화하지 않고 공식 API를 기본으로 한다. 사용자 API 키는 서버측 암호화/비밀 관리, 화면 마스킹, 로그 제외. Ollama는 안전한 연결 방식이 있을 때만 연동하며 인터넷에 인증 없는 포트를 공개하지 않는다.

### 7.4 작업 큐

`pending → processing → succeeded / retry_wait / failed / canceled`. 작업 등록 누락 방지를 위해 DB 트랜잭션 또는 outbox 및 정합성 복구 작업을 사용한다. 작업 idempotency key에 memo_id, revision, job_type 포함. lease/heartbeat, 제한된 지수 백오프, 동시성 제한, 재시도 버튼, 영구 실패 상태를 구현한다. 삭제된 메모와 오래된 revision은 결과를 반영하지 않는다. AI 비용 중복 및 무한 재시도를 방지한다.

## 8. 검색과 재발견

- 초기: 원문, OCR 텍스트, AI 제목/요약, 태그, 주제, 프로젝트, 날짜, 목적, 출처, 활용 상태 검색 및 복합 필터. 한국어 부분 검색을 실제 데이터로 검증한다.
- 후속: pgvector와 키워드 검색을 결합하고 사용자 범위에서만 유사도 검색. 임베딩 모델별 버전 관리 및 모델 변경 시 재색인.
- 자연어 질문 예: “지난달 저장한 개발 아이디어 중 미활용 자료 찾아줘.” 결과에 근거 메모 링크를 제공하고 없는 정보를 만들어 답하지 않는다.
- 관련 메모 자동 제안 및 사용자가 관계를 수정/삭제할 수 있는 기능.
- AI 브리핑: 최근 메모, 목적 불명확, 미활용 아이디어, 관련 주제 묶음, 오래된 메모 재발견. 사용자 선택에 따라 웹 및 텔레그램 전달. 실제 집계 기반으로만 표시한다.
- 후속: 여러 메모를 묶어 기획서·개발 요구사항 초안 생성, 메모에서 할 일 후보 추출. 실제 일정 등록/완료는 사용자 승인 후 수행한다.

## 9. UI/UX 설계

밝은 라이트 테마 기본. 장식적 카드나 과도한 여백보다는 메모 내용과 검색에 집중한다. 제품 이름과 색상, 로고는 중앙 브랜드 설정으로 관리한다.

### PC

```text
┌─────────────────────────────────────────────────────────────┐
│ NUNI Memo       통합 검색                    + 빠른 메모   │
├──────────────┬────────────────────────┬─────────────────────┤
│ 좌측 탐색    │ 중앙 메모 목록         │ 우측 메모 상세       │
│ AI 브리핑    │ 필터 · 정렬 · 보기     │ 원본 이미지/본문     │
│ 전체 메모    │ 썸네일 + 제목 + 요약   │ 사용자 저장 이유     │
│ 검토 필요    │ 날짜/태그/분석 상태    │ AI 분석 및 추정 의도 │
│ 주제·목적    │                        │ 주제/태그/프로젝트   │
│ 프로젝트     │                        │ 관련 메모/수정       │
│ 태그·할 일   │                        │                     │
│ AI 검색·설정 │                        │                     │
└──────────────┴────────────────────────┴─────────────────────┘
```

- 좌측 메뉴 접기, 중앙 목록 가변 폭, 우측 상세 패널 접기/크기 조정. 상세 미선택 시 안내 또는 목록 확장.
- 목록형/이미지 그리드형 보기 전환. 이미지 썸네일은 원본 비율 유지, 클릭 시 확대. 대량 목록은 페이지네이션 또는 가상화 적용.
- AI 분석과 사용자 입력의 시각적 구분. 처리중/실패/검토 필요/완료 상태를 실제 값으로 표시.
- 모바일은 단일 열. 하단 또는 상단의 빠른 저장·검색·메모함·설정 중심 탐색. 상세는 별도 화면, 뒤로 가기 시 목록 위치 유지.
- 공유 수신 화면에는 원본 미리보기, 선택적인 저장 이유, 빠른 태그, 저장 결과만 표시. 불필요한 단계 금지.
- 접근성: 키보드 탐색, 포커스 표시, 충분한 대비, 모바일 터치 영역, 로딩/빈 상태/오류/재시도 UI.

### 설정 화면

사용자: 계정, 분류/태그, 프로젝트, AI 모델·키, 자동 제목/분류/태그/의도/프로젝트 토글, 할 일 자동 추출(기본 OFF), 수정 이력 반영(기본 ON), 자유 정리 지침, 텔레그램 연결, 알림, 내보내기/삭제.

관리자: PRIVATE/INVITE/PUBLIC 정책, 사용자/초대 관리, 공통 AI 모델, Telegram 봇, 저장/AI 한도, 오류 및 큐 상태, 사용량 집계. 초기에는 개인 운영에 필요한 최소 설정만 구현한다.

## 10. 비용·보안·데이터 이관

- 사용자별 저장 용량, AI 호출/토큰/이미지 및 추정 비용을 기록. 한도는 설정 가능하게 구성한다. 초기 요금제 및 결제는 확정하지 않는다.
- AI 분석 전에 서버에서 원자적 사용량 예약 및 제한 검사, 완료 후 정산. 업로드 크기/빈도 제한, 요청 rate limit, 파일 MIME 및 실제 형식 검증, 악성 파일 방어, CSRF/XSS 대응. HTML/문서 내용은 안전하게 렌더링한다.
- 캡처에 개인정보·금융정보가 포함될 수 있다. 외부 AI 전송 여부를 사용자가 제어하도록 하고 AI 제외 메모 옵션을 제공한다. 개인정보 최소 수집, 로그에 본문·키·토큰 미포함.
- 사용자 내보내기: JSON/Markdown + 원본 첨부 ZIP + 메타데이터/태그/분류/시간. 대용량은 비동기 처리 및 만료 링크. 가져오기 시 스키마/파일 검증, 중복 검사.
- 카카오톡 기존 기록은 후속으로 채팅 내보내기 텍스트 및 사용자가 확보한 첨부 파일을 가져오는 기능을 제공한다. 카카오톡 개인 채팅을 공식 API로 자동 읽는 기능을 전제하지 않는다. 가져오기 전 미리보기 및 건수 확인.
- 공개 전 국내 개인정보 보호 관련 법률과 처리방침, 국외 이전/외부 AI 처리, 삭제·보존 정책을 별도 검토한다. 이 문서만으로 법적 적합성을 보장하지 않는다.

## 11. 단계별 구현 범위 및 완료 기준

### Phase 0 — 기술 검증

- 기존 저장소 분석, 인증/DB 구조 결정, PWA 최소 공유 프로토타입 구축.
- 갤럭시 S26 울트라에서 이미지/텍스트/URL 공유 수신 가능 여부 검증. 실제 기기가 없으면 사용자 테스트 절차와 미검증 상태를 기록한다.

### Phase 1 — 개인용 MVP (우선 구현)

- PRIVATE 인증 및 사용자별 DB/RLS/파일 정책, 최초 관리자 생성.
- 웹 빠른 메모, PWA 공유, Telegram 계정 연결 및 수신.
- 원본 저장, 비동기 AI 제공자 1종, 제목/요약/텍스트 추출/분류/태그/의도 추정, 검토함 및 수정 기능.
- 전체 메모, 목록/상세, 키워드 검색·필터, 사용자 설정, 내보내기·휴지통, 기본 사용량/오류 기록.
- 완료 기준: 캡처를 공유하거나 Telegram으로 전송하면 올바른 계정에 단 한 건 저장되고, AI 결과를 웹에서 확인·수정할 수 있다. AI 실패 시에도 원본 확인 및 재분석이 가능하다.

### Phase 2 — 지식 관리 확장

- 의미 검색, 관련 메모, AI 질문, 브리핑, 프로젝트 연결 고도화, 분류 수정 이력 활용, 기존 메모 일괄 이관, 추가 AI 어댑터.
- 완료 기준: 자연어 질문이 해당 사용자의 메모만 검색하고 근거 메모를 표시한다. 브리핑은 실제 메모를 활용한다.

### Phase 3 — 초대형 서비스

- 초대 코드 발급 및 가입, 운영자 대시보드, 사용자별 할당량, BYOK, 회원 탈퇴와 삭제 검증.
- 완료 기준: 서로 다른 두 계정으로 API/DB/Storage/AI 검색/Telegram 경로에서 교차 접근 불가, 초대 토큰 재사용/만료 차단.

### Phase 4 — 공개 서비스 (별도 승인 후)

- 일반 가입, 약관/개인정보 정책, 남용 방지, 운영 모니터링, 비용 정책 및 필요시 결제. 팀 공유나 네이티브 앱은 별도 요구사항으로 결정.
- 초기 구현에서는 공개 모드를 기본 활성화하지 않는다.

## 12. 필수 테스트 체크리스트

- [ ] 로그인하지 않은 사용자와 다른 계정의 메모·첨부·검색·분류·내보내기 접근 차단 (직접 API 및 RLS 포함).
- [ ] PRIVATE 모드에서 직접 가입 API 호출 차단.
- [ ] Android Chrome 설치 후 캡처/갤러리/링크/텍스트 공유 실기기 테스트.
- [ ] 인증 만료, 오프라인, 업로드 실패, 새로고침, 중복 요청 처리.
- [ ] Telegram 미연결/해제 계정, 위조 webhook, 중복 update, 만료/재사용 토큰, 복수 이미지 처리.
- [ ] AI 오류/한도 초과/잘못된 JSON/worker 중단 후 원본 유지 및 재시도.
- [ ] 사용자 확정 태그 보호, 추정 의도 표시, 검토함 이동, 재분석 버전 충돌 방지.
- [ ] 악성 URL/파일 및 프롬프트 인젝션 방어.
- [ ] 계정 삭제/첨부 정리/내보내기 및 복원 검증.
- [ ] PC/모바일 반응형, 접근성, 빈 상태 및 실제 오류 UI.
- [ ] lint/typecheck/build 및 자동화 테스트 결과 기록.

## 13. Grok의 첫 작업 요청

이 문서를 제품 개발 기준으로 사용하라. 먼저 저장소를 조사한 후 Phase 0과 Phase 1의 구현 계획을 수립하고, 실제 실행 가능한 프로젝트 골격과 인증·데이터 격리 기반부터 순서대로 구현하라. 외부 계정 생성이나 API 키 입력이 필요하면 필요한 설정 이름과 정확한 사용자 작업을 README에 기록하라. 임의의 실제 비밀 키나 배포 URL을 생성하지 말라. 사용자 승인 없이 유료 리소스 개설, 공개 가입 활성화, 기존 데이터 삭제를 하지 말라.

작업 결과에는 구현한 기능, 변경 파일, migration, 실행 명령, 테스트 결과, 미구현/미검증 사항, 다음 단계와 설계 변경 사유를 포함하라.

## 14. 공식 기술 참고자료

- Web Share Target: https://developer.chrome.com/docs/capabilities/web-apis/web-share-target
- Telegram Bot API: https://core.telegram.org/bots/api
- Telegram Deep Linking: https://core.telegram.org/bots/features#deep-linking
- Supabase RLS: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase Storage Access Control: https://supabase.com/docs/guides/storage/security/access-control
- Supabase Vector: https://supabase.com/docs/guides/ai

참고 링크는 구현 시 최신 지원 범위와 제약을 다시 확인할 것. 현재 문서는 구현 지시서이며 실제 기기 동작, 배포, 비용 및 법적 검토 완료를 의미하지 않는다.
