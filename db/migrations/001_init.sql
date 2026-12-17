-- NUNI MOA 2.0 Initial Schema
-- Requires PostgreSQL 15+

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Migration tracking
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Instance-level metadata (e.g., store_id UUID for ZIP v2 exports)
CREATE TABLE IF NOT EXISTS instance_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Users (auth_provider/auth_subject prepare boundary for future NUNI ID)
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT NOT NULL UNIQUE,
  display_name TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  auth_provider TEXT NOT NULL DEFAULT 'local',
  auth_subject TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_auth_provider_subject
  ON users (auth_provider, auth_subject)
  WHERE auth_subject IS NOT NULL;

-- Server-side sessions (token stored as SHA-256 hash only)
CREATE TABLE IF NOT EXISTS sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  user_agent TEXT,
  ip_address TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);

-- Per-user settings
CREATE TABLE IF NOT EXISTS user_settings (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  share_mode TEXT NOT NULL DEFAULT 'instant' CHECK (share_mode IN ('instant', 'confirm')),
  default_sort TEXT NOT NULL DEFAULT 'updated_desc' CHECK (default_sort IN ('updated_desc', 'updated_asc', 'created_desc', 'created_asc', 'title_asc')),
  default_view TEXT NOT NULL DEFAULT 'list' CHECK (default_view IN ('list', 'card', 'gallery')),
  ai_enabled BOOLEAN NOT NULL DEFAULT false,
  ocr_enabled BOOLEAN NOT NULL DEFAULT false,
  external_ai_consent BOOLEAN NOT NULL DEFAULT false,
  max_upload_mb INTEGER NOT NULL DEFAULT 25 CHECK (max_upload_mb BETWEEN 1 AND 500),
  max_files_per_memo INTEGER NOT NULL DEFAULT 20 CHECK (max_files_per_memo BETWEEN 1 AND 100),
  expanded_tag_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  ui_prefs JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Scoped API tokens for external ingest (Telegram, OpenClaw, etc.)
CREATE TABLE IF NOT EXISTS api_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['ingest:write'],
  last_used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_user_id ON api_tokens (user_id);

-- Memos
CREATE TABLE IF NOT EXISTS memos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  custom_title TEXT,
  auto_title TEXT NOT NULL DEFAULT '',
  content_html TEXT NOT NULL DEFAULT '',
  content_text TEXT NOT NULL DEFAULT '',
  schema_version INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  content_hash TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'web',
  is_imported BOOLEAN NOT NULL DEFAULT false,
  external_ai_allowed BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  trashed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_memos_user_active_updated
  ON memos (user_id, updated_at DESC, id DESC)
  WHERE trashed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_memos_user_active_created
  ON memos (user_id, created_at DESC, id DESC)
  WHERE trashed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_memos_user_trashed
  ON memos (user_id, trashed_at DESC, id DESC)
  WHERE trashed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_memos_content_text_trgm
  ON memos USING gin (content_text gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_memos_auto_title_trgm
  ON memos USING gin (auto_title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_memos_custom_title_trgm
  ON memos USING gin (custom_title gin_trgm_ops)
  WHERE custom_title IS NOT NULL;

-- Per-user memo metadata kept separate from memo body
CREATE TABLE IF NOT EXISTS memo_user_meta (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  memo_id UUID NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
  is_favorite BOOLEAN NOT NULL DEFAULT false,
  last_viewed_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, memo_id)
);

CREATE INDEX IF NOT EXISTS idx_memo_user_meta_fav
  ON memo_user_meta (user_id, is_favorite)
  WHERE is_favorite = true;

CREATE INDEX IF NOT EXISTS idx_memo_user_meta_recent
  ON memo_user_meta (user_id, last_viewed_at DESC)
  WHERE last_viewed_at IS NOT NULL;

-- Hierarchical tags (tags ARE folders)
CREATE TABLE IF NOT EXISTS tags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES tags(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  is_manual BOOLEAN NOT NULL DEFAULT false,
  is_favorite BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_unique_user_parent_name
  ON tags (user_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), normalized_name);

CREATE INDEX IF NOT EXISTS idx_tags_user_parent ON tags (user_id, parent_id);
CREATE INDEX IF NOT EXISTS idx_tags_name_trgm ON tags USING gin (name gin_trgm_ops);

-- Many-to-many memo <-> tags
CREATE TABLE IF NOT EXISTS memo_tags (
  memo_id UUID NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
  tag_id UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('body', 'manual', 'folder', 'import', 'ingest')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (memo_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_memo_tags_tag_id ON memo_tags (tag_id);

-- Attachments (logical IDs; never expose storage_key or raw NAS paths in memo HTML)
CREATE TABLE IF NOT EXISTS attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_backend TEXT NOT NULL DEFAULT 'local' CHECK (storage_backend IN ('local', 'webdav')),
  storage_key TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('pending', 'ready', 'deleted')),
  width INTEGER,
  height INTEGER,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_attachments_user_id ON attachments (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_attachments_status_expires ON attachments (status, expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_attachments_filename_trgm ON attachments USING gin (original_filename gin_trgm_ops);

-- Memo <-> attachments with ordering and inline flag
CREATE TABLE IF NOT EXISTS memo_attachments (
  memo_id UUID NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
  attachment_id UUID NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_inline BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (memo_id, attachment_id)
);

CREATE INDEX IF NOT EXISTS idx_memo_attachments_attachment_id ON memo_attachments (attachment_id);

-- OCR results kept strictly separate from user memo body
CREATE TABLE IF NOT EXISTS memo_ocr_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  memo_id UUID NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
  attachment_id UUID REFERENCES attachments(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  extracted_text TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_memo_ocr_memo_id ON memo_ocr_results (memo_id);
CREATE INDEX IF NOT EXISTS idx_memo_ocr_text_trgm ON memo_ocr_results USING gin (extracted_text gin_trgm_ops);

-- Idempotency keys for safe retries / double-click save prevention
CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours'),
  PRIMARY KEY (user_id, key, method, path)
);

CREATE INDEX IF NOT EXISTS idx_idempotency_expires ON idempotency_keys (expires_at);

-- External ingest deduplication
CREATE TABLE IF NOT EXISTS external_ingest_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  memo_id UUID REFERENCES memos(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, source, external_event_id)
);

-- Sync / external source mappings for air-gapped ZIP v2 transfer
CREATE TABLE IF NOT EXISTS sync_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_store_id UUID NOT NULL,
  source_memo_id UUID NOT NULL,
  local_memo_id UUID NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
  last_external_hash TEXT,
  last_server_hash TEXT,
  last_package_id UUID,
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, source_store_id, source_memo_id)
);

CREATE INDEX IF NOT EXISTS idx_sync_mappings_local_memo ON sync_mappings (local_memo_id);

-- Export history (separate from remote import confirmation)
CREATE TABLE IF NOT EXISTS export_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  package_id UUID NOT NULL UNIQUE,
  format TEXT NOT NULL,
  scope_hash TEXT NOT NULL,
  scope_config JSONB NOT NULL,
  is_partial BOOLEAN NOT NULL DEFAULT false,
  memo_count INTEGER NOT NULL DEFAULT 0,
  attachment_count INTEGER NOT NULL DEFAULT 0,
  total_bytes BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'failed')),
  exported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_export_history_user_scope ON export_history (user_id, scope_hash, exported_at DESC);

