import { useEffect, useMemo, useRef, useState } from 'react';
import { ListTree, Minus, MoreHorizontal, Paperclip, Pin, Plus, Settings, Trash2, X } from 'lucide-react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import {
  isImageMime,
  MemoAutosaver,
  type EditorHostAdapter,
  type MemoDTO,
  type MemoTagRef,
  type SaveRequest,
  type SaveStatus,
} from '@nuni-moa/core';
import { MemoEditor, mutateInlineHashtag, type MemoEditorHandle } from '@nuni-moa/editor';
import { backend, COLOR_NAMES, errorMessage, NOTE_COLORS, type NoteInit, type NoteView } from '../backend';
import { describeStatus, isCleared, looseAttachments, toNoteState, toPayload, type NoteState } from './state';

const PLACEHOLDER = '메모를 입력하세요';

export function NoteWindow({ memoId }: { memoId: string }) {
  const [init, setInit] = useState<NoteInit | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    backend.noteInit(memoId).then(setInit, (err) => setError(errorMessage(err)));
  }, [memoId]);
  if (error) {
    return (
      <div className="note note-yellow note-failed" role="alert">
        <p>메모를 열지 못했습니다.<br />{error}</p>
        <button type="button" onClick={() => void backend.closeNote(memoId)}>닫기</button>
      </div>
    );
  }
  return init && <Note memoId={memoId} init={init} />;
}

