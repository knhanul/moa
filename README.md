# Moa

생각과 자료를 모아두는 AI 개인 메모·자료 수집 서비스.

카카오톡 내게 쓰기를 대체하는 웹 기반 수집·자동 정리 도구.

## 기술 스택
- Next.js App Router + TypeScript + Tailwind + shadcn/ui
- Supabase (Auth, PostgreSQL + RLS, Storage)
- PWA + Web Share Target
- Telegram Bot API
- AI Provider Adapter

## 시작하기
```bash
npm install
cp .env.example .env.local
# 환경 변수 설정 후
npm run dev
```

최초 관리자 생성은 README 내용 및 `/api/admin/bootstrap` 참고.
