import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, RotateCcw, X } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { AiConsent } from './AiConsent';

interface AiSummaryProps {
  memoId: string;
  consented: boolean;
  onConsented: () => Promise<void>;
  onInsert: (summary: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
  onClose: () => void;
}

export function AiSummary({ memoId, consented, onConsented, onInsert, onNotify, onClose }: AiSummaryProps) {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const summarize = useCallback(async () => {
    const seq = ++seqRef.current;
    setBusy(true);
    setError(null);
    try {
      const res = await api.aiSummary(memoId);
      if (seq !== seqRef.current) return;
      setSummary(res.summary);
      setTruncated(res.truncated);
    } catch (err) {
      if (seq !== seqRef.current) return;
      if (err instanceof ApiError && err.code === 'AI_MEMO_NOT_ALLOWED') setAllowed(false);
      else setError(err instanceof Error ? err.message : '요약하지 못했습니다.');
    } finally {
      if (seq === seqRef.current) setBusy(false);
    }
  }, [memoId]);

  // 열면 바로 요약한다. 동의나 허용이 없으면 먼저 묻는다.
  useEffect(() => {
    if (!consented) return;
    let active = true;
    api
      .getMemo(memoId, { touch: false })
      .then((m) => {
        if (!active) return;
        setAllowed(m.externalAiAllowed);
        if (m.externalAiAllowed) void summarize();
      })
      .catch((err) => active && setError(err instanceof Error ? err.message : '메모를 불러오지 못했습니다.'));
    return () => {
      active = false;
      seqRef.current += 1;
    };
  }, [consented, memoId, summarize]);

  const changeAccess = async (next: boolean) => {
    setError(null);
    try {
      await api.setAiAccess(memoId, next);
      setAllowed(next);
      if (next && summary === null) void summarize();
    } catch (err) {
      setError(err instanceof Error ? err.message : '설정을 바꾸지 못했습니다.');
    }
  };

  return (
    <div className="moa-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="moa-modal-card" role="dialog" aria-modal="true" aria-label="AI 요약" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <div className="moa-modal-head">
          <h2>AI 요약</h2>
          <button type="button" className="moa-icon-btn" autoFocus onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>
        <div className="moa-modal-body moa-ai-body">
          {error && <p className="moa-version-error" role="alert">{error}</p>}
          {!consented ? (
            <AiConsent onAgree={onConsented} />
          ) : (
            <>
              {allowed === false && summary === null && <p>AI에 보내지 않도록 되어 있는 메모입니다. 아래에서 허용하면 요약합니다.</p>}
              {busy && <p role="status">요약하는 중…</p>}
              {summary !== null && !busy && (
                <>
                  <textarea
                    className="moa-ai-summary"
                    aria-label="요약 내용"
                    rows={Math.min(12, Math.max(5, summary.split('\n').length + 1))}
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                  />
                  {truncated && <p className="moa-muted">글이 길어 앞부분만 요약했습니다.</p>}
                </>
              )}
              {allowed !== null && (
                <label className="moa-inline-check">
                  <input type="checkbox" checked={allowed} disabled={busy} onChange={(e) => void changeAccess(e.target.checked)} />
                  <span>이 메모를 AI에 보낼 수 있음</span>
                </label>
              )}
            </>
          )}
        </div>
        {consented && allowed && (
          <div className="moa-ai-foot">
            <span />
            <button type="button" className="moa-btn-secondary" disabled={busy} onClick={() => void summarize()}>
              <RotateCcw size={14} /> 다시 요약
            </button>
            <button
              type="button"
              className="moa-btn-secondary"
              disabled={busy || !summary?.trim()}
              onClick={() => {
                navigator.clipboard
                  .writeText(summary!)
                  .then(() => onNotify('요약을 복사했습니다.'))
                  .catch(() => onNotify('복사하지 못했습니다.', true));
              }}
            >
              <Copy size={14} /> 복사
            </button>
            <button type="button" className="moa-btn-primary" disabled={busy || !summary?.trim()} onClick={() => onInsert(summary!)}>
              메모 끝에 넣기
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
