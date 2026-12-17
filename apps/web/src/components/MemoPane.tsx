import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Download,
  Maximize2,
  Minimize2,
  MoreVertical,
  Paperclip,
  Plus,
  Printer,
  RotateCcw,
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
import { deleteDraft, getDraft, makeDraftKey, saveDraft, type MemoDraft } from '../lib/drafts';
import { formatBytes } from '../lib/highlight';
import type { LightboxItem } from './Lightbox';

interface MemoPaneProps {
  userId: string;
  memo: MemoDTO | null; // null when creating a brand new memo
  isNew: boolean;
  defaultTagIds: string[];
  flatTags: TagRecord[];
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onBackMobile: () => void;
  onSaved: (memo: MemoDTO) => void;
  onTrashed: (memoId: string) => void;
  onRestored: (memoId: string) => void;
  onDeletedPermanently: (memoId: string) => void;
  onToggleFavorite: (memoId: string, next: boolean) => void;
  onOpenLightbox: (items: LightboxItem[], index: number) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function MemoPane({
  userId,
  memo,
  isNew,
  defaultTagIds,
  flatTags,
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
  const [contentHtml, setContentHtml] = useState(memo?.contentHtml ?? '');
  const [customTitle, setCustomTitle] = useState(memo?.customTitle ?? '');
  const [showCustomTitle, setShowCustomTitle] = useState(Boolean(memo?.customTitle));
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(
    memo ? memo.tags.map((t) => t.id) : defaultTagIds,
  );
  const [pendingTagPaths, setPendingTagPaths] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<AttachmentDTO[]>(memo?.attachments ?? []);
  const [saving, setSaving] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showTagAdd, setShowTagAdd] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [conflictMemo, setConflictMemo] = useState<MemoDTO | null>(null);
  const [pendingDraft, setPendingDraft] = useState<MemoDraft | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const tagsById = useMemo(() => new Map(flatTags.map((t) => [t.id, t])), [flatTags]);

  // Reset state when switching memos or opening a new memo
  const memoKey = isNew ? 'new' : (memo?.id ?? 'none');
  useEffect(() => {
    setContentHtml(memo?.contentHtml ?? '');
    setCustomTitle(memo?.customTitle ?? '');
    setShowCustomTitle(Boolean(memo?.customTitle));
    setSelectedTagIds(memo ? memo.tags.map((t) => t.id) : defaultTagIds);
    setPendingTagPaths([]);
    setAttachments(memo?.attachments ?? []);
    setConflictMemo(null);
    setShowMoreMenu(false);
    setShowTagAdd(false);
    setIdempotencyKey(crypto.randomUUID());

    // Check IndexedDB for unsaved draft of this user
    getDraft(userId, memo?.id ?? null).then((draft) => {
      if (draft && draft.contentHtml !== (memo?.contentHtml ?? '')) {
        setPendingDraft(draft);
      } else {
        setPendingDraft(null);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memoKey, memo?.revision, userId]);

  // Autosave draft to IndexedDB per user
  const draftTimerRef = useRef<number | null>(null);
  const scheduleDraftSave = (nextHtml: string, nextTitle = customTitle, nextTags = selectedTagIds) => {
    if (draftTimerRef.current) window.clearTimeout(draftTimerRef.current);
    draftTimerRef.current = window.setTimeout(() => {
      const stripped = nextHtml.replace(/<[^>]*>/g, '').trim();
      if (!stripped && attachments.length === 0) return;
      saveDraft({
        key: makeDraftKey(userId, memo?.id ?? null),
        userId,
        memoId: memo?.id ?? null,
        contentHtml: nextHtml,
        customTitle: nextTitle,
        tagIds: nextTags,
        attachmentIds: attachments.map((a) => a.id),
        updatedAt: Date.now(),
      }).catch((err) => {
        onNotify(err instanceof Error ? err.message : '임시 저장 실패', true);
      });
    }, 600);
  };

  useEffect(() => {
    return () => {
      if (draftTimerRef.current) window.clearTimeout(draftTimerRef.current);
    };
  }, []);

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

  const handleSave = async (htmlOverride?: string, forceRevision?: number) => {
    if (saving) return;
    const html = htmlOverride ?? editorRef.current?.getHtml() ?? contentHtml;
    setSaving(true);
    setConflictMemo(null);
    try {
      const payload = {
        contentHtml: html,
        customTitle: customTitle.trim() ? customTitle.trim() : null,
        tagIds: selectedTagIds,
        tagPaths: pendingTagPaths,
        attachmentIds: attachments.map((a) => a.id),
      };

      const saved = memo
        ? await api.updateMemo(memo.id, { ...payload, revision: forceRevision ?? memo.revision })
        : await api.createMemo(payload, idempotencyKey);

      await deleteDraft(userId, memo?.id ?? null);
      setPendingDraft(null);
      setPendingTagPaths([]);
      setIdempotencyKey(crypto.randomUUID());
      onNotify('저장되었습니다.');
      onSaved(saved);
    } catch (err: unknown) {
      const apiErr = err as { status?: number; code?: string; message?: string; payload?: { current?: MemoDTO } };
      if (apiErr.status === 409 && apiErr.code === 'CONFLICT' && apiErr.payload?.current) {
        setConflictMemo(apiErr.payload.current);
        onNotify('다른 곳에서 먼저 수정되었습니다. 내용을 확인해 주세요.', true);
      } else {
        onNotify(apiErr.message ?? '저장에 실패했습니다.', true);
      }
    } finally {
      setSaving(false);
    }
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

  const handleRemoveTag = (tagId: string) => {
    setSelectedTagIds((prev) => prev.filter((id) => id !== tagId));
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
  const isTrashed = Boolean(memo?.trashedAt);

  return (
    <section className={`moa-detail-pane ${isFullscreen ? 'fullscreen' : ''}`} aria-label="메모 읽기 및 편집">
      {/* Top compact header */}
      <div className="moa-detail-header">
        <div className="moa-detail-header-left">
          <button type="button" className="moa-icon-btn moa-mobile-only" onClick={onBackMobile} aria-label="목록으로 돌아가기">
            <ArrowLeft size={18} />
          </button>
          <span className="moa-detail-status">
            {isNew ? '새 메모' : isTrashed ? '휴지통' : `수정됨 ${new Date(memo!.updatedAt).toLocaleString('ko-KR')}`}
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
                  <button type="button" role="menuitem" onClick={() => { setShowCustomTitle((v) => !v); setShowMoreMenu(false); }}>
                    {showCustomTitle ? '직접 제목 숨기기' : '직접 제목 입력'}
                  </button>
                  <button type="button" role="menuitem" onClick={() => { window.print(); setShowMoreMenu(false); }}>
                    <Printer size={14} /> 인쇄하기
                  </button>
                  {memo && (
                    <button
                      type="button"
                      role="menuitem"
                      className="danger"
                      onClick={() => {
                        setShowMoreMenu(false);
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
                setContentHtml(pendingDraft.contentHtml);
                setCustomTitle(pendingDraft.customTitle);
                editorRef.current?.setHtml(pendingDraft.contentHtml);
                setPendingDraft(null);
              }}
            >
              복구
            </button>
            <button
              type="button"
              onClick={() => {
                void deleteDraft(userId, memo?.id ?? null);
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
          <p>내 초안은 유지되고 있습니다. 최신 서버 내용과 비교한 뒤 선택하세요.</p>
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
                setConflictMemo(null);
                onSaved(conflictMemo);
              }}
            >
              서버 내용 불러오기
            </button>
            <button
              type="button"
              className="moa-btn-danger-sm"
              onClick={() => void handleSave(undefined, conflictMemo.revision)}
            >
              내 내용으로 덮어쓰기
            </button>
          </div>
        </div>
      )}

      {/* Optional custom title (hidden unless toggled or already set) */}
      {showCustomTitle && (
        <div className="moa-custom-title-wrap">
          <input
            type="text"
            className="moa-custom-title-input"
            value={customTitle}
            placeholder="직접 제목 (비워 두면 본문 첫 줄로 자동 생성)"
            onChange={(e) => {
              setCustomTitle(e.target.value);
              scheduleDraftSave(contentHtml, e.target.value);
            }}
          />
        </div>
      )}

      {/* Removable folder tag chips */}
      <div className="moa-chip-bar" aria-label="연결된 폴더 태그">
        {selectedTagIds.map((tid) => {
          const t = tagsById.get(tid);
          if (!t) return null;
          return (
            <span key={tid} className="moa-tag-chip">
              #{t.fullPath}
              {!isTrashed && (
                <button type="button" aria-label={`${t.fullPath} 태그 제거`} onClick={() => handleRemoveTag(tid)}>
                  <X size={12} />
                </button>
              )}
            </span>
          );
        })}
        {pendingTagPaths.map((p) => (
          <span key={p} className="moa-tag-chip pending">
            #{p}
            <button type="button" aria-label={`${p} 태그 제거`} onClick={() => setPendingTagPaths((prev) => prev.filter((x) => x !== p))}>
              <X size={12} />
            </button>
          </span>
        ))}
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
                placeholder="폴더/경로"
                aria-label="폴더 태그 추가"
              />
              <datalist id="moa-tag-datalist">
                {flatTags.map((t) => (
                  <option key={t.id} value={t.fullPath} />
                ))}
              </datalist>
            </form>
          ) : (
            <button type="button" className="moa-tag-add-btn" onClick={() => setShowTagAdd(true)} aria-label="폴더 추가">
              <Plus size={12} /> 폴더
            </button>
          )
        )}
      </div>

      {/* Main single-box editor */}
      <div className="moa-detail-editor-wrap">
        <MemoEditor
          ref={editorRef}
          host={host}
          initialHtml={memo?.contentHtml ?? ''}
          autoFocus={isNew}
          saving={saving}
          saveLabel={memo ? '저장' : '저장'}
          onChange={(html) => {
            setContentHtml(html);
            scheduleDraftSave(html);
          }}
          onSave={(html) => void handleSave(html)}
          onSaveAndClose={async (html) => {
            await handleSave(html);
            onBackMobile();
          }}
          onClose={onBackMobile}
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
    </section>
  );
}
