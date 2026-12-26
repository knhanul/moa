import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  Copy,
  Download,
  FolderTree,
  Key,
  LogOut,
  Paperclip,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  parseBatchTagPaths,
  parseTagPath,
  type ApiTokenDTO,
  type AttachmentDTO,
  type CapabilitiesDTO,
  type TagRecord,
  type UserDTO,
  type UserSettingsDTO,
  type NuniLinkStatusDTO,
} from '@nuni-moa/core';
import { api, ApiError } from '../lib/api';
import { PortalConnection } from './PortalConnection';
import { KakaoSymbol } from './LoginView';
import { flushSaves, releaseAllSavers } from '../lib/autosave';
import { clearUserDrafts, listUserDrafts } from '../lib/drafts';
import { formatBytes } from '../lib/highlight';
import { buildFolderTagIds } from '../lib/tags';

export type SettingsTab = 'general' | 'folders' | 'files' | 'transfer' | 'integrations';

interface SettingsModalProps {
  user: UserDTO;
  capabilities: CapabilitiesDTO;
  settings: UserSettingsDTO;
  flatTags: TagRecord[];
  uncategorizedCount?: number;
  initialTab?: SettingsTab;
  initialBulkSourceTagId?: string | null;
  onClose: () => void;
  onSettingsUpdated: (s: UserSettingsDTO) => void;
  onLoggedOut: () => void;
  onDataChanged: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function SettingsModal({
  user,
  capabilities,
  settings,
  flatTags,
  uncategorizedCount = 0,
  initialTab = 'general',
  initialBulkSourceTagId = null,
  onClose,
  onSettingsUpdated,
  onLoggedOut,
  onDataChanged,
  onNotify,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [draftCount, setDraftCount] = useState(0);
  const [nuniStatus, setNuniStatus] = useState<NuniLinkStatusDTO | null>(null);
  const [nuniBusy, setNuniBusy] = useState(false);

  // Folder presets & bulk folder change state
  const formIdPrefix = useId();
  const [presetInput, setPresetInput] = useState('');
  const [presetError, setPresetError] = useState<string | null>(null);
  const [presetBusy, setPresetBusy] = useState(false);

  const [bulkSource, setBulkSource] = useState<string>(initialBulkSourceTagId ?? '');
  const [bulkIncludeDesc, setBulkIncludeDesc] = useState(true);
  const [bulkTarget, setBulkTarget] = useState<string>('');
  const [bulkCustomPath, setBulkCustomPath] = useState('');
  const [bulkRegisterPreset, setBulkRegisterPreset] = useState(true);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const bulkTargetRef = useRef<HTMLSelectElement | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (initialBulkSourceTagId) {
      setBulkSource(initialBulkSourceTagId);
    }
  }, [initialBulkSourceTagId]);

  const folderTagIds = useMemo(() => buildFolderTagIds(flatTags), [flatTags]);
  const folderTags = useMemo(
    () =>
      flatTags
        .filter((t) => folderTagIds.has(t.id))
        .sort((a, b) => a.fullPath.localeCompare(b.fullPath, 'ko')),
    [flatTags, folderTagIds],
  );
  const topicOnlyTags = useMemo(
    () =>
      flatTags
        .filter((t) => !folderTagIds.has(t.id))
        .sort((a, b) => a.fullPath.localeCompare(b.fullPath, 'ko')),
    [flatTags, folderTagIds],
  );
  const registeredFolderCount = useMemo(
    () => folderTags.filter((t) => Boolean(t.isRegistered) || t.isManual).length,
    [folderTags],
  );
  const autoFolderCount = folderTags.length - registeredFolderCount;

  const selectedSourceCount = useMemo(() => {
    if (!bulkSource) return null;
    if (bulkSource === '__uncategorized__') return uncategorizedCount;
    const tag = flatTags.find((t) => t.id === bulkSource);
    if (!tag) return null;
    return bulkIncludeDesc ? (tag.memoCount ?? 0) : (tag.directMemoCount ?? 0);
  }, [bulkSource, bulkIncludeDesc, flatTags, uncategorizedCount]);

