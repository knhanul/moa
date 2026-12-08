-- v0.3: additive. Existing memos.tags and ai_analysis.suggested_tags remain authoritative.
CREATE TABLE IF NOT EXISTS moa_api_tokens (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 name text NOT NULL, token_hash text UNIQUE NOT NULL, prefix text NOT NULL, scopes text[] NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, last_used_at timestamptz, revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS moa_api_tokens_owner ON moa_api_tokens(user_id);
CREATE TABLE IF NOT EXISTS moa_tag_paths (
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, path text NOT NULL,
 PRIMARY KEY(user_id,path)
);
CREATE TABLE IF NOT EXISTS moa_tag_aliases (
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, alias text NOT NULL, target text NOT NULL,
 PRIMARY KEY(user_id,alias)
);
CREATE TABLE IF NOT EXISTS moa_ingest_events (
 user_id uuid NOT NULL, source_id text NOT NULL, memo_id uuid NOT NULL,
 PRIMARY KEY(user_id,source_id), FOREIGN KEY(memo_id,user_id) REFERENCES memos(id,user_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS moa_tag_plans (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 operations jsonb NOT NULL, fingerprint text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 applied_at timestamptz, expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours'
);
CREATE INDEX IF NOT EXISTS moa_tag_plans_owner ON moa_tag_plans(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS moa_memos_tags_gin ON memos USING gin(tags);
CREATE INDEX IF NOT EXISTS moa_analysis_tags_gin ON ai_analysis USING gin(suggested_tags);
ALTER TABLE memos ADD COLUMN IF NOT EXISTS pending_tags jsonb NOT NULL DEFAULT '[]';
ALTER TABLE memos ADD COLUMN IF NOT EXISTS ai_tag_proposals jsonb NOT NULL DEFAULT '[]';
