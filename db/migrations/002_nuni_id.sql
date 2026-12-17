-- 누니 ID(id.nuni.co.kr, 카카오) 로그인 연결
-- 누니 회원 ID(OIDC sub, UUID) 로만 연결한다. 이메일·이름으로는 절대 연결하지 않는다.

CREATE TABLE IF NOT EXISTS user_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('nuni-id')),
  subject TEXT NOT NULL CHECK (subject ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  nickname TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ,
  CONSTRAINT uq_user_identities_provider_subject UNIQUE (provider, subject),
  CONSTRAINT uq_user_identities_user_provider UNIQUE (user_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_user_identities_user_id ON user_identities (user_id);

-- 누니 ID 로 시작한 세션의 id_token (통합 로그아웃 id_token_hint 용, 세션과 함께 삭제됨)
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS nuni_id_token TEXT;
