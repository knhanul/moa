-- 0002/0003 이후 코드가 참조하지만 마이그레이션에 빠져 있던 테이블·컬럼을 보강한다.
-- 순수 PostgreSQL, 추가만 하며 기존 행은 변경·삭제하지 않는다 (IF NOT EXISTS).
ALTER TABLE memos ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS provider TEXT;
ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS model TEXT;

CREATE TABLE IF NOT EXISTS ai_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  memo_id UUID REFERENCES memos(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL DEFAULT 'analyze',
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS link_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS memos_user_created_idx ON memos (user_id, created_at DESC) WHERE deleted_at IS NULL;