-- Import jobs (preview -> confirm workflow)
CREATE TABLE IF NOT EXISTS import_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  package_id UUID,
  format TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  source_store_id UUID,
  status TEXT NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'confirmed', 'failed', 'expired', 'cancelled')),
  preview_data JSONB NOT NULL,
  decisions JSONB,
  temp_path TEXT,
  summary JSONB,
  error_message TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_import_jobs_user ON import_jobs (user_id, created_at DESC);

-- Conflict decision history (avoid repeatedly creating duplicate conflict copies)
CREATE TABLE IF NOT EXISTS import_conflict_decisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_store_id UUID NOT NULL,
  source_memo_id UUID NOT NULL,
  external_hash TEXT NOT NULL,
  server_hash TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('keep_server', 'replace', 'keep_both', 'skip')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, source_store_id, source_memo_id, external_hash, server_hash)
);

-- Pending PWA share-target payloads when session expired
CREATE TABLE IF NOT EXISTS pending_shares (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  share_token_hash TEXT NOT NULL UNIQUE,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Per-device UI preferences placeholder (e.g., future post-it note position/size/color)
CREATE TABLE IF NOT EXISTS device_memo_prefs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id UUID NOT NULL,
  memo_id UUID NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
  prefs JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, device_id, memo_id)
);

-- Ensure instance store_id exists (random UUID, never PC name/employee ID)
INSERT INTO instance_meta (key, value)
VALUES ('store_id', gen_random_uuid()::text)
ON CONFLICT (key) DO NOTHING;
