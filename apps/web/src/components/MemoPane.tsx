import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Download,
  Folder,
  History,
  Maximize2,
  Minimize2,
  MoreVertical,
  Paperclip,
  Plus,
  Printer,
  RotateCcw,
  Send,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  isImageMime,
  type AttachmentDTO,
  type EditorHostAdapter,
  type EditorUploadedFile,
  type MemoDTO,
  type TagRecord,
} from '@nuni-moa/core';
import { MemoEditor, type MemoEditorHandle } from '@nuni-moa/editor';
import { api } from '../lib/api';
import {
  draftKeysInUse,
  MemoAutosaver,
  payloadKey,
  isEmptyPayload,
  registerSaver,
  releaseDetachedSavers,
  unregisterSaver,
  type MemoSavePayload,
  type SaveRequest,
  type SaveStatus,
} from '../lib/autosave';
import { deleteDraft, getDraft, getLatestNewDraft, makeDraftKey, saveDraft, type MemoDraft } from '../lib/drafts';
import { formatBytes } from '../lib/highlight';
import { buildFolderTagIds, splitTagPath, TAG_DRAG_TYPE } from '../lib/tags';
import type { LightboxItem } from './Lightbox';
import { AiSummary } from './AiSummary';
import { PortalPublish } from './PortalPublish';
import { VersionHistory } from './VersionHistory';

/** Browsers refuse larger bodies on requests that outlive the page. */
const KEEPALIVE_MAX_BYTES = 60_000;
const SAVE_TIMEOUT_MS = 30_000;

export interface MemoSavedInfo {
  created: boolean;
  /** False when the person has already moved on to another memo. */
  attached: boolean;
}

interface EditState {
  contentHtml: string;
  customTitle: string;
  tagIds: string[];
  tagPaths: string[];
  attachments: AttachmentDTO[];
}

function toPayload(s: EditState): MemoSavePayload {
  return {
    contentHtml: s.contentHtml,
    customTitle: s.customTitle.trim() || null,
    tagIds: s.tagIds,
    tagPaths: s.tagPaths,
    attachmentIds: s.attachments.map((a) => a.id),
  };
}

function toEditState(memo: MemoDTO | null, defaultTagIds: string[]): EditState {
  return {
    contentHtml: memo?.contentHtml ?? '',
    customTitle: memo?.customTitle ?? '',
    tagIds: memo ? memo.tags.map((t) => t.id) : defaultTagIds,
    tagPaths: [],
    attachments: memo?.attachments ?? [],
  };
}

function memoSignature(memo: MemoDTO): string {
  return JSON.stringify([
    memo.contentHtml,
    memo.customTitle,
    memo.tags.map((t) => t.id),
    memo.attachments.map((a) => a.id),
  ]);
}

async function sendMemo(req: SaveRequest): Promise<MemoDTO> {
  const body = { ...req.payload, autosave: req.autosave };
  const size = new TextEncoder().encode(JSON.stringify(body)).length;
  const init: RequestInit = {
    keepalive: req.keepalive && size < KEEPALIVE_MAX_BYTES,
    signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
  };
  if (!req.memoId) return api.createMemo(body, req.saveId, init);
  return api.updateMemo(
    req.memoId,
    { ...body, revision: req.revision ?? undefined, saveId: req.saveId, keepVersion: req.keepVersion },
    init,
  );
}

function describeStatus(
  status: SaveStatus,
  exists: boolean,
  hasTags: boolean,
): { label: string; tone: 'saved' | 'busy' | 'idle' | 'error' } {
  switch (status.kind) {
    case 'saved':
      if (!exists) return { label: '자동 저장', tone: 'idle' };
      return { label: hasTags ? '저장됨' : '미분류에 저장됨', tone: 'saved' };
    case 'empty': return { label: exists ? '내용 없음' : '자동 저장', tone: 'idle' };
    case 'pending': return { label: '입력 중…', tone: 'idle' };
    case 'saving': return { label: '저장 중…', tone: 'busy' };
    case 'offline': return { label: '연결 끊김', tone: 'error' };
    case 'error': return { label: '저장 실패', tone: 'error' };
    case 'conflict': return { label: '저장 멈춤', tone: 'error' };
  }
}

