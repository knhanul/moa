-- 누니 모아 Desktop 로컬 DB. 서버의 PostgreSQL 마이그레이션과는 별개다.
-- 식별자는 UUID 문자열, 시각은 UTC ISO 8601 문자열이다.

CREATE TABLE app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE memos (
  id TEXT PRIMARY KEY,
  custom_title TEXT,
  auto_title TEXT NOT NULL DEFAULT '',
  content_html TEXT NOT NULL DEFAULT '',
  content_text TEXT NOT NULL DEFAULT '',
  schema_version INTEGER NOT NULL DEFAULT 1,
  -- 이 PC 안에서만 쓰는 번호다. 서버 revision은 전송 단계에서 매핑 표에 따로 둔다.
  local_revision INTEGER NOT NULL DEFAULT 1,
  content_hash TEXT NOT NULL DEFAULT '',
  last_save_id TEXT,
  source TEXT NOT NULL DEFAULT 'windows',
  is_favorite INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  trashed_at TEXT
);
CREATE INDEX idx_memos_updated ON memos (trashed_at, updated_at DESC);

CREATE TABLE tags (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES tags(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  is_manual INTEGER NOT NULL DEFAULT 0,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_tags_parent_name ON tags (COALESCE(parent_id, ''), normalized_name);
CREATE INDEX idx_tags_parent ON tags (parent_id);

CREATE TABLE memo_tags (
  memo_id TEXT NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('body', 'manual', 'folder', 'import', 'ingest')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (memo_id, tag_id)
) WITHOUT ROWID;
CREATE INDEX idx_memo_tags_tag ON memo_tags (tag_id);

CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  storage_key TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  sha256 TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE memo_attachments (
  memo_id TEXT NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
  attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_inline INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (memo_id, attachment_id)
) WITHOUT ROWID;
CREATE INDEX idx_memo_attachments_attachment ON memo_attachments (attachment_id);

-- 덮어쓰기 전 내용. 서버의 memo_versions와 같은 규칙으로 남긴다.
CREATE TABLE memo_versions (
  id TEXT PRIMARY KEY,
  memo_id TEXT NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  custom_title TEXT,
  content_html TEXT NOT NULL,
  content_text TEXT NOT NULL DEFAULT '',
  attachment_ids TEXT NOT NULL DEFAULT '[]',
  saved_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_memo_versions_memo ON memo_versions (memo_id, created_at DESC);

-- 이 PC의 화면 배치. 본문과 분리하며 어디로도 보내지 않는다.
CREATE TABLE note_windows (
  memo_id TEXT PRIMARY KEY REFERENCES memos(id) ON DELETE CASCADE,
  x INTEGER,
  y INTEGER,
  width REAL NOT NULL,
  height REAL NOT NULL,
  monitor TEXT,
  scale REAL NOT NULL DEFAULT 1,
  color TEXT NOT NULL DEFAULT 'yellow',
  opacity REAL NOT NULL DEFAULT 1,
  font_size INTEGER NOT NULL DEFAULT 15,
  pinned INTEGER NOT NULL DEFAULT 0,
  is_open INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
) WITHOUT ROWID;
