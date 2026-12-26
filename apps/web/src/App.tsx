import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Folder,
  FolderPlus,
  Inbox,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildMemoSnippet,
  isImageMime,
  type CapabilitiesDTO,
  type MemoDTO,
  type MemoListItemDTO,
  type SidebarCountsDTO,
  type TagNode,
  type TagRecord,
  type UserDTO,
  type UserSettingsDTO,
} from '@nuni-moa/core';
import { api, setCsrfToken } from './lib/api';
import { flushSaves, hasStuckSaves, retryAllSavers } from './lib/autosave';
import { LoginView } from './components/LoginView';
import { takeNuniResult } from './lib/nuni';
import { TagTree } from './components/TagTree';
import { MemoList, type SearchFilters } from './components/MemoList';
import { MemoPane, type MemoSavedInfo } from './components/MemoPane';
import { Lightbox, type LightboxItem } from './components/Lightbox';
import { AiOrganize } from './components/AiOrganize';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';

type Scope = 'all' | 'uncategorized' | 'favorites' | 'recent' | 'trash' | 'tag';
type MobileTab = 'list' | 'folders' | 'detail' | 'search';

const DEFAULT_FILTERS: SearchFilters = {
  hasImage: false,
  hasFile: false,
  hasLink: false,
  favorite: false,
  tagMode: 'or',
  from: '',
  to: '',
};

const DEFAULT_SETTINGS: UserSettingsDTO = {
  shareMode: 'instant',
  defaultSort: 'updated_desc',
  defaultView: 'list',
  aiEnabled: false,
  ocrEnabled: false,
  externalAiConsent: false,
  maxUploadMb: 25,
  maxFilesPerMemo: 20,
  expandedTagIds: [],
  uiPrefs: {},
  updatedAt: new Date().toISOString(),
};

