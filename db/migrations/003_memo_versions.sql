-- 자동 저장 지원: 응답을 받지 못한 저장 요청의 안전한 재전송 + 메모 수정 기록

-- 마지막으로 반영된 저장 요청 ID. 같은 요청이 다시 오면 충돌이 아니라 이미 저장된 것으로 처리한다.
ALTER TABLE memos ADD COLUMN IF NOT EXISTS last_save_id UUID;

CREATE TABLE IF NOT EXISTS memo_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  memo_id UUID NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  custom_title TEXT,
  content_html TEXT NOT NULL,
  content_text TEXT NOT NULL DEFAULT '',
  attachment_ids UUID[] NOT NULL DEFAULT '{}',
  saved_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_memo_versions_memo ON memo_versions (memo_id, created_at DESC);
