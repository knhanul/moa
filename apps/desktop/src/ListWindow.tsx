import { useCallback, useEffect, useRef, useState } from 'react';
import { Paperclip, Plus, RotateCcw, Search, Settings, StickyNote, Trash2 } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { backend, errorMessage, type MemoListEntry } from './backend';

function formatWhen(iso: string): string {
  const at = new Date(iso);
  const today = new Date().toDateString() === at.toDateString();
  return today
    ? at.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
    : at.toLocaleDateString('ko-KR');
}

export function ListWindow() {
  const [query, setQuery] = useState('');
  const [trashed, setTrashed] = useState(false);
  const [memos, setMemos] = useState<MemoListEntry[] | null>(null);
  const [error, setError] = useState('');
  const latest = useRef(0);

  const load = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const items = await backend.listMemos(query, trashed);
      if (turn === latest.current) setMemos(items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [query, trashed]);

  useEffect(() => {
    // 입력과 연속된 저장을 묶어 한 번만 다시 읽는다.
    let timer = setTimeout(() => void load(), 120);
    const changed = listen('memos-changed', () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 250);
    });
    return () => {
      clearTimeout(timer);
      void changed.then((off) => off());
    };
  }, [load]);

  const run = (work: Promise<unknown>) => {
    setError('');
    void work.then(load, (err) => setError(errorMessage(err)));
  };

  return (
    <main className="panel">
      <header className="panel-head">
        <h1>메모</h1>
        <button type="button" className="panel-primary" onClick={() => run(backend.newNote())}><Plus size={16} /> 새 메모</button>
        <button type="button" className="panel-icon" aria-label="설정" title="설정" onClick={() => run(backend.showSettings())}><Settings size={17} /></button>
      </header>
      <label className="panel-search">
        <Search size={16} aria-hidden="true" />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="제목, 내용, 태그, 파일명 검색" aria-label="메모 검색" autoFocus />
      </label>
      <div className="panel-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={!trashed} onClick={() => setTrashed(false)}>전체 메모</button>
        <button type="button" role="tab" aria-selected={trashed} onClick={() => setTrashed(true)}>휴지통</button>
      </div>
      {error && <p className="panel-error" role="alert">{error}</p>}
      {memos?.length === 0 && (
        <p className="panel-empty">{query ? '찾는 메모가 없습니다.' : trashed ? '휴지통이 비어 있습니다.' : '아직 메모가 없습니다.'}</p>
      )}
      <ul className="memo-list">
        {memos?.map((m) => (
          <li key={m.id} className="memo-row">
            <button type="button" className="memo-open" disabled={trashed} onClick={() => run(backend.openNote(m.id))}>
              <span className={`memo-dot note-${m.color ?? 'yellow'}`} aria-hidden="true" />
              <span className="memo-main">
                <span className="memo-title">{m.title}</span>
                {m.snippet && <span className="memo-snippet">{m.snippet}</span>}
                <span className="memo-meta">
                  {formatWhen(m.updatedAt)}
                  {m.isOpen && <span title="포스트잇이 열려 있습니다"><StickyNote size={12} /> 열림</span>}
                  {m.attachmentCount > 0 && <span><Paperclip size={12} /> {m.attachmentCount}</span>}
                  {m.tagPaths.map((t) => <span key={t} className="memo-tag">#{t}</span>)}
                </span>
              </span>
            </button>
            {trashed ? (
              <button type="button" className="panel-icon" aria-label={`${m.title} 복원`} title="복원" onClick={() => run(backend.restoreMemo(m.id))}><RotateCcw size={16} /></button>
            ) : (
              <button type="button" className="panel-icon" aria-label={`${m.title} 휴지통으로 이동`} title="휴지통으로 이동" onClick={() => run(backend.trashMemo(m.id))}><Trash2 size={16} /></button>
            )}
          </li>
        ))}
      </ul>
    </main>
  );
}
