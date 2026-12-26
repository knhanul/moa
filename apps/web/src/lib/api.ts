import type {
  AiOrganizeSuggestionDTO,
  AiSkippedMemoDTO,
  AiSummaryDTO,
  ApiTokenDTO,
  AttachmentDTO,
  CapabilitiesDTO,
  ConflictErrorPayload,
  CursorPage,
  EditorTagCandidate,
  MemoDTO,
  MemoListItemDTO,
  MemoVersionDetailDTO,
  MemoVersionDTO,
  NuniLinkStatusDTO,
  PortalStatusDTO,
  PortalTransferDTO,
  SidebarCountsDTO,
  TagNode,
  TagRecord,
  UserDTO,
  UserSettingsDTO,
} from '@nuni-moa/core';

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null) {
  csrfToken = token;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly payload?: unknown;

  constructor(status: number, code: string, message: string, payload?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

async function request<T>(
  path: string,
  init: RequestInit & { idempotencyKey?: string } = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  const method = (init.method ?? 'GET').toUpperCase();
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && csrfToken) {
    headers.set('X-CSRF-Token', csrfToken);
  }
  if (init.idempotencyKey) {
    headers.set('Idempotency-Key', init.idempotencyKey);
  }

  const res = await fetch(path, {
    ...init,
    method,
    headers,
    credentials: 'include',
  });

  if (res.status === 204) return undefined as T;

  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : await res.text();

  if (!res.ok) {
    const obj = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
    throw new ApiError(
      res.status,
      String(obj.error ?? 'HTTP_ERROR'),
      String(obj.message ?? `요청에 실패했습니다 (${res.status})`),
      data,
    );
  }
  return data as T;
}

export function isConflictError(err: unknown): err is ApiError & { payload: ConflictErrorPayload } {
  return err instanceof ApiError && err.status === 409 && err.code === 'CONFLICT';
}

export const api = {
  // Auth
  me: () =>
    request<{ user: UserDTO | null; csrfToken: string | null; capabilities: CapabilitiesDTO }>('/api/v1/auth/me'),
  login: (username: string, password: string) =>
    request<{ user: UserDTO; csrfToken: string; capabilities: CapabilitiesDTO }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<{ ok: boolean; redirectUrl?: string | null }>('/api/v1/auth/logout', { method: 'POST' }),
  nuniStatus: () => request<NuniLinkStatusDTO>('/api/v1/auth/nuni'),
  nuniLinkStart: () => request<{ url: string }>('/api/v1/auth/nuni/link', { method: 'POST' }),
  nuniUnlink: () => request<{ ok: boolean; unlinked: boolean }>('/api/v1/auth/nuni/unlink', { method: 'POST' }),

  // 누니 포탈에 게시
  portalStatus: () => request<PortalStatusDTO>('/api/v1/portal'),
  portalConnect: (key: string) =>
    request<PortalStatusDTO>('/api/v1/portal/connection', { method: 'PUT', body: JSON.stringify({ key }) }),
  portalDisconnect: () => request<{ ok: boolean }>('/api/v1/portal/connection', { method: 'DELETE' }),
  portalTransfers: (memoId: string) =>
    request<{ items: PortalTransferDTO[] }>(`/api/v1/memos/${encodeURIComponent(memoId)}/portal`),
  portalPublish: (
    memoId: string,
    body: { id: string; revision: number; title: string; tags: string[]; attachmentIds: string[]; coverId: string | null },
  ) =>
    request<PortalTransferDTO>(`/api/v1/memos/${encodeURIComponent(memoId)}/portal`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  portalTransfer: (id: string) => request<PortalTransferDTO>(`/api/v1/portal/transfers/${encodeURIComponent(id)}`),
  portalResume: (id: string) =>
    request<PortalTransferDTO>(`/api/v1/portal/transfers/${encodeURIComponent(id)}/resume`, { method: 'POST' }),

  // AI (제안만 받는다. 적용은 updateMemo 로 한다)
  aiOrganize: (memoIds: string[]) =>
    request<{ items: AiOrganizeSuggestionDTO[]; skipped: AiSkippedMemoDTO[] }>('/api/v1/ai/organize', {
      method: 'POST',
      body: JSON.stringify({ memoIds }),
    }),
  aiSummary: (memoId: string) =>
    request<AiSummaryDTO>(`/api/v1/memos/${encodeURIComponent(memoId)}/ai/summary`, { method: 'POST' }),
  setAiAccess: (memoId: string, allowed: boolean) =>
    request<{ ok: boolean; allowed: boolean }>(`/api/v1/memos/${encodeURIComponent(memoId)}/ai-access`, {
      method: 'PATCH',
      body: JSON.stringify({ allowed }),
    }),

  // Counts
  counts: () => request<SidebarCountsDTO>('/api/v1/counts'),

  // Memos
  listMemos: (params: Record<string, string | boolean | number | undefined>) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '' && v !== false) sp.set(k, String(v));
      else if (k === 'includeDescendants' && v === false) sp.set(k, 'false');
    }
    const qs = sp.toString();
    return request<CursorPage<MemoListItemDTO>>(`/api/v1/memos${qs ? `?${qs}` : ''}`);
  },
  getMemo: (id: string, opts: { touch?: boolean } = {}) =>
    request<MemoDTO>(`/api/v1/memos/${encodeURIComponent(id)}${opts.touch === false ? '?touch=false' : ''}`),
  createMemo: (
    body: {
      contentHtml: string;
      customTitle?: string | null;
      tagIds?: string[];
      tagPaths?: string[];
      attachmentIds?: string[];
      autosave?: boolean;
    },
    idempotencyKey?: string,
    init?: RequestInit,
  ) =>
    request<MemoDTO>('/api/v1/memos', {
      ...init,
      method: 'POST',
      body: JSON.stringify(body),
      idempotencyKey,
    }),
  updateMemo: (
    id: string,
    body: {
      contentHtml: string;
      customTitle?: string | null;
      tagIds?: string[];
      tagPaths?: string[];
      attachmentIds?: string[];
      revision?: number;
      externalAiAllowed?: boolean;
      autosave?: boolean;
      saveId?: string;
      keepVersion?: boolean;
    },
    init?: RequestInit,
  ) =>
    request<MemoDTO>(`/api/v1/memos/${encodeURIComponent(id)}`, {
      ...init,
      method: 'PUT',
      headers: body.revision ? { 'If-Match': `"${body.revision}"` } : undefined,
      body: JSON.stringify(body),
    }),
  listMemoVersions: (id: string) =>
    request<{ items: MemoVersionDTO[] }>(`/api/v1/memos/${encodeURIComponent(id)}/versions`),
  getMemoVersion: (id: string, versionId: string) =>
    request<MemoVersionDetailDTO>(
      `/api/v1/memos/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}`,
    ),
  restoreMemoVersion: (id: string, versionId: string, revision: number) =>
    request<MemoDTO>(
      `/api/v1/memos/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/restore`,
      { method: 'POST', headers: { 'If-Match': `"${revision}"` } },
    ),
  setFavorite: (id: string, isFavorite: boolean) =>
    request<{ ok: boolean; isFavorite: boolean }>(`/api/v1/memos/${encodeURIComponent(id)}/favorite`, {
      method: 'PATCH',
      body: JSON.stringify({ isFavorite }),
    }),
  addOrMoveMemoTag: (id: string, tagId: string, mode: 'add' | 'move' = 'add', fromTagId?: string) =>
    request<MemoDTO>(`/api/v1/memos/${encodeURIComponent(id)}/tags`, {
      method: 'POST',
      body: JSON.stringify({ tagId, mode, fromTagId }),
    }),
  trashMemo: (id: string) => request<{ ok: boolean }>(`/api/v1/memos/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  deleteMemoPermanently: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/memos/${encodeURIComponent(id)}?permanent=true`, { method: 'DELETE' }),
  restoreMemo: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/memos/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  bulkMemos: (body: {
    memoIds: string[];
    action:
      | 'trash'
      | 'restore'
      | 'delete'
      | 'add_tag'
      | 'remove_tag'
      | 'move_tag'
      | 'replace_folder'
      | 'favorite'
      | 'unfavorite';
    tagId?: string | null;
    tagPath?: string;
    fromTagId?: string;
    includeDescendants?: boolean;
  }) =>
    request<{ affected: number; deletedAutoFolderCount?: number }>('/api/v1/memos/bulk', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  bulkChangeMemoFolders: (body: {
    source:
      | { type: 'tag'; tagId: string; includeDescendants?: boolean }
      | { type: 'uncategorized' }
      | { type: 'memos'; memoIds: string[]; fromTagId?: string; includeDescendants?: boolean };
    target:
      | { type: 'tag'; tagId: string }
      | { type: 'path'; tagPath: string; registerPreset?: boolean }
      | { type: 'none' };
    includeTrashed?: boolean;
  }) =>
    request<{
      affected: number;
      deletedAutoFolderCount: number;
      targetTag: { id: string; fullPath: string } | null;
    }>('/api/v1/memos/bulk-folder', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Tags
  listTags: (includeEmpty = false) =>
    request<{ flat: TagRecord[]; tree: TagNode[] }>(`/api/v1/tags?includeEmpty=${includeEmpty}`),
  searchTags: (q: string) =>
    request<{ items: EditorTagCandidate[] }>(`/api/v1/tags/search?q=${encodeURIComponent(q)}`),
  createTag: (body: { name?: string; path?: string; parentId?: string | null }) =>
    request<TagRecord>('/api/v1/tags', { method: 'POST', body: JSON.stringify(body) }),
  updateTag: (id: string, patch: { name?: string; parentId?: string | null; isFavorite?: boolean }) =>
    request<TagRecord>(`/api/v1/tags/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  mergeTag: (id: string, targetTagId: string) =>
    request<TagRecord>(`/api/v1/tags/${encodeURIComponent(id)}/merge`, {
      method: 'POST',
      body: JSON.stringify({ targetTagId }),
    }),
  tagImpact: (id: string) =>
    request<{ tagId: string; fullPath: string; childCount: number; directMemoCount: number; totalMemoCount: number }>(
      `/api/v1/tags/${encodeURIComponent(id)}/impact`,
    ),
  deleteTag: (id: string, mode: 'cascade' | 'reparent' = 'cascade') =>
    request<{ deletedTagIds: string[]; unlinkedMemoCount: number }>(
      `/api/v1/tags/${encodeURIComponent(id)}?mode=${mode}`,
      { method: 'DELETE' },
    ),
  registerTagPresets: (paths: string | string[]) =>
    request<{ registeredCount: number; paths: string[]; flat: TagRecord[]; tree: TagNode[] }>(
      '/api/v1/tags/presets',
      { method: 'POST', body: JSON.stringify({ paths }) },
    ),
  unregisterTagPreset: (id: string, cascade = true) =>
    request<{ unregisteredIds: string[]; deletedEmptyCount: number; flat: TagRecord[]; tree: TagNode[] }>(
      `/api/v1/tags/${encodeURIComponent(id)}/preset?cascade=${cascade}`,
      { method: 'DELETE' },
    ),

  // Attachments
  listAttachments: (kind: 'all' | 'image' | 'file' | 'orphan' = 'all') =>
    request<{ items: AttachmentDTO[]; total: number; totalBytes: number }>(`/api/v1/attachments?kind=${kind}&limit=100`),
  uploadAttachment: (file: File, signal?: AbortSignal) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<AttachmentDTO>('/api/v1/attachments', { method: 'POST', body: fd, signal });
  },
  deleteAttachment: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/attachments/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Settings & Tokens
  getSettings: () => request<UserSettingsDTO>('/api/v1/settings'),
  updateSettings: (patch: Partial<UserSettingsDTO>) =>
    request<UserSettingsDTO>('/api/v1/settings', { method: 'PATCH', body: JSON.stringify(patch) }),
  listTokens: () => request<{ items: ApiTokenDTO[] }>('/api/v1/tokens'),
  createToken: (name: string, scopes: string[] = ['ingest:write', 'tags:read']) =>
    request<ApiTokenDTO & { token: string }>('/api/v1/tokens', {
      method: 'POST',
      body: JSON.stringify({ name, scopes }),
    }),
  revokeToken: (id: string) => request<{ ok: boolean }>(`/api/v1/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Pending PWA share
  getPendingShare: (token: string) =>
    request<{ id: string; payload: { title?: string; text?: string; url?: string } }>(
      `/api/v1/share/pending/${encodeURIComponent(token)}`,
    ),
  claimPendingShare: (token: string) =>
    request<{ memo: MemoDTO }>(`/api/v1/share/pending/${encodeURIComponent(token)}/claim`, { method: 'POST' }),

  // Transfer (Phase 5)
  exportPreview: (body: Record<string, unknown>) =>
    request<Record<string, unknown>>('/api/v1/export/preview', { method: 'POST', body: JSON.stringify(body) }),
  exportHistory: () => request<{ items: Array<Record<string, unknown>> }>('/api/v1/export/history'),
  importPreview: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<Record<string, unknown>>('/api/v1/import/preview', { method: 'POST', body: fd });
  },
  importConfirm: (jobId: string, decisions: Record<string, string>) =>
    request<Record<string, unknown>>(`/api/v1/import/${encodeURIComponent(jobId)}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ decisions }),
    }),
  downloadExport: async (body: Record<string, unknown>): Promise<{ blob: Blob; filename: string }> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
    const res = await fetch('/api/v1/export', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new ApiError(res.status, String(err.error ?? 'EXPORT_ERROR'), String(err.message ?? '내보내기에 실패했습니다.'));
    }
    const cd = res.headers.get('content-disposition') ?? '';
    const match = cd.match(/filename\*=UTF-8''([^;]+)/i);
    const filename = match?.[1] ? decodeURIComponent(match[1]) : 'nuni-moa-export.zip';
    return { blob: await res.blob(), filename };
  },
};
