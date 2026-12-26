import React, { useMemo } from 'react';
import {
  CheckSquare,
  Filter,
  Folder,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Paperclip,
  RotateCcw,
  Sparkles,
  Square,
  Star,
  StretchHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { MemoListItemDTO, TagRecord } from '@nuni-moa/core';
import { formatShortDate, HighlightText } from '../lib/highlight';
import { buildFolderTagIds, splitTagPath } from '../lib/tags';

export interface SearchFilters {
  hasImage: boolean;
  hasFile: boolean;
  hasLink: boolean;
  favorite: boolean;
  tagMode: 'and' | 'or';
  from: string;
  to: string;
}

interface MemoListProps {
  heading: string;
  breadcrumb?: string | null;
  items: MemoListItemDTO[];
  total: number;
  loading: boolean;
  nextCursor: string | null;
  selectedMemoId: string | null;
  isTrash: boolean;
  isTagScope: boolean;
  includeDescendants: boolean;
  onToggleDescendants: () => void;
  /** 미분류 목록에서 AI를 쓸 수 있을 때만 준다 */
  onAiOrganize?: () => void;
  viewMode: 'list' | 'card' | 'gallery';
  onChangeViewMode: (m: 'list' | 'card' | 'gallery') => void;
  sort: 'updated_desc' | 'updated_asc' | 'created_desc' | 'created_asc' | 'title_asc';
  onChangeSort: (s: 'updated_desc' | 'updated_asc' | 'created_desc' | 'created_asc' | 'title_asc') => void;
  searchQuery: string;
  showFilters: boolean;
  onToggleFilters: () => void;
  filters: SearchFilters;
  onChangeFilters: (f: SearchFilters) => void;
  multiSelect: boolean;
  selectedIds: Set<string>;
  onToggleMultiSelect: () => void;
  onToggleSelectId: (id: string) => void;
  onToggleSelectAll: () => void;
  onBulkAction: (
    action: 'trash' | 'restore' | 'delete' | 'favorite' | 'add_tag' | 'replace_folder',
    tagId?: string | null,
    tagPath?: string,
  ) => void;
  flatTags: TagRecord[];
  onSelectMemo: (id: string) => void;
  onToggleFavorite: (id: string, next: boolean) => void;
  onOpenGalleryImage: (memo: MemoListItemDTO) => void;
  onLoadMore: () => void;
}

export function MemoList({
  heading,
  breadcrumb,
  items,
  total,
  loading,
  nextCursor,
  selectedMemoId,
  isTrash,
  isTagScope,
  includeDescendants,
  onToggleDescendants,
  onAiOrganize,
  viewMode,
  onChangeViewMode,
  sort,
  onChangeSort,
  searchQuery,
  showFilters,
  onToggleFilters,
  filters,
  onChangeFilters,
  multiSelect,
  selectedIds,
  onToggleMultiSelect,
  onToggleSelectId,
  onToggleSelectAll,
  onBulkAction,
  flatTags,
  onSelectMemo,
  onToggleFavorite,
  onOpenGalleryImage,
  onLoadMore,
}: MemoListProps) {
  const folderTagIds = useMemo(() => buildFolderTagIds(flatTags), [flatTags]);
  const folderOptions = useMemo(
    () =>
      flatTags
        .filter((t) => folderTagIds.has(t.id))
        .sort((a, b) => a.fullPath.localeCompare(b.fullPath, 'ko')),
    [flatTags, folderTagIds],
  );
  const allLoadedSelected = items.length > 0 && items.every((it) => selectedIds.has(it.id));
  const hasActiveFilter =
    filters.hasImage || filters.hasFile || filters.hasLink || filters.favorite || Boolean(filters.from) || Boolean(filters.to);

  return (
    <section className="moa-list-pane" aria-label="메모 목록">
      <div className="moa-list-header">
        <div className="moa-list-title-wrap">
          {breadcrumb && <div className="moa-breadcrumb">#{breadcrumb}</div>}
          <h2 className="moa-list-title">
            {heading} <span className="moa-list-count">{total}</span>
          </h2>
        </div>

        <div className="moa-list-controls">
          <button
            type="button"
            className={`moa-icon-btn ${showFilters || hasActiveFilter ? 'active' : ''}`}
            onClick={onToggleFilters}
            aria-label="검색 필터"
            title="필터"
          >
            <Filter size={16} />
          </button>
          <button
            type="button"
            className={`moa-icon-btn ${multiSelect ? 'active' : ''}`}
            onClick={onToggleMultiSelect}
            aria-label="다중 선택"
            title="다중 선택"
          >
            <CheckSquare size={16} />
          </button>
          <div className="moa-view-switch" role="group" aria-label="보기 형식">
            <button type="button" className={viewMode === 'list' ? 'active' : ''} onClick={() => onChangeViewMode('list')} aria-label="리스트 보기" title="리스트"><List size={15} /></button>
            <button type="button" className={viewMode === 'card' ? 'active' : ''} onClick={() => onChangeViewMode('card')} aria-label="카드 보기" title="카드"><StretchHorizontal size={15} /></button>
            <button type="button" className={viewMode === 'gallery' ? 'active' : ''} onClick={() => onChangeViewMode('gallery')} aria-label="갤러리 보기" title="갤러리"><LayoutGrid size={15} /></button>
          </div>
        </div>
      </div>

      <div className="moa-list-subbar">
        <select
          className="moa-sort-select"
          aria-label="정렬 기준"
          value={sort}
          onChange={(e) => onChangeSort(e.target.value as typeof sort)}
        >
          <option value="updated_desc">최근 수정순</option>
          <option value="updated_asc">오래된 수정순</option>
          <option value="created_desc">최근 작성순</option>
          <option value="created_asc">오래된 작성순</option>
          <option value="title_asc">제목순</option>
        </select>

        {onAiOrganize && (
          <button type="button" className="moa-btn-secondary-sm" onClick={onAiOrganize}>
            <Sparkles size={13} /> 미분류 정리
          </button>
        )}
        {isTagScope && (
          <label className="moa-inline-check">
            <input type="checkbox" checked={includeDescendants} onChange={onToggleDescendants} />
            <span>하위 폴더 포함</span>
          </label>
        )}
      </div>

      {showFilters && (
        <div className="moa-filter-bar" aria-label="상세 필터">
          <div className="moa-filter-chips">
            <button type="button" className={filters.hasImage ? 'active' : ''} onClick={() => onChangeFilters({ ...filters, hasImage: !filters.hasImage })}>이미지</button>
            <button type="button" className={filters.hasFile ? 'active' : ''} onClick={() => onChangeFilters({ ...filters, hasFile: !filters.hasFile })}>파일</button>
            <button type="button" className={filters.hasLink ? 'active' : ''} onClick={() => onChangeFilters({ ...filters, hasLink: !filters.hasLink })}>링크</button>
            <button type="button" className={filters.favorite ? 'active' : ''} onClick={() => onChangeFilters({ ...filters, favorite: !filters.favorite })}>즐겨찾기</button>
          </div>
          <div className="moa-filter-dates">
            <input type="date" aria-label="시작일" value={filters.from} onChange={(e) => onChangeFilters({ ...filters, from: e.target.value })} />
            <span>~</span>
            <input type="date" aria-label="종료일" value={filters.to} onChange={(e) => onChangeFilters({ ...filters, to: e.target.value })} />
            {hasActiveFilter && (
              <button
                type="button"
                className="moa-btn-ghost-sm"
                onClick={() => onChangeFilters({ hasImage: false, hasFile: false, hasLink: false, favorite: false, tagMode: 'or', from: '', to: '' })}
              >
                <X size={13} /> 초기화
              </button>
            )}
          </div>
        </div>
      )}

      {multiSelect && (
        <div className="moa-bulk-bar">
          <div className="moa-row-gap">
            <span>{selectedIds.size}개 선택됨</span>
            {items.length > 0 && (
              <button type="button" className="moa-bulk-select-all" onClick={onToggleSelectAll}>
                {allLoadedSelected ? '선택 해제' : '전체 선택'}
              </button>
            )}
          </div>
          <div className="moa-bulk-actions">
            {isTrash ? (
              <>
                <button type="button" disabled={selectedIds.size === 0} onClick={() => onBulkAction('restore')}><RotateCcw size={14} /> 복원</button>
                <button type="button" className="danger" disabled={selectedIds.size === 0} onClick={() => onBulkAction('delete')}><Trash2 size={14} /> 영구 삭제</button>
              </>
            ) : (
              <>
                <button type="button" disabled={selectedIds.size === 0} onClick={() => onBulkAction('favorite')}><Star size={14} /> 즐겨찾기</button>
                <select
                  aria-label="선택 메모 폴더 일괄 변경"
                  defaultValue=""
                  disabled={selectedIds.size === 0}
                  onChange={(e) => {
                    const val = e.target.value;
                    e.target.value = '';
                    if (!val) return;
                    if (val === '__custom_path__') {
                      const p = window.prompt('변경할 계층형 폴더 해시태그 경로 (예: #업무/기획):');
                      if (p?.trim()) onBulkAction('replace_folder', null, p.trim());
                    } else if (val === '__none__') {
                      onBulkAction('replace_folder', null);
                    } else {
                      onBulkAction('replace_folder', val);
                    }
                  }}
                >
                  <option value="">폴더 변경…</option>
                  {folderOptions.map((t) => (
                    <option key={t.id} value={t.id}>#{t.fullPath}</option>
                  ))}
                  <option value="__custom_path__">+ 새 폴더 경로 입력…</option>
                  <option value="__none__">폴더 해제 (미분류)</option>
                </select>
                <select
                  aria-label="폴더에 추가"
                  defaultValue=""
                  disabled={selectedIds.size === 0}
                  onChange={(e) => {
                    if (e.target.value) {
                      onBulkAction('add_tag', e.target.value);
                      e.target.value = '';
                    }
                  }}
                >
                  <option value="">폴더 추가…</option>
                  {flatTags.map((t) => (
                    <option key={t.id} value={t.id}>#{t.fullPath}</option>
                  ))}
                </select>
                <button type="button" className="danger" disabled={selectedIds.size === 0} onClick={() => onBulkAction('trash')}><Trash2 size={14} /> 휴지통</button>
              </>
            )}
          </div>
        </div>
      )}

      <div className={`moa-list-scroll view-${viewMode}`}>
        {loading && items.length === 0 ? (
          <div className="moa-list-empty">불러오는 중…</div>
        ) : items.length === 0 ? (
          <div className="moa-list-empty">
            {searchQuery.trim()
              ? '검색 결과가 없습니다.'
              : isTrash
                ? '휴지통이 비어 있습니다.'
                : '메모가 없습니다.'}
          </div>
        ) : viewMode === 'gallery' ? (
          <div className="moa-gallery-grid">
            {items.map((item) => (
              <div
                key={item.id}
                className={`moa-gallery-card ${selectedMemoId === item.id ? 'active' : ''}`}
                onClick={() => (item.coverUrl ? onOpenGalleryImage(item) : onSelectMemo(item.id))}
              >
                {item.coverUrl ? (
                  <div className="moa-gallery-thumb-wrap">
                    <img src={item.coverUrl} alt={item.title} loading="lazy" className="moa-gallery-thumb" />
                    {item.imageCount > 1 && <span className="moa-gallery-badge">+{item.imageCount - 1}</span>}
                  </div>
                ) : (
                  <div className="moa-gallery-placeholder">
                    <span>{item.snippet || item.title}</span>
                  </div>
                )}
                <div className="moa-gallery-meta">
                  <button
                    type="button"
                    className="moa-gallery-title"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectMemo(item.id);
                    }}
                  >
                    <HighlightText text={item.title} query={searchQuery} />
                  </button>
                  <span className="moa-memo-date">{formatShortDate(item.updatedAt)}</span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          items.map((item) => {
            const isActive = selectedMemoId === item.id;
            const isChecked = selectedIds.has(item.id);
            return (
              <article
                key={item.id}
                className={`moa-memo-item ${viewMode === 'card' ? 'card' : 'row'} ${isActive ? 'active' : ''}`}
                draggable={!multiSelect}
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/x-moa-memo', item.id);
                  e.dataTransfer.effectAllowed = 'copyMove';
                }}
                onClick={() => (multiSelect ? onToggleSelectId(item.id) : onSelectMemo(item.id))}
              >
                {multiSelect && (
                  <span className="moa-item-check" aria-hidden="true">
                    {isChecked ? <CheckSquare size={16} /> : <Square size={16} />}
                  </span>
                )}
                <div className="moa-memo-item-body">
                  <div className="moa-memo-item-top">
                    <h3 className="moa-memo-item-title">
                      <HighlightText text={item.title} query={searchQuery} />
                    </h3>
                    <button
                      type="button"
                      className={`moa-fav-btn ${item.isFavorite ? 'active' : ''}`}
                      aria-label={item.isFavorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite(item.id, !item.isFavorite);
                      }}
                    >
                      <Star size={14} fill={item.isFavorite ? 'currentColor' : 'none'} />
                    </button>
                  </div>

                  {item.snippet && item.snippet !== item.title && (
                    <p className="moa-memo-item-snippet">
                      <HighlightText text={item.snippet} query={searchQuery} />
                    </p>
                  )}

                  <div className="moa-memo-item-foot">
                    <span className="moa-memo-date">{formatShortDate(item.updatedAt)}</span>
                    {item.imageCount > 0 && (
                      <span className="moa-memo-stat"><ImageIcon size={12} /> {item.imageCount}</span>
                    )}
                    {item.attachmentCount - item.imageCount > 0 && (
                      <span className="moa-memo-stat"><Paperclip size={12} /> {item.attachmentCount - item.imageCount}</span>
                    )}
                    {[...item.tags]
                      .sort((a, b) => (folderTagIds.has(a.id) ? 0 : 1) - (folderTagIds.has(b.id) ? 0 : 1))
                      .slice(0, 3)
                      .map((t) => {
                        const isFolder = folderTagIds.has(t.id);
                        if (isFolder) {
                          const { parent, leaf } = splitTagPath(t.fullPath);
                          return (
                            <span key={t.id} className="moa-tag-pill-sm folder" title={`#${t.fullPath}`}>
                              <Folder size={11} aria-hidden="true" />
                              {parent && <span className="moa-tag-pill-parent">{parent}/</span>}
                              <span className="moa-tag-pill-leaf">{leaf}</span>
                            </span>
                          );
                        }
                        return (
                          <span key={t.id} className="moa-tag-pill-sm topic" title={`#${t.fullPath}`}>
                            #{t.name}
                          </span>
                        );
                      })}
                    {item.tags.length > 3 && <span className="moa-tag-pill-sm">+{item.tags.length - 3}</span>}
                  </div>
                </div>

                {viewMode === 'list' && item.coverUrl && (
                  <img src={item.coverUrl} alt="" loading="lazy" className="moa-memo-mini-thumb" />
                )}
              </article>
            );
          })
        )}

        {nextCursor && (
          <div className="moa-load-more">
            <button type="button" className="moa-btn-secondary" onClick={onLoadMore} disabled={loading}>
              {loading ? '불러오는 중…' : '더 보기'}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