interface MemoPaneProps {
  userId: string;
  memo: MemoDTO | null; // null when creating a brand new memo
  isNew: boolean;
  defaultTagIds: string[];
  flatTags: TagRecord[];
  portalAvailable: boolean;
  onOpenPortalSettings: () => void;
  aiAvailable: boolean;
  aiConsented: boolean;
  onAiConsented: () => Promise<void>;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onBackMobile: () => void;
  onSaved: (memo: MemoDTO, info: MemoSavedInfo) => void;
  onTrashed: (memoId: string) => void;
  onRestored: (memoId: string) => void;
  onDeletedPermanently: (memoId: string) => void;
  onToggleFavorite: (memoId: string, next: boolean) => void;
  onOpenLightbox: (items: LightboxItem[], index: number) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

function draftToState(draft: MemoDraft, known: AttachmentDTO[]): EditState {
  const byId = new Map([...known, ...(draft.attachments ?? [])].map((a) => [a.id, a]));
  return {
    contentHtml: draft.contentHtml,
    customTitle: draft.customTitle,
    tagIds: draft.tagIds,
    tagPaths: draft.tagPaths ?? [],
    attachments: draft.attachmentIds.flatMap((id) => byId.get(id) ?? []),
  };
}

export function MemoPane({
  userId,
  memo,
  isNew,
  defaultTagIds,
  flatTags,
  portalAvailable,
  onOpenPortalSettings,
  aiAvailable,
  aiConsented,
  onAiConsented,
  isFullscreen,
  onToggleFullscreen,
  onBackMobile,
  onSaved,
  onTrashed,
  onRestored,
  onDeletedPermanently,
  onToggleFavorite,
  onOpenLightbox,
  onNotify,
}: MemoPaneProps) {
  const editorRef = useRef<MemoEditorHandle | null>(null);
  // The editor is only seeded once. Later server responses must not replace what is being typed.
  const [seed] = useState(() => ({ html: memo?.contentHtml ?? '', autoFocus: isNew, sessionId: crypto.randomUUID() }));
  const [contentHtml, setContentHtml] = useState(seed.html);
  const [customTitle, setCustomTitle] = useState(memo?.customTitle ?? '');
  const [activeInlineTag, setActiveInlineTag] = useState<{ tagId: string | null; tagPath: string } | null>(null);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(
    memo ? memo.tags.map((t) => t.id) : defaultTagIds,
  );
  const [pendingTagPaths, setPendingTagPaths] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<AttachmentDTO[]>(memo?.attachments ?? []);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showTagAdd, setShowTagAdd] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showPortal, setShowPortal] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [folderOver, setFolderOver] = useState(false);
  const [status, setStatus] = useState<SaveStatus>({ kind: 'saved' });
  const [pendingDraft, setPendingDraft] = useState<MemoDraft | null>(null);
  const isTrashed = Boolean(memo?.trashedAt);
  const conflictMemo = status.kind === 'conflict' ? status.current : null;

  // Tags made by a save are known from the memo before the folder tree is refreshed.
  const tagsById = useMemo(
    () => new Map<string, { fullPath: string }>([...(memo?.tags ?? []), ...flatTags].map((t) => [t.id, t])),
    [flatTags, memo?.tags],
  );
  const folderTagIds = useMemo(() => {
    const ids = buildFolderTagIds(flatTags);
    for (const t of memo?.tags ?? []) if (t.fullPath.includes('/')) ids.add(t.id);
    return ids;
  }, [flatTags, memo?.tags]);

  // Latest content and callbacks, readable from timers and after the pane has closed
  const latestRef = useRef<EditState>(toEditState(memo, defaultTagIds));
  latestRef.current = { contentHtml, customTitle, tagIds: selectedTagIds, tagPaths: pendingTagPaths, attachments };
  const callbacksRef = useRef({ onSaved, onNotify });
  callbacksRef.current = { onSaved, onNotify };
  const attachedRef = useRef(false);
  const pendingDraftRef = useRef<MemoDraft | null>(null);
  pendingDraftRef.current = pendingDraft;
  const lastServerRef = useRef(memo ? memoSignature(memo) : '');

  const applyState = (next: EditState) => {
    latestRef.current = next;
    setContentHtml(next.contentHtml);
    setCustomTitle(next.customTitle);
    setSelectedTagIds(next.tagIds);
    setPendingTagPaths(next.tagPaths);
    setAttachments(next.attachments);
  };

  /** Shows the server's version of the memo in the editor. */
  const adoptMemo = (next: MemoDTO) => {
    const state = toEditState(next, []);
    if (next.contentHtml !== latestRef.current.contentHtml) {
      state.contentHtml = editorRef.current?.setHtml(next.contentHtml) ?? next.contentHtml;
    }
    lastServerRef.current = memoSignature(next);
    applyState(state);
    saverRef.current.rebase(toPayload(state), next.revision);
  };

  const draftKeyRef = useRef(makeDraftKey(userId, memo?.id ?? null, seed.sessionId));
  /** Keeps unsent content in this browser, and removes it once the server has it. */
  const syncDraft = async () => {
    const saver = saverRef.current;
    // An older draft is still waiting for the person's decision, or they logged out
    if (pendingDraftRef.current || saver.disposed) return;
    const oldKey = draftKeyRef.current;
    const key = makeDraftKey(userId, saver.memoId, seed.sessionId);
    draftKeyRef.current = key;
    saver.draftKey = key;
    if (oldKey !== key) await deleteDraft(oldKey);
    const state = latestRef.current;
    const payload = toPayload(state);
    if (!saver.dirty || isEmptyPayload(payload)) {
      await deleteDraft(key);
      return;
    }
    const sent = saver.inflight && payloadKey(saver.inflight.payload) === payloadKey(payload);
    try {
      await saveDraft({
        key,
        userId,
        memoId: saver.memoId,
        contentHtml: state.contentHtml,
        customTitle: state.customTitle,
        tagIds: state.tagIds,
        tagPaths: state.tagPaths,
        attachmentIds: payload.attachmentIds,
        attachments: state.attachments,
        baseRevision: saver.revision,
        saveId: sent ? saver.inflight!.saveId : null,
        updatedAt: Date.now(),
      });
    } catch (err) {
      callbacksRef.current.onNotify(err instanceof Error ? err.message : '임시 저장 실패', true);
    }
  };

  const handleServerSaved = (saved: MemoDTO, req: SaveRequest) => {
    const saver = saverRef.current;
    lastServerRef.current = memoSignature(saved);
    if (attachedRef.current) {
      if (saver.dirty) {
        // Still typing: swap the names of newly created folders for their ids, and keep the
        // folders the server made from typed #tags, which the next background save would drop
        const norm = (p: string) => p.normalize('NFKC').trim().toLowerCase();
        const made = new Map(saved.tags.map((t) => [norm(t.fullPath), t.id]));
        const sent = new Set(req.payload.tagPaths);
        const cur = latestRef.current;
        const resolved = cur.tagPaths.filter((p) => sent.has(p) && made.has(norm(p)));
        const known = new Set([...req.payload.tagIds, ...req.payload.tagPaths.map((p) => made.get(norm(p)))]);
        const fromText = req.autosave ? [] : saved.tags.map((t) => t.id).filter((id) => !known.has(id));
        if (resolved.length > 0 || fromText.length > 0) {
          applyState({
            ...cur,
            tagIds: [...new Set([...cur.tagIds, ...resolved.map((p) => made.get(norm(p))!), ...fromText])],
            tagPaths: cur.tagPaths.filter((p) => !resolved.includes(p)),
          });
        }
      } else if (!req.autosave) {
        adoptMemo(saved);
      } else {
        const next = { ...latestRef.current, tagIds: saved.tags.map((t) => t.id), tagPaths: [] };
        applyState(next);
        saver.rebase(toPayload(next));
      }
    }
    void syncDraft();
    callbacksRef.current.onSaved(saved, { created: req.memoId === null, attached: attachedRef.current });
    if (saver.detached && !saver.dirty) unregisterSaver(saver);
  };
  const handleServerSavedRef = useRef(handleServerSaved);
  handleServerSavedRef.current = handleServerSaved;

  const saverRef = useRef<MemoAutosaver>(null as unknown as MemoAutosaver);
  saverRef.current ??= new MemoAutosaver({
    memo,
    payload: toPayload(latestRef.current),
    auto: !memo?.trashedAt,
    send: sendMemo,
    onStatus: (next) => {
      if (attachedRef.current) setStatus(next);
    },
    onSaved: (saved, req) => handleServerSavedRef.current(saved, req),
  });

  // Open: pick up unsent content. Leave: send what is left, without holding up the next memo.
  useEffect(() => {
    const saver = saverRef.current;
    attachedRef.current = true;
    saver.detached = false;
    saver.draftKey = draftKeyRef.current;
    if (saver.memoId) releaseDetachedSavers(saver.memoId);
    registerSaver(saver);

    if (!saver.dirty) {
      // The editor may write the same content slightly differently; that is not an edit
      const html = editorRef.current?.getHtml() ?? latestRef.current.contentHtml;
      latestRef.current = { ...latestRef.current, contentHtml: html };
      setContentHtml(html);
      saver.rebase(toPayload(latestRef.current));
    }

    let cancelled = false;
    void (saver.memoId ? getDraft(userId, saver.memoId) : getLatestNewDraft(userId, draftKeysInUse())).then((draft) => {
      if (cancelled || !draft) return;
      const alreadySaved =
        memo &&
        ((draft.saveId && draft.saveId === memo.lastSaveId) ||
          payloadKey(toPayload(draftToState(draft, memo.attachments))) === payloadKey(toPayload(latestRef.current)));
      if (alreadySaved) {
        void deleteDraft(draft.key);
      } else if (memo && !memo.trashedAt && draft.baseRevision === memo.revision && !saver.dirty) {
        // Nobody changed the memo since: carry on where the connection was lost
        const state = draftToState(draft, memo.attachments);
        state.contentHtml = editorRef.current?.setHtml(state.contentHtml) ?? state.contentHtml;
        applyState(state);
        callbacksRef.current.onNotify('저장되지 못했던 내용을 불러와 다시 저장합니다.');
      } else {
        setPendingDraft(draft);
      }
    });

    const onHidden = () => {
      if (document.visibilityState !== 'hidden' || memo?.trashedAt) return;
      void saver.flush({ keepalive: true });
      void syncDraft();
    };
    const onPageHide = () => {
      if (memo?.trashedAt) return;
      void saver.flush({ finalize: true, keepalive: true });
      void syncDraft();
    };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onPageHide);
      attachedRef.current = false;
      saver.detached = true;
      if (memo?.trashedAt) {
        queueMicrotask(() => {
          if (!attachedRef.current) unregisterSaver(saver);
        });
        return;
      }
      const done = saver.flush({ finalize: true });
      void syncDraft();
      void done.then((ok) => {
        if (attachedRef.current || saver.disposed) return;
        const kind = saver.status.kind;
        if (ok || kind === 'empty') {
          unregisterSaver(saver);
        } else if (kind === 'conflict' || kind === 'error') {
          unregisterSaver(saver);
          callbacksRef.current.onNotify(
            '방금 나온 메모의 마지막 수정이 저장되지 않아 이 브라우저에 보관했습니다. 그 메모를 다시 열어 확인해 주세요.',
            true,
          );
        }
        // 'offline' keeps retrying in the background
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Any edit: schedule the server save, and keep a local copy until it is done
  const draftTimerRef = useRef<number | null>(null);
  useEffect(() => {
    saverRef.current.change(toPayload(latestRef.current));
    if (!saverRef.current.dirty) return;
    if (draftTimerRef.current) window.clearTimeout(draftTimerRef.current);
    draftTimerRef.current = window.setTimeout(() => void syncDraft(), 600);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentHtml, customTitle, selectedTagIds, pendingTagPaths, attachments]);
  useEffect(
    () => () => {
      if (draftTimerRef.current) window.clearTimeout(draftTimerRef.current);
    },
    [],
  );

  // The memo was changed elsewhere in the app (folder renamed, moved by drag, ...)
  useEffect(() => {
    const saver = saverRef.current;
    if (!memo || memo.id !== saver.memoId || memo.revision < (saver.revision ?? 0)) return;
    if (memoSignature(memo) === lastServerRef.current || saver.dirty) return;
    adoptMemo(memo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memo]);

  const host: EditorHostAdapter = useMemo(
    () => ({
      uploadFile: async (file, _onProgress, signal): Promise<EditorUploadedFile> => {
        const dto = await api.uploadAttachment(file, signal);
        setAttachments((prev) => (prev.some((a) => a.id === dto.id) ? prev : [...prev, dto]));
        return {
          id: dto.id,
          originalFilename: dto.originalFilename,
          mimeType: dto.mimeType,
          sizeBytes: dto.sizeBytes,
          isImage: isImageMime(dto.mimeType),
        };
      },
      resolveAttachmentUrl: (id) => `/api/v1/attachments/${encodeURIComponent(id)}/content`,
      searchTags: async (q) => {
        const res = await api.searchTags(q);
        return res.items;
      },
    }),
    [],
  );

  const handleSave = async () => {
    const saver = saverRef.current;
    if (saver.status.kind === 'conflict') return;
    const ok = await saver.flush({ finalize: true, force: !saver.memoId || Boolean(memo?.trashedAt) });
    const after = saver.status as SaveStatus;
    if (ok) onNotify('저장되었습니다.');
    else if (after.kind === 'empty') onNotify('내용이나 첨부파일을 입력해 주세요.', true);
    else if (after.kind === 'error') onNotify(after.message, true);
    else if (after.kind === 'offline') onNotify('서버에 연결할 수 없습니다. 내용은 이 브라우저에 보관하고 다시 시도합니다.', true);
    else if (after.kind === 'conflict') onNotify('다른 곳에서 먼저 수정되었습니다. 내용을 확인해 주세요.', true);
  };

  /** Leaves the editor on mobile; the pane stays mounted, so its content is saved here. */
  const handleBack = () => {
    if (!memo?.trashedAt) void saverRef.current.flush({ finalize: true });
    onBackMobile();
  };

  const handleRestoreVersion = async (versionId: string) => {
    const saver = saverRef.current;
    if (!saver.memoId || saver.revision === null) return;
    if (!(await saver.flush({ finalize: true })) && saver.status.kind !== 'empty') {
      throw new Error('지금 내용이 아직 저장되지 않았습니다. 저장된 뒤에 다시 시도해 주세요.');
    }
    const restored = await api.restoreMemoVersion(saver.memoId, versionId, saver.revision);
    adoptMemo(restored);
    void syncDraft();
    onSaved(restored, { created: false, attached: true });
    setShowHistory(false);
    onNotify('이전 내용으로 되돌렸습니다.');
  };

  /** 다음 화면이 다루는 내용이 서버에 있는 내용과 같도록 먼저 저장한다. */
  const openAfterSave = async (open: () => void) => {
    setShowMoreMenu(false);
    const saver = saverRef.current;
    if (!(await saver.flush({ finalize: true })) || saver.dirty) {
      onNotify('지금 내용이 아직 저장되지 않았습니다. 저장된 뒤에 다시 시도해 주세요.', true);
      return;
    }
    open();
  };

  const handleInsertSummary = (summary: string) => {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const lines = summary.split('\n').map((l) => l.trim()).filter(Boolean);
    // 첫 줄이 자동 제목이 되므로 요약은 맨 끝에 둔다
    const next = `${editorRef.current?.getHtml() ?? contentHtml}<blockquote><p><strong>요약</strong></p>${lines.map((l) => `<p>${esc(l)}</p>`).join('')}</blockquote>`;
    saverRef.current.keepVersionOnNextSave();
    setContentHtml(editorRef.current?.setHtml(next) ?? next);
    setShowSummary(false);
    onNotify('메모 끝에 요약을 넣었습니다.');
  };

  const handleAddTagManual = (raw: string) => {
    const clean = raw.trim().replace(/^#+/, '');
    if (!clean) return;
    const existing = flatTags.find((t) => t.fullPath.toLowerCase() === clean.toLowerCase());
    if (existing) {
      if (!selectedTagIds.includes(existing.id)) {
        setSelectedTagIds((prev) => [...prev, existing.id]);
      }
    } else if (!pendingTagPaths.includes(clean)) {
      setPendingTagPaths((prev) => [...prev, clean]);
    }
    setTagInput('');
    setShowTagAdd(false);
  };

  /** A folder dragged from the sidebar. Capture handlers keep the editor from treating it as content. */
  const isFolderDrag = (e: React.DragEvent) => !isTrashed && e.dataTransfer.types.includes(TAG_DRAG_TYPE);
  const handleFolderDragOver = (e: React.DragEvent) => {
    if (!isFolderDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    setFolderOver(true);
  };
  const handleFolderDrop = (e: React.DragEvent) => {
    if (!isFolderDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setFolderOver(false);
    const tag = flatTags.find((t) => t.id === e.dataTransfer.getData(TAG_DRAG_TYPE));
    if (!tag) return;
    if (selectedTagIds.includes(tag.id)) {
      onNotify(`이미 "${tag.fullPath}" 폴더에 있는 메모입니다.`);
      return;
    }
    setSelectedTagIds((prev) => [...prev, tag.id]);
    onNotify(`"${tag.fullPath}" 폴더를 지정했습니다.`);
  };

  /**
   * Mutates matching inline hashtag nodes in the editor HTML:
   * - mode='remove': removes the node completely (used when promoting to top bar).
   * - mode='unwrap': replaces node with plain text without leading '#' if inside prose
   *   (keeps sentence intact while preventing tag resurrection on save), or removes if standalone.
   */
  const mutateInlineHashtag = (
    match: { tagId?: string | null; tagPath?: string | null },
    mode: 'remove' | 'unwrap',
  ) => {
    const cur = editorRef.current?.getHtml() ?? contentHtml;
    const doc = new DOMParser().parseFromString(`<div id="__moa__">${cur}</div>`, 'text/html');
    const root = doc.getElementById('__moa__');
    if (!root) return;
    let changed = false;
    const normTargetPath = match.tagPath?.trim().replace(/^#+/, '').toLowerCase() ?? null;

    for (const el of Array.from(root.querySelectorAll('span[data-type="hashtag"]'))) {
      const elId = el.getAttribute('data-tag-id');
      const elPath = (el.getAttribute('data-tag-path') ?? el.textContent ?? '').trim().replace(/^#+/, '');
      const matched =
        (match.tagId && elId === match.tagId) ||
        (normTargetPath && elPath.toLowerCase() === normTargetPath);
      if (!matched) continue;
      changed = true;

      const parent = el.parentElement;
      const isStandaloneInBlock = (() => {
        if (!parent || !['P', 'DIV', 'H1', 'H2', 'H3'].includes(parent.tagName)) return false;
        const clone = parent.cloneNode(true) as HTMLElement;
        for (const n of Array.from(clone.querySelectorAll('span[data-type="hashtag"]'))) n.remove();
        return (clone.textContent ?? '').replace(/\u00A0/g, ' ').trim() === '' && clone.children.length === 0;
      })();

      if (mode === 'unwrap' && !isStandaloneInBlock) {
        const plainWord = splitTagPath(elPath).leaf || elPath;
        el.replaceWith(doc.createTextNode(plainWord));
      } else {
        el.remove();
        if (parent && parent !== root && isStandaloneInBlock && (parent.textContent ?? '').trim() === '') {
          parent.remove();
        }
      }
    }

    if (changed) {
      const next = root.innerHTML;
      setContentHtml(next);
      editorRef.current?.setHtml(next);
    }
  };

  const handleRemoveTag = (tagId: string) => {
    const tag = tagsById.get(tagId);
    setSelectedTagIds((prev) => prev.filter((id) => id !== tagId));
    mutateInlineHashtag({ tagId, tagPath: tag?.fullPath ?? null }, 'unwrap');
    if (activeInlineTag?.tagId === tagId) setActiveInlineTag(null);
  };

  const handleRemovePendingTag = (tagPath: string) => {
    setPendingTagPaths((prev) => prev.filter((x) => x !== tagPath));
    mutateInlineHashtag({ tagPath }, 'unwrap');
    if (activeInlineTag?.tagPath.toLowerCase() === tagPath.toLowerCase()) setActiveInlineTag(null);
  };

  const handleRemoveAttachmentFromMemo = (attId: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== attId));
    // Also strip inline image if present in editor HTML
    const cur = editorRef.current?.getHtml() ?? contentHtml;
    const updated = cur.replace(new RegExp(`<img[^>]*data-attachment-id="${attId}"[^>]*>`, 'gi'), '');
    if (updated !== cur) {
      setContentHtml(updated);
      editorRef.current?.setHtml(updated);
    }
  };

  const imageAttachments = attachments.filter((a) => isImageMime(a.mimeType));
  const fileAttachments = attachments.filter((a) => !isImageMime(a.mimeType));

  return (
    <section
      className={`moa-detail-pane ${isFullscreen ? 'fullscreen' : ''} ${folderOver ? 'folder-over' : ''}`}
      aria-label="메모 읽기 및 편집"
      onDragEnterCapture={handleFolderDragOver}
      onDragOverCapture={handleFolderDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFolderOver(false);
      }}
      onDropCapture={handleFolderDrop}
    >
      {/* Top compact header */}
      <div className="moa-detail-header">
        <div className="moa-detail-header-left">
          <button type="button" className="moa-icon-btn moa-mobile-only" onClick={handleBack} aria-label="목록으로 돌아가기">
            <ArrowLeft size={18} />
          </button>
          <span className="moa-detail-status">
            {!memo ? '새 메모' : isTrashed ? '휴지통' : `수정됨 ${new Date(memo.updatedAt).toLocaleString('ko-KR')}`}
          </span>
        </div>

        <div className="moa-detail-header-right">
          {memo && !isTrashed && (
            <button
              type="button"
              className={`moa-icon-btn ${memo.isFavorite ? 'active' : ''}`}
              aria-label={memo.isFavorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}
              onClick={() => onToggleFavorite(memo.id, !memo.isFavorite)}
            >
              <Star size={16} fill={memo.isFavorite ? 'currentColor' : 'none'} />
            </button>
          )}
          <button
            type="button"
            className="moa-icon-btn moa-desktop-only"
            onClick={onToggleFullscreen}
            aria-label={isFullscreen ? '전체 화면 종료' : '전체 화면 편집'}
            title={isFullscreen ? '전체 화면 종료' : '전체 화면'}
          >
            {isFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>

          {memo && isTrashed ? (
            <>
              <button type="button" className="moa-btn-secondary-sm" onClick={() => onRestored(memo.id)}>
                <RotateCcw size={14} /> 복원
              </button>
              <button
                type="button"
                className="moa-btn-danger-sm"
                onClick={() => {
                  if (window.confirm('이 메모를 영구 삭제할까요? 되돌릴 수 없습니다.')) {
                    onDeletedPermanently(memo.id);
                  }
                }}
              >
                <Trash2 size={14} /> 영구 삭제
              </button>
            </>
          ) : (
            <div className="moa-tb-pop-wrap">
              <button type="button" className="moa-icon-btn" aria-label="더보기" onClick={() => setShowMoreMenu((v) => !v)}>
                <MoreVertical size={16} />
              </button>
              {showMoreMenu && (
                <div className="moa-context-menu right" role="menu" onMouseLeave={() => setShowMoreMenu(false)}>
                  <button type="button" role="menuitem" onClick={() => { window.print(); setShowMoreMenu(false); }}>
                    <Printer size={14} /> 인쇄하기
                  </button>
                  {memo && (
                    <button type="button" role="menuitem" onClick={() => { setShowMoreMenu(false); setShowHistory(true); }}>
                      <History size={14} /> 수정 기록
                    </button>
                  )}
                  {memo && aiAvailable && (
                    <button type="button" role="menuitem" onClick={() => void openAfterSave(() => setShowSummary(true))}>
                      <Sparkles size={14} /> AI 요약
                    </button>
                  )}
                  {memo && portalAvailable && (
                    <button type="button" role="menuitem" onClick={() => void openAfterSave(() => setShowPortal(true))}>
                      <Send size={14} /> 누니 포탈에 게시
                    </button>
                  )}
                  {memo && (
                    <button
                      type="button"
                      role="menuitem"
                      className="danger"
                      onClick={async () => {
                        setShowMoreMenu(false);
                        await saverRef.current.flush({ finalize: true });
                        onTrashed(memo.id);
                      }}
                    >
                      <Trash2 size={14} /> 휴지통으로 이동
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Draft recovery banner */}
      {pendingDraft && (
        <div className="moa-banner-info" role="status">
          <span>저장되지 않은 임시 초안({new Date(pendingDraft.updatedAt).toLocaleTimeString('ko-KR')})이 있습니다.</span>
          <div className="moa-banner-actions">
            <button
              type="button"
              onClick={() => {
                const state = draftToState(pendingDraft, attachments);
                state.contentHtml = editorRef.current?.setHtml(state.contentHtml) ?? state.contentHtml;
                saverRef.current.keepVersionOnNextSave();
                applyState(state);
                if (!memo && pendingDraft.saveId) saverRef.current.resumeCreate(toPayload(state), pendingDraft.saveId);
                void deleteDraft(pendingDraft.key);
                setPendingDraft(null);
              }}
            >
              복구
            </button>
            <button
              type="button"
              onClick={() => {
                void deleteDraft(pendingDraft.key);
                setPendingDraft(null);
              }}
            >
              버리기
            </button>
          </div>
        </div>
      )}

      {/* Conflict comparison banner */}
      {conflictMemo && (
        <div className="moa-conflict-box" role="alert">
          <div className="moa-conflict-head">
            <AlertTriangle size={16} />
            <strong>동시 수정 충돌 (서버 v{conflictMemo.revision})</strong>
          </div>
          <p>자동 저장을 멈췄고, 내가 쓴 내용은 그대로 있습니다. 최신 서버 내용과 비교한 뒤 선택하세요.</p>
          <details>
            <summary>서버 최신 텍스트 보기</summary>
            <pre className="moa-conflict-pre">{conflictMemo.contentText}</pre>
          </details>
          <div className="moa-banner-actions">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(editorRef.current?.getHtml() ?? contentHtml).catch(() => {});
                onNotify('내 초안 HTML을 복사했습니다.');
              }}
            >
              내 초안 복사
            </button>
            <button
              type="button"
              onClick={() => {
                adoptMemo(conflictMemo);
                void syncDraft();
                onSaved(conflictMemo, { created: false, attached: true });
              }}
            >
              서버 내용 불러오기
            </button>
            <button
              type="button"
              className="moa-btn-danger-sm"
              onClick={() => void saverRef.current.overwrite(conflictMemo)}
            >
              내 내용으로 덮어쓰기
            </button>
          </div>
        </div>
      )}

      {/* Unified folder & topic tag chip bar (folders first, then topic tags) */}
      <div className="moa-chip-bar" aria-label="연결된 폴더 및 태그">
        {[...selectedTagIds]
          .sort((a, b) => {
            const af = folderTagIds.has(a) ? 0 : 1;
            const bf = folderTagIds.has(b) ? 0 : 1;
            return af - bf;
          })
          .map((tid) => {
            const t = tagsById.get(tid);
            if (!t) return null;
            const isFolder = folderTagIds.has(tid);
            return (
              <span key={tid} className={`moa-tag-chip ${isFolder ? 'folder' : 'topic'}`}>
                {isFolder ? <Folder size={12} aria-hidden="true" /> : null}
                <span>{isFolder ? t.fullPath : `#${t.fullPath}`}</span>
                {!isTrashed && (
                  <button type="button" aria-label={`${t.fullPath} 태그 제거`} onClick={() => handleRemoveTag(tid)}>
                    <X size={12} />
                  </button>
                )}
              </span>
            );
          })}
        {pendingTagPaths.map((p) => {
          const isFolder = p.includes('/');
          return (
            <span key={p} className={`moa-tag-chip pending ${isFolder ? 'folder' : 'topic'}`}>
              {isFolder ? <Folder size={12} aria-hidden="true" /> : null}
              <span>{isFolder ? p : `#${p}`}</span>
              <button type="button" aria-label={`${p} 태그 제거`} onClick={() => handleRemovePendingTag(p)}>
                <X size={12} />
              </button>
            </span>
          );
        })}
        {!isTrashed && (
          showTagAdd ? (
            <form
              className="moa-tag-add-form"
              onSubmit={(e) => {
                e.preventDefault();
                handleAddTagManual(tagInput);
              }}
            >
              <input
                type="text"
                autoFocus
                list="moa-tag-datalist"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onBlur={() => {
                  if (!tagInput.trim()) setShowTagAdd(false);
                }}
                placeholder="폴더/경로 또는 태그"
                aria-label="폴더 또는 태그 추가"
              />
              <datalist id="moa-tag-datalist">
                {flatTags.map((t) => (
                  <option key={t.id} value={t.fullPath} />
                ))}
              </datalist>
            </form>
          ) : (
            <button type="button" className="moa-tag-add-btn" onClick={() => setShowTagAdd(true)} aria-label="폴더 또는 태그 추가">
              <Plus size={12} /> 폴더/태그
            </button>
          )
        )}
      </div>

      {/* Always-visible optional 1-line title (leave blank to auto-generate from first line) */}
      <div className="moa-custom-title-wrap">
        <input
          type="text"
          className="moa-custom-title-input"
          value={customTitle}
          readOnly={isTrashed}
          placeholder="제목 (비워 두면 첫 줄로 자동 생성)"
          aria-label="메모 제목"
          onChange={(e) => {
            setCustomTitle(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              editorRef.current?.focus();
            }
          }}
        />
      </div>

      {/* Contextual action bar when clicking an inline hashtag chip inside the editor */}
      {activeInlineTag && !isTrashed && (
        <div className="moa-inline-tag-bar" role="toolbar" aria-label="본문 태그 관리">
          <span className="moa-inline-tag-label">#{activeInlineTag.tagPath}</span>
          <button
            type="button"
            onClick={() => {
              // Ensure it stays in the top bar, remove only from body HTML
              if (activeInlineTag.tagId && !selectedTagIds.includes(activeInlineTag.tagId)) {
                setSelectedTagIds((prev) => [...prev, activeInlineTag.tagId!]);
              } else if (
                !activeInlineTag.tagId &&
                !pendingTagPaths.some((p) => p.toLowerCase() === activeInlineTag.tagPath.toLowerCase())
              ) {
                setPendingTagPaths((prev) => [...prev, activeInlineTag.tagPath]);
              }
              mutateInlineHashtag(activeInlineTag, 'remove');
              setActiveInlineTag(null);
            }}
          >
            <ArrowUpRight size={13} /> 상단으로 올리기
          </button>
          <button
            type="button"
            onClick={() => {
              if (activeInlineTag.tagId) handleRemoveTag(activeInlineTag.tagId);
              else handleRemovePendingTag(activeInlineTag.tagPath);
            }}
          >
            태그만 해제 (글자 유지)
          </button>
          <button type="button" className="moa-inline-tag-close" aria-label="닫기" onClick={() => setActiveInlineTag(null)}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* Main single-box editor */}
      <div
        className="moa-detail-editor-wrap"
        onClick={(e) => {
          const chip = (e.target as HTMLElement | null)?.closest('span[data-type="hashtag"]');
          if (chip) {
            const tagId = chip.getAttribute('data-tag-id');
            const tagPath = (chip.getAttribute('data-tag-path') ?? chip.textContent ?? '').trim().replace(/^#+/, '');
            if (tagPath) setActiveInlineTag({ tagId: tagId || null, tagPath });
          } else if (activeInlineTag) {
            setActiveInlineTag(null);
          }
        }}
      >
        <MemoEditor
          ref={editorRef}
          host={host}
          initialHtml={seed.html}
          autoFocus={seed.autoFocus}
          saveStatus={isTrashed ? undefined : describeStatus(status, Boolean(memo), selectedTagIds.length + pendingTagPaths.length > 0)}
          onChange={(html) => {
            setContentHtml(html);
          }}
          onSave={() => void handleSave()}
          onSaveAndClose={async () => {
            await handleSave();
            onBackMobile();
          }}
          onClose={handleBack}
          onTagSelected={(tag) => {
            if (tag.id && !selectedTagIds.includes(tag.id)) {
              setSelectedTagIds((prev) => [...prev, tag.id!]);
            } else if (!tag.id && !pendingTagPaths.includes(tag.fullPath)) {
              setPendingTagPaths((prev) => [...prev, tag.fullPath]);
            }
          }}
          onError={(msg) => onNotify(msg, true)}
        />
      </div>

      {/* Attachment tray */}
      {attachments.length > 0 && (
        <div className="moa-att-tray" aria-label="첨부파일 목록">
          {imageAttachments.length > 0 && (
            <div className="moa-att-images">
              {imageAttachments.map((img, idx) => (
                <div key={img.id} className="moa-att-img-card">
                  <button
                    type="button"
                    className="moa-att-img-btn"
                    onClick={() =>
                      onOpenLightbox(
                        imageAttachments.map((i) => ({ id: i.id, url: i.url, filename: i.originalFilename, memoId: memo?.id })),
                        idx,
                      )
                    }
                    aria-label={`${img.originalFilename} 확대`}
                  >
                    <img src={img.url} alt={img.originalFilename} loading="lazy" />
                  </button>
                  {!isTrashed && (
                    <button
                      type="button"
                      className="moa-att-remove"
                      aria-label={`${img.originalFilename} 연결 해제`}
                      onClick={() => handleRemoveAttachmentFromMemo(img.id)}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {fileAttachments.length > 0 && (
            <ul className="moa-att-files">
              {fileAttachments.map((f) => (
                <li key={f.id}>
                  <Paperclip size={13} />
                  <span className="moa-att-fname">{f.originalFilename}</span>
                  <span className="moa-att-fsize">{formatBytes(f.sizeBytes)}</span>
                  <a href={`${f.url}?download=true`} download={f.originalFilename} aria-label={`${f.originalFilename} 다운로드`}>
                    <Download size={13} />
                  </a>
                  {!isTrashed && (
                    <button type="button" aria-label={`${f.originalFilename} 제거`} onClick={() => handleRemoveAttachmentFromMemo(f.id)}>
                      <X size={13} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {showPortal && memo && (
        <PortalPublish
          memo={memo}
          onOpenSettings={() => {
            setShowPortal(false);
            onOpenPortalSettings();
          }}
          onClose={() => setShowPortal(false)}
        />
      )}
      {showSummary && memo && (
        <AiSummary
          memoId={memo.id}
          consented={aiConsented}
          onConsented={onAiConsented}
          onInsert={handleInsertSummary}
          onNotify={onNotify}
          onClose={() => setShowSummary(false)}
        />
      )}
      {showHistory && memo && (
        <VersionHistory memoId={memo.id} onRestore={handleRestoreVersion} onClose={() => setShowHistory(false)} />
      )}
    </section>
  );
}
