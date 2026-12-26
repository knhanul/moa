import React, { useState } from 'react';

export function AiConsent({ onAgree }: { onAgree: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="moa-ai-consent">
      <p>
        AI 기능을 쓰면 고른 메모의 제목과 글, 첨부파일 이름, 폴더와 태그 이름이 서버의 오픈클로를 거쳐 연결된 외부 AI로 전송됩니다.
        사진과 첨부파일의 내용은 보내지 않습니다.
      </p>
      <p className="moa-muted">동의는 설정에서 언제든 끌 수 있습니다.</p>
      {error && <p className="moa-version-error" role="alert">{error}</p>}
      <button
        type="button"
        className="moa-btn-primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await onAgree();
          } catch (err) {
            setError(err instanceof Error ? err.message : '동의를 저장하지 못했습니다.');
          } finally {
            setBusy(false);
          }
        }}
      >
        동의하고 사용
      </button>
    </div>
  );
}