  const handleRegisterPresets = async (e: React.FormEvent) => {
    e.preventDefault();
    const { validPaths, errors } = parseBatchTagPaths(presetInput);
    if (errors.length > 0) {
      setPresetError(`"${errors[0]!.input}": ${errors[0]!.error}`);
      return;
    }
    if (validPaths.length === 0) {
      setPresetError('등록할 계층형 해시태그를 하나 이상 입력해 주세요.');
      return;
    }
    setPresetError(null);
    setPresetBusy(true);
    try {
      const res = await api.registerTagPresets(validPaths.map((p) => p.displayPath));
      setPresetInput('');
      onDataChanged();
      onNotify(`폴더 구조 ${res.registeredCount}개를 등록했습니다.`);
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : '폴더 구조 등록에 실패했습니다.');
    } finally {
      setPresetBusy(false);
    }
  };

  const handlePromoteToPreset = async (tag: TagRecord) => {
    setPresetBusy(true);
    try {
      await api.registerTagPresets([tag.fullPath]);
      onDataChanged();
      onNotify(`"#${tag.fullPath}" 폴더 구조를 사전 등록했습니다.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '폴더 구조 등록 실패', true);
    } finally {
      setPresetBusy(false);
    }
  };

  const handleUnregisterPreset = async (tag: TagRecord) => {
    const hasMemos = (tag.memoCount ?? 0) > 0;
    const confirmMsg = hasMemos
      ? `"#${tag.fullPath}"(하위 포함)의 사전 등록을 해제할까요?\n현재 연결된 메모(${tag.memoCount}건)가 있는 동안은 폴더가 유지되며, 이후 해당 메모가 모두 삭제되거나 다른 폴더로 변경되면 폴더가 자동으로 정리됩니다.`
      : `"#${tag.fullPath}"(하위 포함) 사전 등록을 해제하고 빈 폴더 구조를 삭제할까요?`;
    if (!window.confirm(confirmMsg)) return;
    setPresetBusy(true);
    try {
      const res = await api.unregisterTagPreset(tag.id, true);
      if (bulkSource === tag.id && res.deletedEmptyCount > 0) {
        setBulkSource('');
      }
      onDataChanged();
      onNotify(
        res.deletedEmptyCount > 0
          ? `사전 등록을 해제하고 빈 폴더 ${res.deletedEmptyCount}개를 정리했습니다.`
          : '사전 등록을 해제했습니다. (메모 삭제 시 자동 정리됩니다)',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '사전 등록 해제 실패', true);
    } finally {
      setPresetBusy(false);
    }
  };

  const handleBulkFolderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bulkSource) {
      setBulkError('변경할 원본 폴더(또는 미분류 메모)를 선택해 주세요.');
      return;
    }
    if (!bulkTarget) {
      setBulkError('변경할 대상 폴더를 선택해 주세요.');
      return;
    }
    if (bulkTarget === '__custom_path__') {
      const parsed = parseTagPath(bulkCustomPath);
      if (!parsed.valid) {
        setBulkError(parsed.error ?? '유효한 계층형 해시태그 경로를 입력해 주세요.');
        return;
      }
    }
    if (bulkSource === bulkTarget && !bulkIncludeDesc) {
      setBulkError('변경 전 폴더와 변경 후 폴더가 같습니다.');
      return;
    }
    setBulkError(null);
    setBulkBusy(true);
    try {
      const source =
        bulkSource === '__uncategorized__'
          ? ({ type: 'uncategorized' } as const)
          : ({ type: 'tag', tagId: bulkSource, includeDescendants: bulkIncludeDesc } as const);
      const target =
        bulkTarget === '__none__'
          ? ({ type: 'none' } as const)
          : bulkTarget === '__custom_path__'
            ? ({
                type: 'path',
                tagPath: bulkCustomPath.trim(),
                registerPreset: bulkRegisterPreset,
              } as const)
            : ({ type: 'tag', tagId: bulkTarget } as const);

      const res = await api.bulkChangeMemoFolders({ source, target });
      setBulkCustomPath('');
      onDataChanged();
      const autoCleanNote =
        res.deletedAutoFolderCount > 0 ? ` (미등록 빈 폴더 ${res.deletedAutoFolderCount}개 자동 삭제됨)` : '';
      onNotify(`메모 ${res.affected}건의 폴더를 일괄 변경했습니다.${autoCleanNote}`);
    } catch (err) {
      setBulkError(err instanceof Error ? err.message : '메모 폴더 일괄 변경에 실패했습니다.');
    } finally {
      setBulkBusy(false);
    }
  };

  useEffect(() => {
    api
      .nuniStatus()
      .then(setNuniStatus)
      .catch(() => setNuniStatus(null));
  }, [user.id]);

  const handleNuniLink = async () => {
    setNuniBusy(true);
    try {
      const { url } = await api.nuniLinkStart();
      window.location.assign(url);
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '카카오 계정 연결을 시작하지 못했어요.', true);
      setNuniBusy(false);
    }
  };

  const handleNuniUnlink = async () => {
    if (!window.confirm('카카오 계정 연결을 해제할까요?\n해제하면 카카오로는 이 계정에 로그인할 수 없어요. (아이디·비밀번호 로그인은 그대로)')) return;
    setNuniBusy(true);
    try {
      await api.nuniUnlink();
      setNuniStatus(await api.nuniStatus());
      onNotify('카카오 계정 연결을 해제했어요.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : '연결 해제에 실패했어요.', true);
    } finally {
      setNuniBusy(false);
    }
  };

  // Files state
  const [fileKind, setFileKind] = useState<'all' | 'image' | 'file' | 'orphan'>('all');
  const [files, setFiles] = useState<AttachmentDTO[]>([]);
  const [filesTotalBytes, setFilesTotalBytes] = useState(0);

  // Tokens state
  const [tokens, setTokens] = useState<ApiTokenDTO[]>([]);
  const [newTokenName, setNewTokenName] = useState('');
  const [createdRawToken, setCreatedRawToken] = useState<string | null>(null);

  // Transfer state
  const [exportFormat, setExportFormat] = useState<'zip_v2' | 'html' | 'txt' | 'markdown' | 'json'>('zip_v2');
  const [exportScope, setExportScope] = useState<'all' | 'tag'>('all');
  const [exportTagId, setExportTagId] = useState('');
  const [exportIncludeDesc, setExportIncludeDesc] = useState(true);
  const [exportIncludeAtt, setExportIncludeAtt] = useState(true);
  const [exportOnlyChanged, setExportOnlyChanged] = useState(false);
  const [exportPreview, setExportPreview] = useState<Record<string, unknown> | null>(null);
  const [exportBusy, setExportBusy] = useState(false);

  const [importPreview, setImportPreview] = useState<Record<string, unknown> | null>(null);
  const [importDecisions, setImportDecisions] = useState<Record<string, string>>({});
  const [importBusy, setImportBusy] = useState(false);

  useEffect(() => {
    // Export, import and folder changes here work on what the server has
    void flushSaves().then(() => listUserDrafts(user.id)).then((d) => setDraftCount(d.length));
  }, [user.id]);

  const loadFiles = async (kind = fileKind) => {
    try {
      const res = await api.listAttachments(kind);
      setFiles(res.items);
      setFilesTotalBytes(res.totalBytes);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '파일 목록 조회 실패', true);
    }
  };

  const loadTokens = async () => {
    try {
      const res = await api.listTokens();
      setTokens(res.items);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '토큰 조회 실패', true);
    }
  };

  useEffect(() => {
    if (tab === 'files') void loadFiles();
    if (tab === 'integrations') void loadTokens();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, fileKind]);

  const updateSetting = async (patch: Partial<UserSettingsDTO>) => {
    try {
      const updated = await api.updateSettings(patch);
      onSettingsUpdated(updated);
      onNotify('설정이 저장되었습니다.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '설정 저장 실패', true);
    }
  };

  const handleLogout = async () => {
    await flushSaves();
    const drafts = await listUserDrafts(user.id);
    if (drafts.length > 0) {
      const shouldClear = window.confirm(
        `이 브라우저에 저장되지 않은 임시 초안 ${drafts.length}건이 있습니다.\n로그아웃하면서 임시 초안을 삭제할까요? (공용 기기에서는 삭제를 권장합니다.)`,
      );
      if (shouldClear) {
        await clearUserDrafts(user.id);
      }
    }
    const res = await api.logout();
    releaseAllSavers();
    onLoggedOut();
    // 카카오(누니 ID)로 들어온 경우 누니 ID 로그아웃까지 마친 뒤 돌아온다
    if (res?.redirectUrl) window.location.assign(res.redirectUrl);
  };

  const [allowTagsRead, setAllowTagsRead] = useState(true);

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTokenName.trim()) return;
    const scopes = allowTagsRead ? ['ingest:write', 'tags:read'] : ['ingest:write'];
    try {
      const res = await api.createToken(newTokenName.trim(), scopes);
      setCreatedRawToken(res.token);
      setNewTokenName('');
      await loadTokens();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '토큰 발급 실패', true);
    }
  };

  const buildExportBody = () => ({
    format: exportFormat,
    scope: exportScope,
    tagId: exportScope === 'tag' ? exportTagId || undefined : undefined,
    includeDescendants: exportIncludeDesc,
    includeAttachments: exportIncludeAtt,
    onlyChangedSinceLast: exportOnlyChanged,
  });

  const handleExportPreview = async () => {
    setExportBusy(true);
    try {
      const prev = await api.exportPreview(buildExportBody());
      setExportPreview(prev);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '내보내기 미리보기 실패', true);
    } finally {
      setExportBusy(false);
    }
  };

  const handleExportDownload = async () => {
    setExportBusy(true);
    try {
      const { blob, filename } = await api.downloadExport(buildExportBody());
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify(`내보내기 완료: ${filename}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '내보내기 실패', true);
    } finally {
      setExportBusy(false);
    }
  };

  const handleImportFile = async (file: File) => {
    setImportBusy(true);
    setImportPreview(null);
    setImportDecisions({});
    try {
      const res = await api.importPreview(file);
      setImportPreview(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '가져오기 검증 실패', true);
    } finally {
      setImportBusy(false);
    }
  };

  const handleImportConfirm = async () => {
    const jobId = importPreview?.jobId as string | undefined;
    if (!jobId) return;
    setImportBusy(true);
    try {
      const res = await api.importConfirm(jobId, importDecisions);
      const sum = res.summary as Record<string, number> | undefined;
      onNotify(
        `가져오기 완료 — 추가 ${sum?.created ?? 0}, 갱신 ${sum?.updated ?? 0}, 건너뜀 ${sum?.skipped ?? 0}, 충돌복사 ${sum?.keptBoth ?? 0}`,
      );
      setImportPreview(null);
      onDataChanged();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '가져오기 확정 실패', true);
    } finally {
      setImportBusy(false);
    }
  };

  const importItems = (importPreview?.items as Array<Record<string, unknown>> | undefined) ?? [];

  return (
    <div className="moa-modal-backdrop" role="dialog" aria-modal="true" aria-label="설정 및 관리" onClick={onClose}>
      <div className="moa-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="moa-modal-head">
          <h2>설정 및 관리</h2>
          <button type="button" className="moa-icon-btn" onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>

        <div className="moa-modal-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'general'} className={tab === 'general' ? 'active' : ''} onClick={() => setTab('general')}>일반</button>
          <button type="button" role="tab" aria-selected={tab === 'folders'} className={tab === 'folders' ? 'active' : ''} onClick={() => setTab('folders')}><FolderTree size={14} aria-hidden="true" /> 폴더 구조</button>
          <button type="button" role="tab" aria-selected={tab === 'files'} className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}><Paperclip size={14} aria-hidden="true" /> 파일 관리</button>
          <button type="button" role="tab" aria-selected={tab === 'transfer'} className={tab === 'transfer' ? 'active' : ''} onClick={() => setTab('transfer')}><RefreshCw size={14} aria-hidden="true" /> 가져오기/내보내기</button>
          <button type="button" role="tab" aria-selected={tab === 'integrations'} className={tab === 'integrations' ? 'active' : ''} onClick={() => setTab('integrations')}><Key size={14} aria-hidden="true" /> 외부 연동</button>
        </div>

        <div className="moa-modal-body">
          {tab === 'general' && (
            <div className="moa-settings-stack">
              <section className="moa-settings-section">
                <h3>계정</h3>
                <p className="moa-muted">
                  <strong>{user.displayName || user.username}</strong> (@{user.username}) · 인증: {user.authProvider} · 저장소: {capabilities.storageBackend}
                </p>
                <div className="moa-row-gap">
                  <button type="button" className="moa-btn-danger-sm" onClick={() => void handleLogout()}>
                    <LogOut size={14} /> 로그아웃
                  </button>
                  {draftCount > 0 && (
                    <button
                      type="button"
                      className="moa-btn-secondary-sm"
                      onClick={async () => {
                        await clearUserDrafts(user.id);
                        setDraftCount(0);
                        onNotify('임시 초안을 정리했습니다.');
                      }}
                    >
                      임시 초안 {draftCount}건 비우기
                    </button>
                  )}
                </div>
              </section>

              {nuniStatus && (nuniStatus.available || nuniStatus.linked) && (
                <section className="moa-settings-section">
                  <h3>카카오 계정 (누니 ID)</h3>
                  {nuniStatus.linked ? (
                    <>
                      <p className="moa-muted">
                        카카오 계정이 연결되어 있어요{nuniStatus.nickname ? ` (${nuniStatus.nickname})` : ''}. 카카오로 로그인하면 이 계정으로 들어와요.
                        {nuniStatus.linkedAt ? ` · 연결일 ${new Date(nuniStatus.linkedAt).toLocaleDateString('ko-KR')}` : ''}
                      </p>
                      {nuniStatus.hasPassword ? (
                        <div className="moa-row-gap">
                          <button type="button" className="moa-btn-secondary-sm" disabled={nuniBusy} onClick={() => void handleNuniUnlink()}>
                            카카오 연결 해제
                          </button>
                        </div>
                      ) : (
                        <p className="moa-muted">카카오로 만든 계정이라 연결을 해제할 수 없어요.</p>
                      )}
                    </>
                  ) : (
                    <>
                      <p className="moa-muted">카카오 계정을 연결하면 다음부터 카카오로 바로 로그인할 수 있어요.</p>
                      <div className="moa-row-gap">
                        <button type="button" className="moa-btn-kakao moa-btn-kakao-sm" disabled={nuniBusy} onClick={() => void handleNuniLink()}>
                          <KakaoSymbol size={15} />
                          <span>카카오 계정 연결</span>
                        </button>
                      </div>
                    </>
                  )}
                </section>
              )}

              <section className="moa-settings-section">
                <h3>화면 및 공유 수신</h3>
                <label className="moa-setting-row">
                  <span>PWA 공유 수신 동작</span>
                  <select value={settings.shareMode} onChange={(e) => void updateSetting({ shareMode: e.target.value as 'instant' | 'confirm' })}>
                    <option value="instant">바로 저장 (기본)</option>
                    <option value="confirm">확인 후 저장</option>
                  </select>
                </label>
                <label className="moa-setting-row">
                  <span>기본 목록 보기</span>
                  <select value={settings.defaultView} onChange={(e) => void updateSetting({ defaultView: e.target.value as 'list' | 'card' | 'gallery' })}>
                    <option value="list">리스트</option>
                    <option value="card">카드</option>
                    <option value="gallery">갤러리</option>
                  </select>
                </label>
                <label className="moa-setting-row">
                  <span>기본 정렬</span>
                  <select value={settings.defaultSort} onChange={(e) => void updateSetting({ defaultSort: e.target.value as UserSettingsDTO['defaultSort'] })}>
                    <option value="updated_desc">최근 수정순</option>
                    <option value="created_desc">최근 작성순</option>
                    <option value="title_asc">제목순</option>
                  </select>
                </label>
              </section>

              <section className="moa-settings-section">
                <h3>OCR / AI (선택 기능)</h3>
                <p className="moa-muted">
                  기본값은 꺼짐입니다. 서버에 제공자가 설정되지 않으면 외부로 어떠한 자료도 전송되지 않습니다.
                </p>
                {capabilities.ocrAvailable ? (
                  <label className="moa-inline-check">
                    <input
                      type="checkbox"
                      checked={settings.ocrEnabled}
                      onChange={(e) => void updateSetting({ ocrEnabled: e.target.checked })}
                    />
                    <span>OCR 텍스트 추출 사용 ({capabilities.ocrProvider})</span>
                  </label>
                ) : (
                  <p className="moa-muted">OCR 제공자: <strong>미설정</strong></p>
                )}
                {capabilities.aiAvailable ? (
                  <label className="moa-inline-check">
                    <input
                      type="checkbox"
                      checked={settings.aiEnabled && settings.externalAiConsent}
                      onChange={(e) => void updateSetting({ aiEnabled: e.target.checked, externalAiConsent: e.target.checked })}
                    />
                    <span>AI 정리·요약 사용 동의: 고른 메모의 글이 오픈클로를 거쳐 외부 AI로 전송됩니다</span>
                  </label>
                ) : (
                  <p className="moa-muted">AI 제공자: <strong>미설정</strong></p>
                )}
              </section>
            </div>
          )}

          {tab === 'folders' && (
            <div className="moa-settings-stack">
              <section className="moa-settings-section">
                <h3 id={`${formIdPrefix}-preset-heading`}>
                  <FolderTree size={15} aria-hidden="true" /> 계층형 해시태그 폴더 사전 등록
                </h3>
                <p id={`${formIdPrefix}-preset-hint`} className="moa-muted">
                  자주 쓰는 계층형 해시태그를 미리 등록해 두면 메모가 0건이어도 폴더 구조가 미리 생성되어 유지됩니다.
                  사전 등록되지 않은 계층형 해시태그는 메모 저장 시 자동 생성되며, 해당 메모가 모두 삭제(또는 다른 폴더로 변경)되면 자동으로 삭제됩니다.
                </p>

                <form
                  className="moa-preset-form"
                  aria-labelledby={`${formIdPrefix}-preset-heading`}
                  onSubmit={(e) => void handleRegisterPresets(e)}
                >
                  <div className="moa-field">
                    <label htmlFor={`${formIdPrefix}-preset-input`}>
                      등록할 계층형 해시태그 경로 (줄바꿈 또는 쉼표로 여러 개 입력 가능, 최대 8단계)
                    </label>
                    <textarea
                      id={`${formIdPrefix}-preset-input`}
                      name="presetPaths"
                      rows={3}
                      className="moa-textarea"
                      value={presetInput}
                      aria-describedby={`${formIdPrefix}-preset-hint`}
                      aria-invalid={presetError ? 'true' : undefined}
                      placeholder={'예:\n#업무/기획\n#업무/회의록\n#생활/부동산/201호'}
                      onChange={(e) => {
                        setPresetInput(e.target.value);
                        if (presetError) setPresetError(null);
                      }}
                    />
                  </div>
                  {presetError && (
                    <div className="moa-alert-error" role="alert">
                      {presetError}
                    </div>
                  )}
                  <div className="moa-row-gap">
                    <button type="submit" className="moa-btn-primary" disabled={presetBusy}>
                      <Plus size={15} aria-hidden="true" /> 폴더 구조 등록
                    </button>
                  </div>
                </form>

                <div className="moa-preset-summary">
                  <span>
                    현재 폴더 <strong>{folderTags.length}</strong>개 (사전 등록 구조 <strong>{registeredFolderCount}</strong>개 · 임시 자동 생성 <strong>{autoFolderCount}</strong>개)
                  </span>
                </div>

                {folderTags.length === 0 ? (
                  <p className="moa-muted">아직 생성된 폴더가 없습니다. 위 입력창에 계층형 해시태그를 등록해 보세요.</p>
                ) : (
                  <ul className="moa-preset-list" aria-label="현재 폴더 구조 목록">
                    {folderTags.map((t) => {
                      const isRegistered = Boolean(t.isRegistered) || t.isManual;
                      return (
                        <li key={t.id} className="moa-preset-item">
                          <div className="moa-preset-item-info">
                            <code className="moa-preset-path">#{t.fullPath}</code>
                            {t.isManual ? (
                              <span className="moa-folder-badge registered">사전 등록</span>
                            ) : isRegistered ? (
                              <span className="moa-folder-badge ancestor">상위 구조</span>
                            ) : (
                              <span className="moa-folder-badge auto">임시 생성 (메모 삭제 시 자동 삭제)</span>
                            )}
                            <span className="moa-muted">· 메모 {t.memoCount ?? 0}건</span>
                          </div>
                          <div className="moa-row-gap">
                            {!t.isManual && (
                              <button
                                type="button"
                                className="moa-btn-secondary-sm"
                                disabled={presetBusy}
                                aria-label={`#${t.fullPath} 사전 등록`}
                                onClick={() => void handlePromoteToPreset(t)}
                              >
                                사전 등록
                              </button>
                            )}
                            {(t.memoCount ?? 0) > 0 && (
                              <button
                                type="button"
                                className="moa-btn-secondary-sm"
                                aria-label={`#${t.fullPath} 메모 폴더 일괄 변경`}
                                onClick={() => {
                                  setBulkSource(t.id);
                                  setBulkError(null);
                                  bulkTargetRef.current?.focus();
                                }}
                              >
                                메모 이동
                              </button>
                            )}
                            {isRegistered && (
                              <button
                                type="button"
                                className="moa-btn-danger-sm"
                                disabled={presetBusy}
                                aria-label={`#${t.fullPath} 사전 등록 해제`}
                                onClick={() => void handleUnregisterPreset(t)}
                              >
                                {(t.memoCount ?? 0) === 0 ? '등록 해제·삭제' : '등록 해제'}
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="moa-settings-section">
                <h3 id={`${formIdPrefix}-bulk-heading`}>
                  <ArrowRightLeft size={15} aria-hidden="true" /> 메모 폴더 일괄 변경
                </h3>
                <p className="moa-muted">
                  특정 폴더(또는 미분류)에 속한 모든 메모의 폴더를 다른 폴더로 한 번에 변경하거나 해제합니다. 본문 내 해시태그 표시도 함께 갱신되며, 비게 된 미등록 폴더는 자동으로 삭제됩니다.
                </p>

                <form
                  className="moa-preset-form"
                  aria-labelledby={`${formIdPrefix}-bulk-heading`}
                  onSubmit={(e) => void handleBulkFolderSubmit(e)}
                >
                  <div className="moa-grid-2">
                    <div className="moa-field">
                      <label htmlFor={`${formIdPrefix}-bulk-source`}>변경 전 폴더 (원본)</label>
                      <select
                        id={`${formIdPrefix}-bulk-source`}
                        name="bulkSource"
                        value={bulkSource}
                        onChange={(e) => {
                          setBulkSource(e.target.value);
                          if (bulkError) setBulkError(null);
                        }}
                      >
                        <option value="">원본 선택…</option>
                        <option value="__uncategorized__">미분류 메모 전체 ({uncategorizedCount}건)</option>
                        {folderTags.map((t) => (
                          <option key={t.id} value={t.id}>
                            #{t.fullPath} ({t.memoCount ?? 0}건)
                          </option>
                        ))}
                        {topicOnlyTags.map((t) => (
                          <option key={t.id} value={t.id}>
                            #{t.fullPath} [단일 태그] ({t.memoCount ?? 0}건)
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="moa-field">
                      <label htmlFor={`${formIdPrefix}-bulk-target`}>변경 후 폴더 (대상)</label>
                      <select
                        ref={bulkTargetRef}
                        id={`${formIdPrefix}-bulk-target`}
                        name="bulkTarget"
                        value={bulkTarget}
                        onChange={(e) => {
                          setBulkTarget(e.target.value);
                          if (bulkError) setBulkError(null);
                        }}
                      >
                        <option value="">대상 폴더 선택…</option>
                        {folderTags.map((t) => (
                          <option key={t.id} value={t.id}>
                            #{t.fullPath}
                          </option>
                        ))}
                        <option value="__custom_path__">+ 새 계층형 해시태그 경로 직접 입력…</option>
                        {bulkSource !== '__uncategorized__' && (
                          <option value="__none__">폴더 해제 (미분류로 변경)</option>
                        )}
                      </select>
                    </div>
                  </div>

                  {bulkSource && bulkSource !== '__uncategorized__' && (
                    <div className="moa-inline-check">
                      <input
                        id={`${formIdPrefix}-bulk-inc-desc`}
                        type="checkbox"
                        checked={bulkIncludeDesc}
                        onChange={(e) => setBulkIncludeDesc(e.target.checked)}
                      />
                      <label htmlFor={`${formIdPrefix}-bulk-inc-desc`}>
                        하위 폴더에 속한 메모도 모두 포함하여 변경
                      </label>
                    </div>
                  )}

                  {bulkTarget === '__custom_path__' && (
                    <div className="moa-preset-subbox">
                      <div className="moa-field">
                        <label htmlFor={`${formIdPrefix}-bulk-custom-path`}>새 계층형 해시태그 경로</label>
                        <input
                          id={`${formIdPrefix}-bulk-custom-path`}
                          name="bulkCustomPath"
                          type="text"
                          value={bulkCustomPath}
                          placeholder="예: #업무/신규프로젝트"
                          onChange={(e) => {
                            setBulkCustomPath(e.target.value);
                            if (bulkError) setBulkError(null);
                          }}
                        />
                      </div>
                      <div className="moa-inline-check">
                        <input
                          id={`${formIdPrefix}-bulk-reg-preset`}
                          type="checkbox"
                          checked={bulkRegisterPreset}
                          onChange={(e) => setBulkRegisterPreset(e.target.checked)}
                        />
                        <label htmlFor={`${formIdPrefix}-bulk-reg-preset`}>
                          이 경로를 사전 등록 폴더 구조에도 함께 등록 (메모가 없어도 유지)
                        </label>
                      </div>
                    </div>
                  )}

                  {bulkError && (
                    <div className="moa-alert-error" role="alert">
                      {bulkError}
                    </div>
                  )}

                  <div className="moa-row-between">
                    <span className="moa-muted">
                      {selectedSourceCount !== null
                        ? `대상 메모: 약 ${selectedSourceCount}건`
                        : '원본과 변경할 대상 폴더를 선택하세요.'}
                    </span>
                    <button type="submit" className="moa-btn-primary" disabled={bulkBusy}>
                      <ArrowRightLeft size={15} aria-hidden="true" /> 메모 폴더 일괄 변경
                    </button>
                  </div>
                </form>
              </section>
            </div>
          )}

          {tab === 'files' && (
            <div className="moa-settings-stack">
              <div className="moa-row-between">
                <div className="moa-filter-chips">
                  {(['all', 'image', 'file', 'orphan'] as const).map((k) => (
                    <button key={k} type="button" className={fileKind === k ? 'active' : ''} onClick={() => setFileKind(k)}>
                      {k === 'all' ? '전체' : k === 'image' ? '이미지' : k === 'file' ? '문서/기타' : '미연결'}
                    </button>
                  ))}
                </div>
                <span className="moa-muted">{files.length}개 · {formatBytes(filesTotalBytes)}</span>
              </div>

              <div className="moa-file-table-wrap">
                {files.length === 0 ? (
                  <p className="moa-muted">표시할 파일이 없습니다.</p>
                ) : (
                  <table className="moa-file-table">
                    <thead>
                      <tr>
                        <th>파일명</th>
                        <th>크기</th>
                        <th>연결 메모</th>
                        <th>작업</th>
                      </tr>
                    </thead>
                    <tbody>
                      {files.map((f) => (
                        <tr key={f.id}>
                          <td className="moa-truncate">{f.originalFilename}</td>
                          <td>{formatBytes(f.sizeBytes)}</td>
                          <td>{f.memoCount ?? 0}</td>
                          <td className="moa-row-gap">
                            <a href={`${f.url}?download=true`} download={f.originalFilename} aria-label="다운로드"><Download size={14} /></a>
                            <button
                              type="button"
                              aria-label="파일 영구 삭제"
                              className="moa-icon-btn danger"
                              onClick={async () => {
                                if (!window.confirm(`"${f.originalFilename}" 파일을 서버에서 영구 삭제할까요?`)) return;
                                await api.deleteAttachment(f.id);
                                await loadFiles();
                                onNotify('파일을 삭제했습니다.');
                              }}
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {tab === 'transfer' && (
            <div className="moa-settings-stack">
              <section className="moa-settings-section">
                <h3><Download size={15} /> 내보내기 (수동 파일 교환)</h3>
                <p className="moa-muted">망분리 환경 반출 시 웹 내보내기는 회사의 반출 승인을 대신하지 않습니다. 미리보기로 제외/경고 항목을 확인하세요.</p>
                <div className="moa-grid-2">
                  <label className="moa-field">
                    <span>형식</span>
                    <select value={exportFormat} onChange={(e) => setExportFormat(e.target.value as typeof exportFormat)}>
                      <option value="zip_v2">ZIP v2 (nuni-moa-package-v2 표준)</option>
                      <option value="html">HTML 묶음</option>
                      <option value="markdown">Markdown (교환용)</option>
                      <option value="txt">TXT 일반 텍스트</option>
                      <option value="json">JSON 규격</option>
                    </select>
                  </label>
                  <label className="moa-field">
                    <span>범위</span>
                    <select value={exportScope} onChange={(e) => setExportScope(e.target.value as 'all' | 'tag')}>
                      <option value="all">전체 메모</option>
                      <option value="tag">특정 폴더</option>
                    </select>
                  </label>
                </div>
                {exportScope === 'tag' && (
                  <label className="moa-field">
                    <span>폴더 선택</span>
                    <select value={exportTagId} onChange={(e) => setExportTagId(e.target.value)}>
                      <option value="">선택하세요…</option>
                      {flatTags.map((t) => (
                        <option key={t.id} value={t.id}>#{t.fullPath}</option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="moa-row-gap">
                  <label className="moa-inline-check">
                    <input type="checkbox" checked={exportIncludeDesc} onChange={(e) => setExportIncludeDesc(e.target.checked)} />
                    <span>하위 폴더 포함</span>
                  </label>
                  <label className="moa-inline-check">
                    <input type="checkbox" checked={exportIncludeAtt} onChange={(e) => setExportIncludeAtt(e.target.checked)} />
                    <span>첨부/이미지 포함</span>
                  </label>
                  <label className="moa-inline-check">
                    <input type="checkbox" checked={exportOnlyChanged} onChange={(e) => setExportOnlyChanged(e.target.checked)} />
                    <span>마지막 성공 내보내기 이후 변경분만</span>
                  </label>
                </div>
                <div className="moa-row-gap">
                  <button type="button" className="moa-btn-secondary" disabled={exportBusy} onClick={() => void handleExportPreview()}>미리보기</button>
                  <button type="button" className="moa-btn-primary" disabled={exportBusy} onClick={() => void handleExportDownload()}>다운로드</button>
                </div>
                {exportPreview && (
                  <div className="moa-preview-box">
                    <p>
                      메모 <strong>{String(exportPreview.memoCount ?? 0)}</strong>건 ·
                      태그 <strong>{String(exportPreview.tagCount ?? 0)}</strong>개 ·
                      첨부 <strong>{String(exportPreview.attachmentCount ?? 0)}</strong>건 ·
                      예상 크기 <strong>{formatBytes(Number(exportPreview.totalBytes ?? 0))}</strong>
                      {Boolean(exportPreview.isPartial) && ' (부분 내보내기)'}
                    </p>
                    {Array.isArray(exportPreview.warnings) && exportPreview.warnings.length > 0 && (
                      <ul className="moa-warning-list">
                        {(exportPreview.warnings as string[]).map((w, i) => <li key={i}>{w}</li>)}
                      </ul>
                    )}
                  </div>
                )}
              </section>

              <section className="moa-settings-section">
                <h3><Upload size={15} /> 가져오기 (검증 후 확정)</h3>
                <p className="moa-muted">ZIP v2, HTML, TXT, Markdown, JSON 파일을 지원합니다. 검증 및 미리보기 후 확정할 때만 저장됩니다.</p>
                <input
                  type="file"
                  accept=".zip,.html,.htm,.txt,.md,.json"
                  disabled={importBusy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void handleImportFile(f);
                  }}
                />
                {importPreview && (
                  <div className="moa-preview-box">
                    <p>
                      형식: <strong>{String(importPreview.format)}</strong> · 항목 <strong>{importItems.length}</strong>건
                    </p>
                    {importItems.length > 0 && (
                      <div className="moa-import-list">
                        {importItems.map((it) => {
                          const key = String(it.sourceMemoId ?? it.index);
                          const status = String(it.status);
                          return (
                            <div key={key} className="moa-import-row">
                              <div>
                                <strong>{String(it.title || '(제목 없음)')}</strong>
                                <span className={`moa-status-badge ${status}`}>
                                  {status === 'new' ? '신규' : status === 'unchanged' ? '변경 없음' : status === 'server_only' ? '서버 최신' : status === 'update' ? '외부 갱신' : '충돌'}
                                </span>
                              </div>
                              {(status === 'conflict' || status === 'update') && (
                                <select
                                  value={importDecisions[key] ?? (status === 'conflict' ? 'keep_server' : 'replace')}
                                  onChange={(e) => setImportDecisions((d) => ({ ...d, [key]: e.target.value }))}
                                >
                                  <option value="keep_server">기존 유지 (원본 보존)</option>
                                  <option value="replace">확인 후 교체</option>
                                  <option value="keep_both">둘 다 보관</option>
                                  <option value="skip">건너뛰기</option>
                                </select>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <div className="moa-row-gap">
                      <button type="button" className="moa-btn-primary" disabled={importBusy} onClick={() => void handleImportConfirm()}>
                        가져오기 확정
                      </button>
                      <button type="button" className="moa-btn-secondary" onClick={() => setImportPreview(null)}>취소</button>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === 'integrations' && (
            <div className="moa-settings-stack">
              {capabilities.portalAvailable && <PortalConnection onNotify={onNotify} />}
              <section className="moa-settings-section">
                <h3>외부 수집 API 토큰 (Telegram · OpenClaw 등)</h3>
                <p className="moa-muted">
                  토큰은 해시로만 저장되며 발급 시 한 번만 표시됩니다. 봇이 기존 폴더 체계 안에서 분류하려면 <code>tags:read</code> 권한을 함께 부여하세요.
                </p>
                <form className="moa-row-gap" onSubmit={handleCreateToken}>
                  <input
                    type="text"
                    value={newTokenName}
                    onChange={(e) => setNewTokenName(e.target.value)}
                    placeholder="토큰 이름 (예: Telegram 봇)"
                  />
                  <label className="moa-inline-check">
                    <input
                      type="checkbox"
                      checked={allowTagsRead}
                      onChange={(e) => setAllowTagsRead(e.target.checked)}
                    />
                    <span>분류 체계 조회 (<code>tags:read</code>)</span>
                  </label>
                  <button type="submit" className="moa-btn-primary">발급</button>
                </form>

                {createdRawToken && (
                  <div className="moa-banner-info">
                    <code>{createdRawToken}</code>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(createdRawToken).catch(() => {});
                        onNotify('토큰을 복사했습니다.');
                      }}
                    >
                      <Copy size={14} /> 복사
                    </button>
                  </div>
                )}

                <ul className="moa-token-list">
                  {tokens.map((t) => (
                    <li key={t.id} className={t.revokedAt ? 'revoked' : ''}>
                      <div>
                        <strong>{t.name}</strong> (<code>{t.tokenPrefix}…</code>)
                        <span className="moa-muted"> · {t.scopes.join(', ')} · {t.revokedAt ? '폐기됨' : '활성'}</span>
                      </div>
                      {!t.revokedAt && (
                        <button
                          type="button"
                          className="moa-btn-danger-sm"
                          onClick={async () => {
                            await api.revokeToken(t.id);
                            await loadTokens();
                            onNotify('토큰을 폐기했습니다.');
                          }}
                        >
                          폐기
                        </button>
                      )}
                    </li>
                  ))}
                </ul>

                <pre className="moa-code-sample">{`# 1) 기존 폴더/태그 체계 조회 (ETag 캐시 지원)
curl -H "Authorization: Bearer <TOKEN>" \\
  "${window.location.origin}/api/v1/tags/taxonomy"

# 2) 기존 폴더 안에서만 분류하여 수집 (없으면 fallback_tag 또는 미분류)
curl -X POST "${window.location.origin}/api/v1/ingest" \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"제목","text":"새 메모 내용","tags":["자료/웃긴이야기/생활"],"tag_policy":"existing_or_inbox","fallback_tag":"수집/텔레그램","source":"telegram","external_event_id":"msg-123"}'`}</pre>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