export function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<UserDTO | null>(null);
  const [capabilities, setCapabilities] = useState<CapabilitiesDTO>({
    ocrAvailable: false,
    aiAvailable: false,
    ocrProvider: 'none',
    aiProvider: 'none',
    storageBackend: 'local',
    registrationOpen: false,
    nuniLoginAvailable: false,
    portalAvailable: false,
  });
  const [settings, setSettings] = useState<UserSettingsDTO>(DEFAULT_SETTINGS);

  // Navigation & layout state
  const [scope, setScope] = useState<Scope>('all');
  const [selectedTagId, setSelectedTagId] = useState<string | null>(null);
  const [includeDescendants, setIncludeDescendants] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState<SearchFilters>(DEFAULT_FILTERS);
  const [viewMode, setViewMode] = useState<'list' | 'card' | 'gallery'>('list');
  const [sort, setSort] = useState<UserSettingsDTO['defaultSort']>('updated_desc');

  // PC 3-pane sizing
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(250);
  const [listWidth, setListWidth] = useState(380);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('list');

  // Data state
  const [counts, setCounts] = useState<SidebarCountsDTO>({ all: 0, uncategorized: 0, favorites: 0, recent: 0, trash: 0 });
  const [tagTree, setTagTree] = useState<TagNode[]>([]);
  const [flatTags, setFlatTags] = useState<TagRecord[]>([]);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [tagsSectionOpen, setTagsSectionOpen] = useState(true);
  const [memos, setMemos] = useState<MemoListItemDTO[]>([]);
  const [memosTotal, setMemosTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(false);

  // Active memo / editor
  const [selectedMemoId, setSelectedMemoId] = useState<string | null>(null);
  const [activeMemo, setActiveMemo] = useState<MemoDTO | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [newMemoCounter, setNewMemoCounter] = useState(0);
  // The memo made by the current "new memo" pane, which stays open when its first save gives it an id
  const [createdMemoId, setCreatedMemoId] = useState<string | null>(null);
  const selectSeqRef = useRef(0);

  // Multi-select
  const [multiSelect, setMultiSelect] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Modals & toast
  const [lightbox, setLightbox] = useState<{ items: LightboxItem[]; index: number } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showAiOrganize, setShowAiOrganize] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [settingsBulkSourceTagId, setSettingsBulkSourceTagId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const notify = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
  }, []);

  // 카카오(누니 ID) 로그인·연결에서 돌아온 결과 (주소창에서 바로 지움)
  const [nuniResult] = useState(() => takeNuniResult());

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Debounce search input
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchQuery), 220);
    return () => window.clearTimeout(t);
  }, [searchQuery]);

  // Boot auth check
  useEffect(() => {
    api
      .me()
      .then((res) => {
        setUser(res.user);
        setCsrfToken(res.csrfToken);
        setCapabilities(res.capabilities);
        if (res.user && nuniResult) notify(nuniResult.message, nuniResult.isError);
      })
      .catch(() => {})
      .finally(() => setBooting(false));
  }, [nuniResult, notify]);

  const refreshSidebar = useCallback(async () => {
    if (!user) return;
    try {
      const [c, t] = await Promise.all([api.counts(), api.listTags(false)]);
      setCounts(c);
      setTagTree(t.tree);
      setFlatTags(t.flat);
    } catch {
      // Ignore transient errors
    }
  }, [user]);

  const loadMemos = useCallback(
    async (cursor?: string) => {
      if (!user) return;
      setListLoading(true);
      try {
        const res = await api.listMemos({
          scope,
          tagId: scope === 'tag' ? (selectedTagId ?? undefined) : undefined,
          includeDescendants,
          q: debouncedQuery || undefined,
          hasImage: filters.hasImage || undefined,
          hasFile: filters.hasFile || undefined,
          hasLink: filters.hasLink || undefined,
          favorite: filters.favorite || undefined,
          from: filters.from || undefined,
          to: filters.to ? `${filters.to}T23:59:59Z` : undefined,
          sort,
          cursor,
          limit: 40,
        });
        if (cursor) {
          setMemos((prev) => [...prev, ...res.items]);
        } else {
          setMemos(res.items);
        }
        setMemosTotal(res.total);
        setNextCursor(res.nextCursor);
      } catch (err) {
        notify(err instanceof Error ? err.message : '메모 목록을 불러오지 못했습니다.', true);
      } finally {
        setListLoading(false);
      }
    },
    [user, scope, selectedTagId, includeDescendants, debouncedQuery, filters, sort, notify],
  );

  // Load initial settings & handle URL query (?memo=, ?pendingShare=, ?confirmShare=)
  useEffect(() => {
    if (!user) return;
    api
      .getSettings()
      .then((s) => {
        setSettings(s);
        setViewMode(s.defaultView);
        setSort(s.defaultSort);
        setExpandedIds(new Set(s.expandedTagIds));
      })
      .catch(() => {});

    void refreshSidebar();

    const sp = new URLSearchParams(window.location.search);
    const memoParam = sp.get('memo');
    const sharedParam = sp.get('shared');
    const pendingShare = sp.get('pendingShare') || sp.get('confirmShare');

    if (memoParam) {
      api
        .getMemo(memoParam)
        .then((m) => {
          setSelectedMemoId(m.id);
          setActiveMemo(m);
          setIsCreatingNew(false);
          setMobileTab('detail');
          if (sharedParam) notify('공유된 내용이 저장되었습니다.');
        })
        .catch(() => {});
      window.history.replaceState({}, '', '/');
    } else if (pendingShare) {
      api
        .getPendingShare(pendingShare)
        .then(async (res) => {
          const preview = res.payload.title || res.payload.text || res.payload.url || '공유된 파일';
          if (window.confirm(`임시 보관된 공유 자료를 저장할까요?\n\n${preview.slice(0, 120)}`)) {
            const claimed = await api.claimPendingShare(pendingShare);
            setSelectedMemoId(claimed.memo.id);
            setActiveMemo(claimed.memo);
            setIsCreatingNew(false);
            setMobileTab('detail');
            notify('공유 자료가 저장되었습니다.');
            void refreshSidebar();
            void loadMemos();
          }
        })
        .catch(() => notify('공유 자료가 만료되었습니다.', true));
      window.history.replaceState({}, '', '/');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  useEffect(() => {
    if (scope === 'tag' && selectedTagId && flatTags.length > 0 && !flatTags.some((t) => t.id === selectedTagId)) {
      setScope('all');
      setSelectedTagId(null);
    } else if (scope === 'tag' && selectedTagId && flatTags.length === 0) {
      setScope('all');
      setSelectedTagId(null);
    }
  }, [scope, selectedTagId, flatTags]);

  useEffect(() => {
    void loadMemos();
  }, [loadMemos]);

  // Saves can finish after the person has moved on, so they must see the current list and filters
  const handleSaved = (saved: MemoDTO, { created, attached }: MemoSavedInfo) => {
    if (attached) {
      setActiveMemo(saved);
      setSelectedMemoId(saved.id);
      setIsCreatingNew(false);
      if (created) setCreatedMemoId(saved.id);
    }
    const listed = memos.find((m) => m.id === saved.id);
    const tagKey = (tags: MemoDTO['tags']) => tags.map((t) => t.id).sort().join();
    const tagsChanged = !listed || tagKey(listed.tags) !== tagKey(saved.tags);
    if (created || tagsChanged) void refreshSidebar();
    if (created || (tagsChanged && (scope === 'tag' || scope === 'uncategorized'))) {
      void loadMemos();
      return;
    }
    if (!listed) return;
    const images = saved.attachments.filter((a) => isImageMime(a.mimeType));
    const item: MemoListItemDTO = {
      ...listed,
      title: saved.title,
      customTitle: saved.customTitle,
      autoTitle: saved.autoTitle,
      snippet: buildMemoSnippet(saved.contentText, saved.title),
      revision: saved.revision,
      tags: saved.tags,
      attachmentCount: saved.attachments.length,
      imageCount: images.length,
      coverAttachmentId: images[0]?.id ?? null,
      coverUrl: images[0]?.url ?? null,
      updatedAt: saved.updatedAt,
    };
    setMemos((prev) =>
      sort === 'updated_desc'
        ? [item, ...prev.filter((m) => m.id !== saved.id)]
        : prev.map((m) => (m.id === saved.id ? item : m)),
    );
  };
  const handleSavedRef = useRef(handleSaved);
  handleSavedRef.current = handleSaved;
  const onMemoSaved = useCallback((saved: MemoDTO, info: MemoSavedInfo) => handleSavedRef.current(saved, info), []);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasStuckSaves()) e.preventDefault();
    };
    window.addEventListener('online', retryAllSavers);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('online', retryAllSavers);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);

  const handleSelectMemo = async (id: string) => {
    const seq = ++selectSeqRef.current;
    setSelectedMemoId(id);
    setIsCreatingNew(false);
    setMobileTab('detail');
    try {
      await flushSaves(id);
      const full = await api.getMemo(id);
      if (seq === selectSeqRef.current) setActiveMemo(full);
    } catch (err) {
      notify(err instanceof Error ? err.message : '메모를 불러오지 못했습니다.', true);
    }
  };

  const handleNewMemo = () => {
    selectSeqRef.current += 1;
    setCreatedMemoId(null);
    setSelectedMemoId(null);
    setActiveMemo(null);
    setIsCreatingNew(true);
    setNewMemoCounter((c) => c + 1);
    setMobileTab('detail');
  };

  const handleToggleExpand = (tagId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(tagId)) next.delete(tagId);
      else next.add(tagId);
      api.updateSettings({ expandedTagIds: [...next] }).catch(() => {});
      return next;
    });
  };

  const handleTagAction = async (
    action: 'create_child' | 'rename' | 'move' | 'merge' | 'bulk_change_memos' | 'favorite' | 'delete',
    node: TagNode,
  ) => {
    if (action === 'bulk_change_memos') {
      setSettingsBulkSourceTagId(node.id);
      setSettingsTab('folders');
      setShowSettings(true);
      return;
    }
    try {
      await flushSaves();
      if (action === 'create_child') {
        const name = window.prompt(`"${node.fullPath}" 아래에 만들 폴더 이름:`);
        if (!name?.trim()) return;
        await api.createTag({ name: name.trim(), parentId: node.id });
        setExpandedIds((prev) => new Set(prev).add(node.id));
        notify('하위 폴더가 생성되었습니다.');
      } else if (action === 'rename') {
        const name = window.prompt('새 폴더 이름:', node.name);
        if (!name?.trim() || name.trim() === node.name) return;
        await api.updateTag(node.id, { name: name.trim() });
        notify('폴더 이름이 변경되었습니다.');
      } else if (action === 'move') {
        const destPath = window.prompt('이동할 상위 폴더 경로 (최상위로 이동하려면 빈 칸):', '');
        if (destPath === null) return;
        const clean = destPath.trim().replace(/^#+/, '');
        if (!clean) {
          await api.updateTag(node.id, { parentId: null });
        } else {
          const dest = flatTags.find((t) => t.fullPath.toLowerCase() === clean.toLowerCase());
          if (!dest) {
            notify('해당 경로의 폴더를 찾을 수 없습니다.', true);
            return;
          }
          await api.updateTag(node.id, { parentId: dest.id });
        }
        notify('폴더를 이동했습니다.');
      } else if (action === 'merge') {
        const destPath = window.prompt(`"${node.fullPath}"을(를) 병합할 대상 폴더 경로:`);
        if (!destPath?.trim()) return;
        const dest = flatTags.find((t) => t.fullPath.toLowerCase() === destPath.trim().replace(/^#+/, '').toLowerCase());
        if (!dest) {
          notify('대상 폴더를 찾을 수 없습니다.', true);
          return;
        }
        await api.mergeTag(node.id, dest.id);
        if (selectedTagId === node.id) setSelectedTagId(dest.id);
        notify('폴더를 병합했습니다.');
      } else if (action === 'favorite') {
        await api.updateTag(node.id, { isFavorite: !node.isFavorite });
      } else if (action === 'delete') {
        const impact = await api.tagImpact(node.id);
        const msg = `"#${impact.fullPath}" 폴더를 삭제할까요?\n- 하위 폴더: ${impact.childCount}개\n- 연결된 메모: ${impact.totalMemoCount}건\n\n※ 메모 원본은 삭제되지 않고 폴더 연결만 해제됩니다.`;
        if (!window.confirm(msg)) return;
        await api.deleteTag(node.id, 'cascade');
        if (selectedTagId === node.id) {
          setScope('all');
          setSelectedTagId(null);
        }
        notify('폴더를 삭제했습니다. (메모 원본은 유지됨)');
      }
      await refreshSidebar();
      await loadMemos();
      if (activeMemo) {
        api.getMemo(activeMemo.id).then(setActiveMemo).catch(() => {});
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '폴더 작업에 실패했습니다.', true);
    }
  };

  const handleCreateRootTag = async () => {
    const path = window.prompt('새 폴더 이름 또는 경로 (예: 생활/부동산/201호):');
    if (!path?.trim()) return;
    try {
      await api.createTag({ path: path.trim() });
      notify('폴더를 만들었습니다.');
      await refreshSidebar();
    } catch (err) {
      notify(err instanceof Error ? err.message : '폴더 생성 실패', true);
    }
  };

  const handleDropMemoOnTag = async (memoId: string, targetTagId: string, move: boolean) => {
    try {
      await flushSaves(memoId);
      await api.addOrMoveMemoTag(
        memoId,
        targetTagId,
        move && scope === 'tag' && selectedTagId ? 'move' : 'add',
        scope === 'tag' ? (selectedTagId ?? undefined) : undefined,
      );
      notify(move ? '폴더를 이동했습니다.' : '폴더 태그를 추가했습니다.');
      await refreshSidebar();
      await loadMemos();
      if (activeMemo?.id === memoId) {
        api.getMemo(memoId).then(setActiveMemo).catch(() => {});
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '태그 변경 실패', true);
    }
  };

  const handleDropTagOnTag = async (sourceTagId: string, targetTagId: string) => {
    try {
      await flushSaves();
      await api.updateTag(sourceTagId, { parentId: targetTagId });
      setExpandedIds((prev) => new Set(prev).add(targetTagId));
      notify('폴더를 이동했습니다.');
      await refreshSidebar();
    } catch (err) {
      notify(err instanceof Error ? err.message : '폴더 이동 실패', true);
    }
  };

  const handleToggleFavorite = async (id: string, next: boolean) => {
    try {
      await api.setFavorite(id, next);
      setMemos((prev) => prev.map((m) => (m.id === id ? { ...m, isFavorite: next } : m)));
      setActiveMemo((prev) => (prev?.id === id ? { ...prev, isFavorite: next } : prev));
      await refreshSidebar();
    } catch (err) {
      notify(err instanceof Error ? err.message : '즐겨찾기 변경 실패', true);
    }
  };

  const handleBulkAction = async (
    action: 'trash' | 'restore' | 'delete' | 'favorite' | 'add_tag' | 'replace_folder',
    tagId?: string | null,
    tagPath?: string,
  ) => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    if (action === 'delete' && !window.confirm(`선택한 ${ids.length}건의 메모를 영구 삭제할까요?`)) return;
    try {
      await flushSaves();
      const res = await api.bulkMemos({
        memoIds: ids,
        action,
        tagId,
        tagPath,
        fromTagId: action === 'replace_folder' && scope === 'tag' && selectedTagId ? selectedTagId : undefined,
        includeDescendants: action === 'replace_folder' && scope === 'tag' ? includeDescendants : undefined,
      });
      setSelectedIds(new Set());
      setMultiSelect(false);
      const autoNote =
        res.deletedAutoFolderCount && res.deletedAutoFolderCount > 0
          ? ` (미등록 빈 폴더 ${res.deletedAutoFolderCount}개 자동 삭제됨)`
          : '';
      notify(
        action === 'replace_folder'
          ? `선택한 ${res.affected}건의 메모 폴더를 변경했습니다.${autoNote}`
          : '일괄 작업이 완료되었습니다.',
      );
      await refreshSidebar();
      await loadMemos();
      if (activeMemo && ids.includes(activeMemo.id)) {
        api.getMemo(activeMemo.id).then(setActiveMemo).catch(() => {});
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '일괄 작업 실패', true);
    }
  };

  const handleOpenGalleryImage = async (item: MemoListItemDTO) => {
    try {
      const full = await api.getMemo(item.id);
      const imgs = full.attachments
        .filter((a) => isImageMime(a.mimeType))
        .map((a) => ({ id: a.id, url: a.url, filename: a.originalFilename, memoId: full.id }));
      if (imgs.length > 0) {
        setLightbox({ items: imgs, index: 0 });
      } else {
        void handleSelectMemo(item.id);
      }
    } catch {
      void handleSelectMemo(item.id);
    }
  };

  // Drag-resize handlers for PC 3-pane
  const startResize = (which: 'sidebar' | 'list', startX: number) => {
    const initial = which === 'sidebar' ? sidebarWidth : listWidth;
    const onMove = (e: MouseEvent) => {
      const delta = e.clientX - startX;
      if (which === 'sidebar') setSidebarWidth(Math.min(Math.max(180, initial + delta), 420));
      else setListWidth(Math.min(Math.max(260, initial + delta), 640));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const selectedTag = useMemo(
    () => (selectedTagId ? flatTags.find((t) => t.id === selectedTagId) ?? null : null),
    [flatTags, selectedTagId],
  );

  const folderTree = useMemo(
    () => tagTree.filter((n) => Boolean(n.isRegistered) || n.isManual || n.children.length > 0),
    [tagTree],
  );
  const topicTags = useMemo(
    () => tagTree.filter((n) => !n.isRegistered && !n.isManual && n.children.length === 0),
    [tagTree],
  );
  const selectedTagIsTopic = Boolean(selectedTag && !selectedTag.isManual && !selectedTag.fullPath.includes('/') && topicTags.some((t) => t.id === selectedTag.id));

  const listHeading = useMemo(() => {
    if (debouncedQuery.trim()) return `"${debouncedQuery.trim()}" 검색`;
    switch (scope) {
      case 'all': return '전체 메모';
      case 'uncategorized': return '미분류';
      case 'favorites': return '즐겨찾기';
      case 'recent': return '최근 열람';
      case 'trash': return '휴지통';
      case 'tag':
        if (!selectedTag) return '폴더';
        return selectedTagIsTopic ? `#${selectedTag.name}` : selectedTag.name;
    }
  }, [debouncedQuery, scope, selectedTag, selectedTagIsTopic]);

  if (booting) {
    return <div className="moa-boot">불러오는 중…</div>;
  }

  if (!user) {
    return (
      <LoginView
        nuniLoginAvailable={capabilities.nuniLoginAvailable}
        initialError={nuniResult?.isError ? nuniResult.message : null}
        onSuccess={(u, csrf, caps) => {
          setUser(u);
          setCsrfToken(csrf);
          setCapabilities(caps);
        }}
      />
    );
  }

  const defaultTagIds = scope === 'tag' && selectedTagId ? [selectedTagId] : [];
  const aiConsented = settings.aiEnabled && settings.externalAiConsent;
  const agreeToAi = async () => setSettings(await api.updateSettings({ aiEnabled: true, externalAiConsent: true }));
  const reloadAfterChange = () => {
    void refreshSidebar();
    void loadMemos();
    if (activeMemo) api.getMemo(activeMemo.id).then(setActiveMemo).catch(() => {});
  };
  const showDetail = isCreatingNew || Boolean(activeMemo);

  return (
    <div className={`moa-app mobile-tab-${mobileTab}`}>
      {/* Minimal top header: brand, search, new memo */}
      <header className="moa-topbar">
        <div className="moa-topbar-left">
          <button
            type="button"
            className="moa-icon-btn moa-desktop-only"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-label={sidebarOpen ? '사이드바 접기' : '사이드바 펼치기'}
          >
            {sidebarOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
          </button>
          <a
            href="/"
            className="moa-brand"
            onClick={(e) => {
              e.preventDefault();
              setScope('all');
              setSelectedTagId(null);
              setSearchQuery('');
              setMobileTab('list');
            }}
          >
            <img src="/nuni_moa_logo.svg" alt="" width={26} height={26} />
            <span>누니 모아</span>
          </a>
        </div>

        <div className="moa-search-wrap">
          <Search size={16} className="moa-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className="moa-search-input"
            placeholder="메모, 태그, 파일명 검색…"
            aria-label="메모 검색"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button type="button" className="moa-search-clear" aria-label="검색어 지우기" onClick={() => setSearchQuery('')}>
              <X size={14} />
            </button>
          )}
        </div>

        <div className="moa-topbar-right">
          <button type="button" className="moa-btn-primary moa-new-memo-btn" onClick={handleNewMemo} aria-label="새 메모">
            <Plus size={16} />
            <span>새 메모</span>
          </button>
        </div>
      </header>

      {/* Main 3-pane workspace */}
      <div className="moa-workspace">
        {/* Left sidebar: smart views + folder tree + settings */}
        {sidebarOpen && !isFullscreen && (
          <>
            <aside className="moa-sidebar" style={{ width: `${sidebarWidth}px` }} aria-label="폴더 및 탐색">
              <nav className="moa-nav-list">
                {(
                  [
                    { id: 'all', label: '전체', icon: FileText, count: counts.all },
                    { id: 'uncategorized', label: '미분류', icon: Inbox, count: counts.uncategorized },
                    { id: 'favorites', label: '즐겨찾기', icon: Star, count: counts.favorites },
                    { id: 'recent', label: '최근 열람', icon: Clock, count: counts.recent },
                    { id: 'trash', label: '휴지통', icon: Trash2, count: counts.trash },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`moa-nav-item ${scope === item.id ? 'active' : ''}`}
                      onClick={() => {
                        setScope(item.id);
                        setSelectedTagId(null);
                        setMobileTab('list');
                      }}
                    >
                      <Icon size={16} />
                      <span>{item.label}</span>
                      <span className="moa-nav-count">{item.count}</span>
                    </button>
                  );
                })}
              </nav>

              <div className="moa-sidebar-section-head">
                <span>내 폴더</span>
                <div className="moa-sidebar-head-actions">
                  <button
                    type="button"
                    className="moa-icon-btn"
                    onClick={() => {
                      setSettingsBulkSourceTagId(null);
                      setSettingsTab('folders');
                      setShowSettings(true);
                    }}
                    aria-label="폴더 구조 설정 및 일괄 변경"
                    title="폴더 구조 설정"
                  >
                    <Settings size={14} />
                  </button>
                  <button
                    type="button"
                    className="moa-icon-btn"
                    onClick={() => void handleCreateRootTag()}
                    aria-label="새 폴더 만들기"
                    title="새 폴더"
                  >
                    <FolderPlus size={15} />
                  </button>
                </div>
              </div>

              <div className="moa-sidebar-tree">
                <TagTree
                  nodes={folderTree}
                  selectedTagId={scope === 'tag' ? selectedTagId : null}
                  expandedIds={expandedIds}
                  onToggleExpand={handleToggleExpand}
                  onSelectTag={(tid) => {
                    setScope('tag');
                    setSelectedTagId(tid);
                    setMobileTab('list');
                  }}
                  onAction={(act, node) => void handleTagAction(act, node)}
                  onDropMemo={(mid, tid, move) => void handleDropMemoOnTag(mid, tid, move)}
                  onDropTag={(src, dst) => void handleDropTagOnTag(src, dst)}
                />

                {topicTags.length > 0 && (
                  <div className="moa-topic-section">
                    <button
                      type="button"
                      className="moa-topic-section-head"
                      onClick={() => setTagsSectionOpen((v) => !v)}
                      aria-expanded={tagsSectionOpen}
                    >
                      {tagsSectionOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span>태그</span>
                      <span className="moa-topic-total">{topicTags.length}</span>
                    </button>
                    {tagsSectionOpen && (
                      <div className="moa-topic-chips">
                        {topicTags.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            className={`moa-topic-chip ${scope === 'tag' && selectedTagId === t.id ? 'active' : ''}`}
                            onClick={() => {
                              setScope('tag');
                              setSelectedTagId(t.id);
                              setMobileTab('list');
                            }}
                            title={`#${t.name} (${t.memoCount ?? 0})`}
                          >
                            <span>#{t.name}</span>
                            <span className="moa-topic-cnt">{t.memoCount ?? 0}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="moa-sidebar-footer">
                <button
                  type="button"
                  className="moa-nav-item"
                  onClick={() => {
                    setSettingsTab('general');
                    setShowSettings(true);
                  }}
                >
                  <Settings size={16} />
                  <span>설정 및 관리</span>
                </button>
              </div>
            </aside>
            <div
              className="moa-resizer moa-desktop-only"
              role="separator"
              aria-orientation="vertical"
              aria-label="사이드바 너비 조절"
              onMouseDown={(e) => startResize('sidebar', e.clientX)}
            />
          </>
        )}

        {/* Center pane: memo list */}
        {!isFullscreen && (
          <>
            <div className="moa-list-col" style={{ width: `${listWidth}px` }}>
              <MemoList
                heading={listHeading}
                breadcrumb={scope === 'tag' && selectedTag && !selectedTagIsTopic && selectedTag.fullPath.includes('/') ? selectedTag.fullPath : null}
                items={memos}
                total={memosTotal}
                loading={listLoading}
                nextCursor={nextCursor}
                selectedMemoId={selectedMemoId}
                isTrash={scope === 'trash'}
                isTagScope={scope === 'tag' && !selectedTagIsTopic}
                includeDescendants={includeDescendants}
                onToggleDescendants={() => setIncludeDescendants((v) => !v)}
                onAiOrganize={scope === 'uncategorized' && capabilities.aiAvailable ? () => setShowAiOrganize(true) : undefined}
                viewMode={viewMode}
                onChangeViewMode={setViewMode}
                sort={sort}
                onChangeSort={setSort}
                searchQuery={debouncedQuery}
                showFilters={showFilters}
                onToggleFilters={() => setShowFilters((v) => !v)}
                filters={filters}
                onChangeFilters={setFilters}
                multiSelect={multiSelect}
                selectedIds={selectedIds}
                onToggleMultiSelect={() => {
                  setMultiSelect((v) => !v);
                  setSelectedIds(new Set());
                }}
                onToggleSelectId={(id) => {
                  setSelectedIds((prev) => {
                    const next = new Set(prev);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    return next;
                  });
                }}
                onToggleSelectAll={() => {
                  setSelectedIds((prev) => {
                    const allSelected = memos.length > 0 && memos.every((m) => prev.has(m.id));
                    if (allSelected) return new Set();
                    const next = new Set(prev);
                    for (const m of memos) next.add(m.id);
                    return next;
                  });
                }}
                onBulkAction={(a, tid, tpath) => void handleBulkAction(a, tid, tpath)}
                flatTags={flatTags}
                onSelectMemo={(id) => void handleSelectMemo(id)}
                onToggleFavorite={(id, next) => void handleToggleFavorite(id, next)}
                onOpenGalleryImage={(m) => void handleOpenGalleryImage(m)}
                onLoadMore={() => {
                  if (nextCursor) void loadMemos(nextCursor);
                }}
              />
            </div>
            <div
              className="moa-resizer moa-desktop-only"
              role="separator"
              aria-orientation="vertical"
              aria-label="목록 너비 조절"
              onMouseDown={(e) => startResize('list', e.clientX)}
            />
          </>
        )}

        {/* Right pane: memo detail / editor */}
        <main className="moa-detail-col">
          {showDetail ? (
            <MemoPane
              key={isCreatingNew || activeMemo!.id === createdMemoId ? `new-${newMemoCounter}` : activeMemo!.id}
              userId={user.id}
              memo={isCreatingNew ? null : activeMemo}
              isNew={isCreatingNew}
              defaultTagIds={defaultTagIds}
              flatTags={flatTags}
              portalAvailable={capabilities.portalAvailable}
              onOpenPortalSettings={() => {
                setSettingsTab('integrations');
                setShowSettings(true);
              }}
              aiAvailable={capabilities.aiAvailable}
              aiConsented={aiConsented}
              onAiConsented={agreeToAi}
              isFullscreen={isFullscreen}
              onToggleFullscreen={() => setIsFullscreen((v) => !v)}
              onBackMobile={() => {
                setMobileTab('list');
                setIsFullscreen(false);
              }}
              onSaved={onMemoSaved}
              onTrashed={async (id) => {
                await api.trashMemo(id);
                notify('휴지통으로 이동했습니다.');
                setActiveMemo(null);
                setSelectedMemoId(null);
                setMobileTab('list');
                void refreshSidebar();
                void loadMemos();
              }}
              onRestored={async (id) => {
                await api.restoreMemo(id);
                notify('메모를 복원했습니다.');
                setActiveMemo(null);
                setSelectedMemoId(null);
                setMobileTab('list');
                void refreshSidebar();
                void loadMemos();
              }}
              onDeletedPermanently={async (id) => {
                await api.deleteMemoPermanently(id);
                notify('영구 삭제했습니다.');
                setActiveMemo(null);
                setSelectedMemoId(null);
                setMobileTab('list');
                void refreshSidebar();
                void loadMemos();
              }}
              onToggleFavorite={(id, next) => void handleToggleFavorite(id, next)}
              onOpenLightbox={(items, index) => setLightbox({ items, index })}
              onNotify={notify}
            />
          ) : (
            <div className="moa-detail-empty">
              <p>메모를 선택하거나 <strong>새 메모</strong>를 눌러 작성을 시작하세요.</p>
              <button type="button" className="moa-btn-primary" onClick={handleNewMemo}>
                <Plus size={16} /> 새 메모 작성
              </button>
            </div>
          )}
        </main>
      </div>

      {/* Mobile bottom navigation: 전체, 폴더, 새 메모, 검색, 설정 */}
      <nav className="moa-bottom-nav" aria-label="모바일 하단 메뉴">
        <button
          type="button"
          className={mobileTab === 'list' && scope === 'all' ? 'active' : ''}
          onClick={() => {
            setScope('all');
            setSelectedTagId(null);
            setMobileTab('list');
          }}
        >
          <FileText size={19} />
          <span>전체</span>
        </button>
        <button
          type="button"
          className={mobileTab === 'folders' ? 'active' : ''}
          onClick={() => setMobileTab('folders')}
        >
          <Folder size={19} />
          <span>폴더</span>
        </button>
        <button type="button" className="moa-bottom-new" onClick={handleNewMemo} aria-label="새 메모">
          <Plus size={22} />
          <span>새 메모</span>
        </button>
        <button
          type="button"
          className={mobileTab === 'search' ? 'active' : ''}
          onClick={() => {
            setMobileTab('list');
            setShowFilters(true);
            setTimeout(() => searchInputRef.current?.focus(), 50);
          }}
        >
          <Search size={19} />
          <span>검색</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setSettingsTab('general');
            setShowSettings(true);
          }}
        >
          <Settings size={19} />
          <span>설정</span>
        </button>
      </nav>

      {lightbox && (
        <Lightbox
          items={lightbox.items}
          index={lightbox.index}
          onClose={() => setLightbox(null)}
          onChangeIndex={(index) => setLightbox((prev) => (prev ? { ...prev, index } : null))}
          onOpenMemo={(mid) => void handleSelectMemo(mid)}
        />
      )}

      {showAiOrganize && (
        <AiOrganize
          consented={aiConsented}
          flatTags={flatTags}
          onConsented={agreeToAi}
          onChanged={reloadAfterChange}
          onClose={() => setShowAiOrganize(false)}
        />
      )}

      {showSettings && (
        <SettingsModal
          user={user}
          capabilities={capabilities}
          settings={settings}
          flatTags={flatTags}
          uncategorizedCount={counts.uncategorized}
          initialTab={settingsTab}
          initialBulkSourceTagId={settingsBulkSourceTagId}
          onClose={() => {
            setShowSettings(false);
            setSettingsBulkSourceTagId(null);
          }}
          onSettingsUpdated={(s) => {
            setSettings(s);
            setViewMode(s.defaultView);
            setSort(s.defaultSort);
          }}
          onLoggedOut={() => {
            setShowSettings(false);
            setUser(null);
            setCsrfToken(null);
            setMemos([]);
            setActiveMemo(null);
            setSelectedMemoId(null);
            setTagTree([]);
          }}
          onDataChanged={reloadAfterChange}
          onNotify={notify}
        />
      )}

      {toast && (
        <div className={`moa-toast ${toast.isError ? 'error' : ''}`} role="status" aria-live="polite">
          {toast.msg}
        </div>
      )}
    </div>
  );
}
