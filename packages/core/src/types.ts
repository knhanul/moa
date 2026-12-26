export interface UserDTO {
  id: string;
  username: string;
  displayName: string | null;
  role: 'user' | 'admin';
  authProvider: string;
  createdAt: string;
}

export interface UserSettingsDTO {
  shareMode: 'instant' | 'confirm';
  defaultSort: 'updated_desc' | 'updated_asc' | 'created_desc' | 'created_asc' | 'title_asc';
  defaultView: 'list' | 'card' | 'gallery';
  aiEnabled: boolean;
  ocrEnabled: boolean;
  externalAiConsent: boolean;
  maxUploadMb: number;
  maxFilesPerMemo: number;
  expandedTagIds: string[];
  uiPrefs: Record<string, unknown>;
  updatedAt: string;
}

export interface TagRecord {
  id: string;
  parentId: string | null;
  name: string;
  normalizedName: string;
  isManual: boolean;
  isRegistered?: boolean;
  isFavorite: boolean;
  sortOrder: number;
  fullPath: string;
  memoCount?: number;
  directMemoCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface TagNode extends TagRecord {
  children: TagNode[];
}

export interface AttachmentDTO {
  id: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  status: 'pending' | 'ready' | 'deleted';
  width: number | null;
  height: number | null;
  sortOrder: number;
  isInline: boolean;
  url: string;
  createdAt: string;
  memoCount?: number;
}

export interface MemoTagRef {
  id: string;
  name: string;
  fullPath: string;
  source: 'body' | 'manual' | 'folder' | 'import' | 'ingest';
}

export interface MemoOcrDTO {
  id: string;
  attachmentId: string | null;
  provider: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  extractedText: string;
  errorMessage: string | null;
  updatedAt: string;
}

export interface MemoDTO {
  id: string;
  title: string;
  customTitle: string | null;
  autoTitle: string;
  contentHtml: string;
  contentText: string;
  schemaVersion: number;
  revision: number;
  contentHash: string;
  /** The save request that wrote this content, when the client named one. */
  lastSaveId?: string | null;
  source: string;
  isImported: boolean;
  externalAiAllowed: boolean;
  isFavorite: boolean;
  lastViewedAt: string | null;
  tags: MemoTagRef[];
  attachments: AttachmentDTO[];
  ocrResults?: MemoOcrDTO[];
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
}

/** Earlier content of a memo, kept when it was overwritten. */
export interface MemoVersionDTO {
  id: string;
  revision: number;
  title: string;
  preview: string;
  savedAt: string;
}

export interface MemoVersionDetailDTO extends MemoVersionDTO {
  customTitle: string | null;
  contentHtml: string;
  contentText: string;
}

export interface MemoListItemDTO {
  id: string;
  title: string;
  customTitle: string | null;
  autoTitle: string;
  snippet: string;
  revision: number;
  isFavorite: boolean;
  tags: MemoTagRef[];
  attachmentCount: number;
  imageCount: number;
  coverAttachmentId: string | null;
  coverUrl: string | null;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
  total: number;
}

export interface ApiTokenDTO {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface ConflictErrorPayload {
  error: 'CONFLICT';
  message: string;
  current: MemoDTO;
}

export interface CapabilitiesDTO {
  ocrAvailable: boolean;
  aiAvailable: boolean;
  ocrProvider: string;
  aiProvider: string;
  storageBackend: 'local' | 'webdav';
  registrationOpen: boolean;
  nuniLoginAvailable: boolean;
  portalAvailable: boolean;
}

/** 누니 포탈에 게시 */
export interface PortalStatusDTO {
  available: boolean;
  connected: boolean;
  nickname: string | null;
  connectedAt: string | null;
}

export interface AiOrganizeSuggestionDTO {
  memoId: string;
  /** 제안을 만들 때의 메모 버전. 그 뒤에 바뀐 메모에는 적용하지 않는다. */
  revision: number;
  currentTitle: string;
  preview: string;
  /** null 이면 사용자가 붙인 제목이 이미 있거나 제안이 없음 */
  title: string | null;
  folder: string | null;
  tags: string[];
}

export interface AiSkippedMemoDTO {
  memoId: string;
  title: string;
  reason: 'not_allowed' | 'empty' | 'no_answer';
}

export interface AiSummaryDTO {
  summary: string;
  /** 글이 길어 앞부분만 요약함 */
  truncated: boolean;
}

export interface PortalFileResultDTO {
  id: string;
  filename: string;
  state: 'waiting' | 'received' | 'failed' | 'excluded';
  error?: string;
}

export interface PortalTransferDTO {
  id: string;
  /**
   * sending: 보내는 중, ready: 초안과 파일을 모두 옮김, incomplete: 초안은 있고 파일이 빠짐,
   * failed: 보내지 못함(이어서 보낼 수 있음), closed: 이어서 보낼 수 없음(새로 보내야 함)
   */
  status: 'sending' | 'ready' | 'incomplete' | 'failed' | 'closed';
  editUrl: string | null;
  notes: string[];
  files: PortalFileResultDTO[];
  message: string | null;
  createdAt: string;
}

export interface NuniLinkStatusDTO {
  available: boolean;
  linked: boolean;
  nickname: string | null;
  linkedAt: string | null;
  lastLoginAt: string | null;
  hasPassword: boolean;
}

export interface SidebarCountsDTO {
  all: number;
  uncategorized: number;
  favorites: number;
  recent: number;
  trash: number;
}

/**
 * Injected host interface for @nuni-moa/editor so the editor has zero direct
 * dependency on DB, NAS, auth cookies, or server URLs (ready for Windows WebView).
 */
export interface EditorTagCandidate {
  id: string;
  name: string;
  fullPath: string;
  isFavorite?: boolean;
  isRecent?: boolean;
}

export interface EditorUploadedFile {
  id: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
}

export interface EditorHostAdapter {
  uploadFile: (
    file: File,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ) => Promise<EditorUploadedFile>;
  resolveAttachmentUrl: (attachmentId: string) => string;
  searchTags: (query: string) => Promise<EditorTagCandidate[]>;
}
