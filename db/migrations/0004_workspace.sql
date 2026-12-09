-- Additive schema only. No cross-server data import.
ALTER TABLE memos ADD COLUMN IF NOT EXISTS content_format text NOT NULL DEFAULT 'plain' CHECK(content_format IN ('plain','markdown'));
ALTER TABLE memos ADD COLUMN IF NOT EXISTS captured_text text;
ALTER TABLE moa_tag_paths ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS moa_tag_paths_id ON moa_tag_paths(id);
CREATE TABLE IF NOT EXISTS moa_tag_history(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,operations jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS moa_memo_links(user_id uuid NOT NULL,source_id uuid NOT NULL,target_id uuid NOT NULL,kind text NOT NULL DEFAULT 'manual' CHECK(kind IN ('manual','wiki','ai')),reason text NOT NULL DEFAULT '',status text NOT NULL DEFAULT 'accepted' CHECK(status IN ('accepted','proposed','rejected')),created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,source_id,target_id,kind),FOREIGN KEY(source_id,user_id) REFERENCES memos(id,user_id) ON DELETE CASCADE,FOREIGN KEY(target_id,user_id) REFERENCES memos(id,user_id) ON DELETE CASCADE,CHECK(source_id<>target_id));
CREATE INDEX IF NOT EXISTS moa_links_target ON moa_memo_links(user_id,target_id,status);
CREATE TABLE IF NOT EXISTS moa_file_cleanup(user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,storage_key text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,storage_key));

INSERT INTO moa_tag_paths(user_id,path) SELECT user_id,unnest(tags) FROM memos ON CONFLICT DO NOTHING;
INSERT INTO moa_tag_paths(user_id,path) SELECT user_id,unnest(suggested_tags) FROM ai_analysis ON CONFLICT DO NOTHING;
INSERT INTO moa_tag_paths(user_id,path)
SELECT DISTINCT t.user_id,array_to_string((string_to_array(t.path,'/'))[1:n],'/')
FROM moa_tag_paths t CROSS JOIN LATERAL generate_series(1,cardinality(string_to_array(t.path,'/'))) AS g(n)
ON CONFLICT DO NOTHING;
