import React, { useEffect, useState } from 'react';
import {
  Copy,
  Download,
  Key,
  LogOut,
  Paperclip,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ApiTokenDTO,
  AttachmentDTO,
  CapabilitiesDTO,
  TagRecord,
  UserDTO,
  UserSettingsDTO,
  NuniLinkStatusDTO,
} from '@nuni-moa/core';
import { api, ApiError } from '../lib/api';
import { KakaoSymbol } from './LoginView';
import { clearUserDrafts, listUserDrafts } from '../lib/drafts';
import { formatBytes } from '../lib/highlight';

type Tab = 'general' | 'files' | 'transfer' | 'integrations';

interface SettingsModalProps {
  user: UserDTO;
  capabilities: CapabilitiesDTO;
  settings: UserSettingsDTO;
  flatTags: TagRecord[];
  initialTab?: Tab;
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
  initialTab = 'general',
  onClose,
  onSettingsUpdated,
  onLoggedOut,
  onDataChanged,
  onNotify,
}: SettingsModalProps) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [draftCount, setDraftCount] = useState(0);
  const [nuniStatus, setNuniStatus] = useState<NuniLinkStatusDTO | null>(null);
  const [nuniBusy, setNuniBusy] = useState(false);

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
    listUserDrafts(user.id).then((d) => setDraftCount(d.length));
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
          <button type="button" role="tab" aria-selected={tab === 'files'} className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}><Paperclip size={14} /> 파일 관리</button>
          <button type="button" role="tab" aria-selected={tab === 'transfer'} className={tab === 'transfer' ? 'active' : ''} onClick={() => setTab('transfer')}><RefreshCw size={14} /> 가져오기/내보내기</button>
          <button type="button" role="tab" aria-selected={tab === 'integrations'} className={tab === 'integrations' ? 'active' : ''} onClick={() => setTab('integrations')}><Key size={14} /> 외부 연동</button>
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
                    <span>AI 요청 기능 사용 동의 ({capabilities.aiProvider})</span>
                  </label>
                ) : (
                  <p className="moa-muted">AI 제공자: <strong>미설정</strong></p>
                )}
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
