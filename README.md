# Moa

생각과 자료를 모아두는 AI 개인 메모 서비스.

## 기술 스택
- Next.js standalone + TypeScript + Tailwind + shadcn/ui
- 일반 PostgreSQL (DATABASE_URL)
- 자체 세션 인증 (httpOnly 쿠키 + bcrypt)
- 로컬 파일 저장 (UPLOAD_DIR)

## 시작하기
```bash
npm install
cp .env.example .env.local
npm run dev
```

OpenAI / Telegram 키가 없으면 해당 기능은 자동으로 비활성화됩니다.
