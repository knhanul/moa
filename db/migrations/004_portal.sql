-- 누니 포탈에 게시: 사용자별 연결과 보낸 기록

-- 연결 키는 PORTAL_KEY_SECRET 으로 암호화한 값만 저장한다.
CREATE TABLE IF NOT EXISTS portal_connections (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  key_enc TEXT NOT NULL,
  nickname TEXT,
  connected_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- id 는 포탈에 보내는 전송 키다. 끊기면 같은 id 와 payload 로 이어 보낸다.
-- payload 에는 보낼 메모의 복사본이 있으므로 다 보내면 비우고, 메모를 지우면 기록도 함께 지운다.
CREATE TABLE IF NOT EXISTS portal_transfers (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  memo_id UUID NOT NULL REFERENCES memos(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'ready', 'incomplete', 'failed', 'closed')),
  payload JSONB,
  remote_id TEXT,
  edit_url TEXT,
  notes JSONB NOT NULL DEFAULT '[]',
  files JSONB NOT NULL DEFAULT '[]',
  message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_portal_transfers_memo ON portal_transfers (memo_id, created_at DESC);
