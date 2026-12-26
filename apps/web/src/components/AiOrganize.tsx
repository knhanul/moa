import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import type { AiOrganizeSuggestionDTO, AiSkippedMemoDTO, TagRecord } from '@nuni-moa/core';
import { api, isConflictError } from '../lib/api';
import { flushSaves } from '../lib/autosave';
import { buildFolderTagIds } from '../lib/tags';
import { AiConsent } from './AiConsent';

const BATCH = 5;
const PER_RUN = 20;

interface Draft extends AiOrganizeSuggestionDTO {
  selected: boolean;
  editedTitle: string;
  editedFolder: string;
  keptTags: string[];
  error: string | null;
}

interface AiOrganizeProps {
  consented: boolean;
  flatTags: TagRecord[];
  onConsented: () => Promise<void>;
  onChanged: () => void;
  onClose: () => void;
}

const message = (err: unknown) => (err instanceof Error ? err.message : '요청에 실패했습니다.');
const cleanPath = (v: string) => v.trim().replace(/^#+/, '');

export function AiOrganize({ consented, flatTags, onConsented, onChanged, onClose }: AiOrganizeProps) {
  const [remaining, setRemaining] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [skipped, setSkipped] = useState<AiSkippedMemoDTO[]>([]);
  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  // 제안을 받았지만 적용하지 않은 메모를 같은 창에서 또 묻지 않는다
  const seenRef = useRef(new Set<string>());
  const closedRef = useRef(false);

  const folders = useMemo(() => {
    const ids = buildFolderTagIds(flatTags);
    return flatTags.filter((t) => ids.has(t.id)).sort((a, b) => a.fullPath.localeCompare(b.fullPath, 'ko'));
  }, [flatTags]);
  const findFolder = (path: string) => folders.find((t) => t.fullPath.toLowerCase() === cleanPath(path).toLowerCase());

  useEffect(() => {
    closedRef.current = false;
    api.counts().then((c) => setRemaining(c.uncategorized)).catch((err) => setError(message(err)));
    return () => {
      closedRef.current = true;
    };
  }, []);

  const suggest = async (ids: string[]) => {
    setProgress({ label: '제안을 만드는 중', done: 0, total: ids.length });
    for (let i = 0; i < ids.length; i += BATCH) {
      const batch = ids.slice(i, i + BATCH);
      const res = await api.aiOrganize(batch);
      if (closedRef.current) return;
      batch.forEach((id) => seenRef.current.add(id));
      setDrafts((prev) => [
        ...prev,
        ...res.items.map((s) => ({
          ...s,
          // 폴더를 찾지 못한 메모는 사용자가 고를 때까지 적용 대상에서 뺀다
          selected: Boolean(s.folder),
          editedTitle: s.title ?? '',
          editedFolder: s.folder ?? '',
          keptTags: s.tags,
          error: null,
        })),
      ]);
      setSkipped((prev) => [...prev, ...res.skipped]);
      setProgress({ label: '제안을 만드는 중', done: Math.min(i + BATCH, ids.length), total: ids.length });
    }
  };

  const run = async (action: () => Promise<void>) => {
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      if (!closedRef.current) setError(message(err));
    } finally {
      if (!closedRef.current) setProgress(null);
    }
  };

  const start = () =>
    run(async () => {
      setStarted(true);
      setProgress({ label: '미분류 메모를 찾는 중', done: 0, total: 0 });
      await flushSaves();
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await api.listMemos({ scope: 'uncategorized', sort: 'updated_desc', limit: 100, cursor });
        ids.push(...page.items.map((m) => m.id).filter((id) => !seenRef.current.has(id)));
        cursor = page.nextCursor ?? undefined;
      } while (cursor && ids.length < PER_RUN);
      if (ids.length === 0) {
        setNotice('더 정리할 미분류 메모가 없습니다.');
        return;
      }
      await suggest(ids.slice(0, PER_RUN));
    });

  const allowSkipped = () =>
    run(async () => {
      const ids = skipped.filter((s) => s.reason === 'not_allowed').map((s) => s.memoId);
      setProgress({ label: '허용하는 중', done: 0, total: ids.length });
      for (const id of ids) await api.setAiAccess(id, true);
      setSkipped((prev) => prev.filter((s) => s.reason !== 'not_allowed'));
      await suggest(ids);
    });

  const patch = (id: string, next: Partial<Draft>) =>
    setDrafts((prev) => prev.map((d) => (d.memoId === id ? { ...d, ...next } : d)));

  const applyOne = async (d: Draft) => {
    const memo = await api.getMemo(d.memoId, { touch: false });
    if (memo.revision !== d.revision) throw new Error('제안을 받은 뒤 메모가 바뀌어 적용하지 않았습니다.');
    const path = cleanPath(d.editedFolder);
    const folder = path ? (findFolder(path) ?? (await api.createTag({ path }))) : null;
    await api.updateMemo(d.memoId, {
      contentHtml: memo.contentHtml,
      customTitle: d.title !== null ? d.editedTitle.trim() || null : memo.customTitle,
      tagIds: [...memo.tags.map((t) => t.id), ...(folder ? [folder.id] : [])],
      tagPaths: d.keptTags,
      attachmentIds: memo.attachments.map((a) => a.id),
      revision: d.revision,
      // 본문에 글로 적힌 #태그는 건드리지 않는다
      autosave: true,
      keepVersion: true,
    });
  };

  const chosen = drafts.filter((d) => d.selected);
  const apply = () =>
    run(async () => {
      let done = 0;
      let failed = 0;
      for (const d of chosen) {
        setProgress({ label: '적용하는 중', done, total: chosen.length });
        try {
          await applyOne(d);
          done += 1;
          setDrafts((prev) => prev.filter((x) => x.memoId !== d.memoId));
        } catch (err) {
          failed += 1;
          patch(d.memoId, {
            selected: false,
            error: isConflictError(err) ? '제안을 받은 뒤 메모가 바뀌어 적용하지 않았습니다.' : message(err),
          });
        }
      }
      onChanged();
      if (closedRef.current) return;
      setNotice(`${done}개를 정리했습니다.${failed ? ` ${failed}개는 적용하지 못했습니다.` : ''}`);
      setRemaining((await api.counts()).uncategorized);
    });

  const busy = progress !== null;
  const blocked = skipped.filter((s) => s.reason === 'not_allowed');
  const others = skipped.filter((s) => s.reason !== 'not_allowed');

  return (
    <div className="moa-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div
        className="moa-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="미분류 정리"
        onKeyDown={(e) => e.key === 'Escape' && !busy && onClose()}
      >
        <div className="moa-modal-head">
          <h2>미분류 정리</h2>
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
              {!started && (
                <p>
                  {remaining === null ? '불러오는 중…' : `미분류 메모가 ${remaining}개 있습니다. 최근에 고친 것부터 ${PER_RUN}개씩 제목, 폴더, 태그를 제안합니다. 확인하고 고른 것만 바뀝니다.`}
                </p>
              )}
              {notice && <p role="status">{notice}</p>}

              {drafts.length > 0 && (
                <ul className="moa-ai-list">
                  {drafts.map((d) => {
                    const path = cleanPath(d.editedFolder);
                    return (
                      <li key={d.memoId} className="moa-ai-item">
                        <label className="moa-ai-item-head">
                          <input
                            type="checkbox"
                            checked={d.selected}
                            disabled={busy}
                            onChange={(e) => patch(d.memoId, { selected: e.target.checked })}
                            aria-label={`${d.currentTitle} 적용`}
                          />
                          <span>
                            <strong>{d.currentTitle}</strong>
                            {d.preview && d.preview !== d.currentTitle && <span className="moa-ai-preview">{d.preview}</span>}
                          </span>
                        </label>
                        {d.title !== null && (
                          <label className="moa-ai-field">
                            <span>제목</span>
                            <input type="text" maxLength={200} value={d.editedTitle} disabled={busy} onChange={(e) => patch(d.memoId, { editedTitle: e.target.value })} />
                          </label>
                        )}
                        <label className="moa-ai-field">
                          <span>폴더</span>
                          <input
                            type="text"
                            list="moa-ai-folders"
                            value={d.editedFolder}
                            disabled={busy}
                            placeholder="맞는 폴더를 찾지 못했습니다. 골라 주세요."
                            onChange={(e) => patch(d.memoId, { editedFolder: e.target.value, selected: d.selected || Boolean(cleanPath(e.target.value)) })}
                          />
                        </label>
                        {path && !findFolder(path) && <p className="moa-muted moa-ai-hint">"{path}" 폴더를 새로 만듭니다.</p>}
                        {d.tags.length > 0 && (
                          <div className="moa-ai-field">
                            <span>태그</span>
                            <div className="moa-row-gap">
                              {d.tags.map((t) => (
                                <label key={t} className="moa-inline-check">
                                  <input
                                    type="checkbox"
                                    checked={d.keptTags.includes(t)}
                                    disabled={busy}
                                    onChange={(e) =>
                                      patch(d.memoId, { keptTags: e.target.checked ? [...d.keptTags, t] : d.keptTags.filter((x) => x !== t) })
                                    }
                                  />
                                  <span>#{t}</span>
                                </label>
                              ))}
                            </div>
                          </div>
                        )}
                        {d.error && <p className="moa-version-error" role="alert">{d.error}</p>}
                      </li>
                    );
                  })}
                </ul>
              )}
              <datalist id="moa-ai-folders">
                {folders.map((t) => <option key={t.id} value={t.fullPath} />)}
              </datalist>

              {blocked.length > 0 && (
                <div className="moa-banner-info moa-ai-skipped">
                  <span>AI에 보내지 않도록 되어 있어 {blocked.length}개를 건너뛰었습니다: {blocked.map((s) => s.title).join(', ')}</span>
                  <div className="moa-banner-actions">
                    <button type="button" disabled={busy} onClick={() => void allowSkipped()}>이 메모들도 허용하고 제안받기</button>
                  </div>
                </div>
              )}
              {others.length > 0 && (
                <p className="moa-muted">내용이 없거나 답을 받지 못해 건너뜀: {others.map((s) => s.title).join(', ')}</p>
              )}
            </>
          )}
        </div>
        {consented && (
          <div className="moa-ai-foot">
            <span className="moa-muted" role="status">
              {progress && `${progress.label}…${progress.total ? ` ${progress.done}/${progress.total}` : ''}`}
            </span>
            <button type="button" className={drafts.length > 0 ? 'moa-btn-secondary' : 'moa-btn-primary'} disabled={busy || !remaining} onClick={() => void start()}>
              <Sparkles size={14} /> {started ? '더 제안받기' : '제안받기'}
            </button>
            {drafts.length > 0 && (
              <button type="button" className="moa-btn-primary" disabled={busy || chosen.length === 0} onClick={() => void apply()}>
                고른 {chosen.length}개 적용
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
