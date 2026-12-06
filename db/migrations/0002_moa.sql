-- Additive migration; preserves existing accounts, memos and attachments.
ALTER TABLE memos ADD COLUMN IF NOT EXISTS title text;
ALTER TABLE memos ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT '';
ALTER TABLE memos ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT '';
ALTER TABLE memos ADD COLUMN IF NOT EXISTS project text NOT NULL DEFAULT '';
ALTER TABLE memos ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE memos ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'unused';
ALTER TABLE memos ADD COLUMN IF NOT EXISTS pinned boolean NOT NULL DEFAULT false;
ALTER TABLE memos ADD COLUMN IF NOT EXISTS review boolean NOT NULL DEFAULT false;
ALTER TABLE memos ADD COLUMN IF NOT EXISTS ai_allowed boolean NOT NULL DEFAULT false;
ALTER TABLE memos ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
ALTER TABLE memos ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS extracted_text text;
ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS intent_basis text;
ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS intent_status text;
ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS provider text;
ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS model text;
ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS revision integer;
ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS purpose text;
ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS project text;
ALTER TABLE ai_analysis ADD COLUMN IF NOT EXISTS question text;
CREATE UNIQUE INDEX IF NOT EXISTS moa_memo_owner_idx ON memos(id,user_id);
-- NOT VALID leaves any historical bad data untouched; new records are enforced.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='moa_attachment_owner_fk' AND conrelid='attachments'::regclass) THEN
 ALTER TABLE attachments ADD CONSTRAINT moa_attachment_owner_fk FOREIGN KEY(memo_id,user_id) REFERENCES memos(id,user_id) ON DELETE CASCADE NOT VALID;
END IF; IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='moa_analysis_owner_fk' AND conrelid='ai_analysis'::regclass) THEN
 ALTER TABLE ai_analysis ADD CONSTRAINT moa_analysis_owner_fk FOREIGN KEY(memo_id,user_id) REFERENCES memos(id,user_id) ON DELETE CASCADE NOT VALID;
END IF; END $$;
CREATE TABLE IF NOT EXISTS moa_settings(user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, auto_ai boolean NOT NULL DEFAULT false, instructions text NOT NULL DEFAULT '', categories text[] NOT NULL DEFAULT ARRAY['업무','프로그램 개발','AI·IT','생활','건강','여행·맛집','금융·경제','기타'], projects text[] NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS moa_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,memo_id uuid NOT NULL,revision integer NOT NULL,status text NOT NULL DEFAULT 'pending',attempts integer NOT NULL DEFAULT 0,next_run timestamptz NOT NULL DEFAULT now(),lease_until timestamptz, lease_token uuid,error text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(memo_id,revision), FOREIGN KEY(memo_id,user_id) REFERENCES memos(id,user_id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS moa_telegram(user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, telegram_id text UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS moa_link_tokens(token_hash text PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS moa_telegram_events(update_id text PRIMARY KEY,created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS moa_usage(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,model text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS moa_service(id boolean PRIMARY KEY DEFAULT true CHECK(id), signup_mode text NOT NULL DEFAULT 'private' CHECK(signup_mode IN ('private','invite','public')));
INSERT INTO moa_service(id) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS moa_invites(token_hash text PRIMARY KEY,expires_at timestamptz NOT NULL,created_by uuid REFERENCES users(id) ON DELETE SET NULL);
CREATE INDEX IF NOT EXISTS moa_memos_list ON memos(user_id,deleted_at,created_at DESC);
CREATE INDEX IF NOT EXISTS moa_jobs_due ON moa_jobs(status,next_run);
CREATE INDEX IF NOT EXISTS moa_usage_user ON moa_usage(user_id,created_at);