function Note({ memoId, init }: { memoId: string; init: NoteInit }) {
  const editorRef = useRef<MemoEditorHandle | null>(null);
  // 편집기는 처음 한 번만 채운다. 저장 응답이 입력 중인 글을 바꾸면 안 된다.
  const [seed] = useState(() => {
    const state = toNoteState(init.memo);
    return init.draft
      ? { ...state, ...init.draft.payload, attachments: state.attachments, inlineIds: state.inlineIds }
      : state;
  });
  const [state, setState] = useState<NoteState>(seed);
  const [tags, setTags] = useState<MemoTagRef[]>(init.memo?.tags ?? []);
  const [view, setView] = useState<NoteView>(init.view);
  const [status, setStatus] = useState<SaveStatus>({ kind: 'saved' });
  const [exists, setExists] = useState(init.memo !== null);
  const [notice, setNotice] = useState('');
  const [closeFailed, setCloseFailed] = useState(false);
  const [showMenu, setShowMenu] = useState(false);

  // 타이머와 창 이벤트에서도 항상 최신 내용을 읽는다.
  const latest = useRef(state);
  const uploads = useRef(new Set<Promise<unknown>>());
  const hasDraft = useRef(init.draft !== null);

  const change = (patch: Partial<NoteState>) => {
    latest.current = { ...latest.current, ...patch };
    setState(latest.current);
    saver.current.change(toPayload(latest.current));
  };

  const setHtml = (html: string) => change({ contentHtml: editorRef.current?.setHtml(html) ?? html });

  /** 저장소가 정리한 내용(태그 칩 등)을 편집기에 보여 준다. */
  const adopt = (memo: MemoDTO) => {
    const next = toNoteState(memo);
    if (memo.contentHtml !== latest.current.contentHtml) {
      next.contentHtml = editorRef.current?.setHtml(memo.contentHtml) ?? memo.contentHtml;
    }
    latest.current = next;
    setState(next);
    setTags(memo.tags);
    saver.current.rebase(toPayload(next), memo.revision);
  };

  const onSaved = (memo: MemoDTO, req: SaveRequest) => {
    setExists(true);
    setTags(memo.tags);
    if (saver.current.dirty) return; // 저장하는 동안 더 입력했다.
    if (!req.autosave) {
      adopt(memo);
    } else {
      const byId = new Map([...latest.current.attachments, ...memo.attachments].map((a) => [a.id, a]));
      const next = { ...latest.current, tagIds: memo.tags.map((t) => t.id), tagPaths: [], attachments: [...byId.values()] };
      latest.current = next;
      setState(next);
      saver.current.rebase(toPayload(next));
    }
    setCloseFailed(false);
    if (hasDraft.current) {
      hasDraft.current = false;
      void backend.deleteDraft(memoId).catch(() => {});
    }
  };

  /** DB에 넣지 못한 내용은 파일로 남겨, 앱이 꺼져도 다음에 열 때 되살린다. */
  const keepDraft = () => {
    hasDraft.current = true;
    void backend.saveDraft(memoId, toPayload(latest.current), saver.current.revision).catch(() => {});
  };

  const onStatus = (next: SaveStatus) => {
    setStatus(next);
    if (next.kind === 'offline' || next.kind === 'error' || next.kind === 'conflict') keepDraft();
  };

  const handlers = useRef({ onSaved, onStatus });
  handlers.current = { onSaved, onStatus };
  const saver = useRef<MemoAutosaver>(null as unknown as MemoAutosaver);
  saver.current ??= new MemoAutosaver({
    memo: init.memo && { id: init.memo.id, revision: init.memo.revision },
    payload: toPayload(toNoteState(init.memo)),
    auto: true,
    send: (req) => backend.saveMemo(memoId, req),
    onStatus: (next) => handlers.current.onStatus(next),
    onSaved: (memo, req) => handlers.current.onSaved(memo, req),
    debounceMs: 400,
    maxWaitMs: 2000,
    retryBaseMs: 1000,
    retryMaxMs: 15_000,
  });

  /** 올리는 중인 첨부까지 기다려 저장한다. 비운 메모는 마지막 내용을 남긴 채 휴지통으로 보낸다. */
  const settle = async (): Promise<boolean> => {
    await Promise.allSettled([...uploads.current]);
    // 올리기가 끝난 뒤 편집기가 본문에 그림을 넣을 시간을 준다.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const s = saver.current;
    const saved = await s.flush({ finalize: true });
    const kind = s.status.kind;
    if (kind === 'empty') {
      if (hasDraft.current) await backend.deleteDraft(memoId);
      if (isCleared(toPayload(latest.current), s.status, s.memoId !== null)) await backend.trashMemo(memoId);
      return true;
    }
    if (!saved) keepDraft();
    return saved;
  };

  const close = async () => {
    const ok = await settle().catch(() => false);
    if (ok) await backend.closeNote(memoId);
    else setCloseFailed(true);
  };

  const actions = useRef({ settle, close });
  actions.current = { settle, close };

  useEffect(() => {
    const s = saver.current;
    // 편집기가 같은 내용을 조금 다르게 적을 수 있다. 그것은 수정이 아니다.
    const html = editorRef.current?.getHtml() ?? latest.current.contentHtml;
    latest.current = { ...latest.current, contentHtml: html };
    setState(latest.current);
    if (init.draft) {
      s.keepVersionOnNextSave();
      s.change(toPayload(latest.current));
      setNotice('저장하지 못했던 내용을 되살렸습니다.');
    } else {
      s.rebase(toPayload(latest.current));
    }

    const self = getCurrentWebviewWindow();
    const listeners = [
      self.listen<number>('flush-request', async ({ payload: token }) => {
        const ok = await actions.current.settle().catch(() => false);
        await backend.flushDone(token, ok);
      }),
      self.listen('close-request', () => void actions.current.close()),
    ];
    const onBlur = () => void s.flush();
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('blur', onBlur);
      for (const l of listeners) void l.then((off) => off());
      s.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const host: EditorHostAdapter = useMemo(
    () => ({
      uploadFile: (file) => {
        const upload = backend.uploadAttachment(file).then(
          (dto) => {
            // 본문에 들어갈지는 편집기가 정하고 onFileUploaded로 알려 준다.
            latest.current = { ...latest.current, attachments: [...latest.current.attachments, dto] };
            return { ...dto, isImage: isImageMime(dto.mimeType) };
          },
          (err) => {
            throw new Error(errorMessage(err));
          },
        );
        uploads.current.add(upload);
        void upload.catch(() => {}).finally(() => uploads.current.delete(upload));
        return upload;
      },
      resolveAttachmentUrl: backend.attachmentUrl,
      searchTags: backend.searchTags,
    }),
    [],
  );

  const updateView = (patch: Partial<NoteView>) => {
    setView((v) => ({ ...v, ...patch }));
    backend.updateNoteView(memoId, patch).then(setView, (err) => setNotice(errorMessage(err)));
  };

  const saveNow = async () => {
    const s = saver.current;
    if (s.status.kind === 'conflict') return;
    const ok = await s.flush({ finalize: true, force: s.memoId !== null });
    const after = s.status as SaveStatus;
    if (!ok && after.kind === 'error') setNotice(after.message);
    if (!ok && after.kind === 'offline') setNotice('저장하지 못해 다시 시도하고 있습니다. 내용은 임시로 보관했습니다.');
  };

  const removeTag = (tag: MemoTagRef) => {
    setTags((prev) => prev.filter((t) => t.id !== tag.id));
    const html = editorRef.current?.getHtml() ?? latest.current.contentHtml;
    const next = mutateInlineHashtag(html, { tagId: tag.id, tagPath: tag.fullPath }, 'unwrap');
    change({ tagIds: latest.current.tagIds.filter((id) => id !== tag.id) });
    if (next !== null) setHtml(next);
  };

  const removeAttachment = (id: string) =>
    change({ attachments: latest.current.attachments.filter((a) => a.id !== id) });

  const run = (work: Promise<unknown>) => void work.catch((err) => setNotice(errorMessage(err)));

  const onBodyClick = (e: React.MouseEvent) => {
    const link = (e.target as Element).closest('a[href]');
    if (!link) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) run(backend.openLink(link.getAttribute('href')!));
  };

  const onBodyDoubleClick = (e: React.MouseEvent) => {
    const id = (e.target as Element).closest('img[data-attachment-id]')?.getAttribute('data-attachment-id');
    if (id) run(backend.openAttachment(id));
  };

  const conflict = status.kind === 'conflict' ? status.current : null;
  const files = looseAttachments(state);

  return (
    <div
      className={`note note-${view.color}`}
      style={{ '--note-opacity': view.opacity, '--note-font': `${view.fontSize}px` } as React.CSSProperties}
    >
      <header className="note-bar" data-tauri-drag-region>
        <button type="button" onClick={() => run(backend.newNote())} aria-label="새 메모" title="새 메모"><Plus size={16} /></button>
        <div className="note-drag" data-tauri-drag-region />
        <button
          type="button"
          className={view.pinned ? 'active' : ''}
          aria-pressed={view.pinned}
          onClick={() => updateView({ pinned: !view.pinned })}
          aria-label="항상 위에 표시"
          title="항상 위에 표시"
        >
          <Pin size={15} fill={view.pinned ? 'currentColor' : 'none'} />
        </button>
        <button type="button" aria-expanded={showMenu} onClick={() => setShowMenu((v) => !v)} aria-label="색상과 더보기" title="색상과 더보기"><MoreHorizontal size={16} /></button>
        <button type="button" onClick={() => run(backend.minimizeNote())} aria-label="최소화" title="최소화"><Minus size={16} /></button>
        <button type="button" onClick={() => void close()} aria-label="포스트잇 닫기" title="닫기 (메모는 남습니다)"><X size={16} /></button>
      </header>

      {showMenu && (
        <>
          <div className="note-menu-backdrop" onClick={() => setShowMenu(false)} />
          <div className="note-menu" role="dialog" aria-label="포스트잇 설정">
            <div className="note-colors" role="radiogroup" aria-label="색상">
              {NOTE_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={view.color === c}
                  aria-label={COLOR_NAMES[c]}
                  title={COLOR_NAMES[c]}
                  className={`note-swatch note-${c}`}
                  onClick={() => updateView({ color: c })}
                />
              ))}
            </div>
            <label className="note-range">
              글자
              <input type="range" min={11} max={28} step={1} value={view.fontSize} onChange={(e) => updateView({ fontSize: Number(e.target.value) })} />
              <output>{view.fontSize}</output>
            </label>
            <label className="note-range">
              투명도
              <input type="range" min={0} max={70} step={5} value={Math.round((1 - view.opacity) * 100)} onChange={(e) => updateView({ opacity: 1 - Number(e.target.value) / 100 })} />
              <output>{Math.round((1 - view.opacity) * 100)}%</output>
            </label>
            <button type="button" className="note-menu-item" onClick={() => { setShowMenu(false); run(backend.showList()); }}><ListTree size={15} /> 메모 목록</button>
            <button type="button" className="note-menu-item" onClick={() => { setShowMenu(false); run(backend.showSettings()); }}><Settings size={15} /> 설정</button>
            <button
              type="button"
              className="note-menu-item danger"
              disabled={!exists}
              onClick={() => {
                setShowMenu(false);
                run(saver.current.flush({ finalize: true }).then(() => backend.trashMemo(memoId)));
              }}
            >
              <Trash2 size={15} /> 휴지통으로 이동
            </button>
          </div>
        </>
      )}

      {conflict && (
        <div className="note-alert" role="alert">
          <span>다른 곳에서 먼저 수정했습니다.</span>
          <button type="button" onClick={() => void saver.current.overwrite(conflict)}>이 내용으로 저장</button>
          <button type="button" onClick={() => adopt(conflict)}>저장된 내용 보기</button>
        </div>
      )}
      {closeFailed && !conflict && (
        <div className="note-alert" role="alert">
          <span>저장하지 못했습니다. 내용은 임시로 보관했습니다.</span>
          <button type="button" onClick={() => void close()}>다시 시도</button>
          <button type="button" onClick={() => run(backend.closeNote(memoId))}>그래도 닫기</button>
        </div>
      )}
      {notice && <div className="note-notice" role="status">{notice}</div>}

      {tags.length > 0 && (
        <div className="note-tags" aria-label="폴더 태그">
          {tags.map((t) => (
            <span key={t.id} className="note-tag" title={t.fullPath}>
              #{t.fullPath}
              <button type="button" aria-label={`${t.fullPath} 태그 빼기`} onClick={() => removeTag(t)}><X size={11} /></button>
            </span>
          ))}
        </div>
      )}

      <div className="note-body" onClick={onBodyClick} onDoubleClick={onBodyDoubleClick}>
        <MemoEditor
          ref={editorRef}
          host={host}
          initialHtml={seed.contentHtml}
          autoFocus
          placeholder={PLACEHOLDER}
          saveStatus={describeStatus(status, exists)}
          onChange={(html) => change({ contentHtml: html })}
          onSave={() => void saveNow()}
          onSaveAndClose={() => void close()}
          onFileUploaded={(file, inline) => {
            if (inline) change({ inlineIds: [...latest.current.inlineIds, file.id] });
            else change({});
          }}
          onError={setNotice}
        />
      </div>

      {files.length > 0 && (
        <div className="note-files" aria-label="첨부파일">
          {files.map((a) => (
            <span key={a.id} className="note-file">
              <button type="button" className="note-file-open" title={a.originalFilename} onClick={() => run(backend.openAttachment(a.id))}>
                <Paperclip size={12} /> {a.originalFilename}
              </button>
              <button type="button" aria-label={`${a.originalFilename} 빼기`} onClick={() => removeAttachment(a.id)}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
