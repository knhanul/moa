import React, { useEffect, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import type { MemoVersionDetailDTO, MemoVersionDTO } from '@nuni-moa/core';
import { api } from '../lib/api';

interface VersionHistoryProps {
  memoId: string;
  onRestore: (versionId: string) => Promise<void>;
  onClose: () => void;
}

export function VersionHistory({ memoId, onRestore, onClose }: VersionHistoryProps) {
  const [items, setItems] = useState<MemoVersionDTO[] | null>(null);
  const [selected, setSelected] = useState<MemoVersionDetailDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .listMemoVersions(memoId)
      .then((res) => active && setItems(res.items))
      .catch((err) => active && setError(err instanceof Error ? err.message : '수정 기록을 불러오지 못했습니다.'));
    return () => {
      active = false;
    };
  }, [memoId]);

  const open = async (id: string) => {
    setError(null);
    try {
      setSelected(await api.getMemoVersion(memoId, id));
    } catch (err) {
      setError(err instanceof Error ? err.message : '내용을 불러오지 못했습니다.');
    }
  };

  return (
    <div className="moa-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="moa-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="수정 기록"
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="moa-modal-head">
          <h2>수정 기록</h2>
          <button type="button" className="moa-icon-btn" autoFocus onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>
        <div className="moa-modal-body moa-version-body">
          {error && <p className="moa-version-error" role="alert">{error}</p>}
          {!items && !error && <p>불러오는 중…</p>}
          {items?.length === 0 && <p>아직 수정 기록이 없습니다. 메모를 고치면 이전 내용이 여기에 남습니다.</p>}
          {items && items.length > 0 && (
            <>
              <ul className="moa-version-list">
                {items.map((v) => (
                  <li key={v.id}>
                    <button type="button" className={selected?.id === v.id ? 'active' : ''} onClick={() => void open(v.id)}>
                      <strong>{new Date(v.savedAt).toLocaleString('ko-KR')}</strong>
                      <span>{v.preview || v.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {selected && (
                <div className="moa-version-preview">
                  <pre>{[selected.customTitle, selected.contentText].filter(Boolean).join('\n\n')}</pre>
                  <button
                    type="button"
                    className="moa-btn-primary"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError(null);
                      try {
                        await onRestore(selected.id);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : '되돌리지 못했습니다.');
                        setBusy(false);
                      }
                    }}
                  >
                    <RotateCcw size={14} /> 이 내용으로 되돌리기
                  </button>
                  <p className="moa-version-note">지금 내용도 수정 기록에 남고, 폴더와 태그는 그대로 유지됩니다.</p>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
