import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import type { AttachmentDTO, EditorTagCandidate, MemoDTO, MemoSavePayload, SaveRequest } from '@nuni-moa/core';

export const NOTE_COLORS = ['yellow', 'white', 'orange', 'pink', 'purple', 'blue', 'mint', 'green'] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];
export const COLOR_NAMES: Record<NoteColor, string> = {
  yellow: '노랑', white: '흰색', orange: '주황', pink: '분홍', purple: '보라', blue: '파랑', mint: '민트', green: '연두',
};

export interface NoteView {
  color: NoteColor;
  opacity: number;
  fontSize: number;
  pinned: boolean;
}

export interface NoteDraft {
  memoId: string;
  payload: MemoSavePayload;
  baseRevision: number | null;
  updatedAt: string;
}

export interface NoteInit {
  memo: MemoDTO | null;
  draft: NoteDraft | null;
  view: NoteView;
}

export interface MemoListEntry {
  id: string;
  title: string;
  snippet: string;
  tagPaths: string[];
  attachmentCount: number;
  updatedAt: string;
  trashedAt: string | null;
  isOpen: boolean;
  color: NoteColor | null;
}

export interface AppSettings {
  startInTray: boolean;
  restoreNotes: boolean;
  shortcutNew: string;
  shortcutList: string;
  shortcutToggle: string;
}

export interface SettingsView {
  settings: AppSettings;
  autostart: boolean;
  shortcutErrors: Array<{ action: keyof AppSettings; shortcut: string; message: string }>;
  dataDir: string;
  version: string;
}

/** Rust가 돌려주는 오류. 웹의 ApiError와 모양이 같아 MemoAutosaver가 그대로 해석한다. */
export function errorMessage(err: unknown): string {
  if (typeof err === 'string') return err;
  return (err as { message?: string } | null)?.message || '알 수 없는 오류가 발생했습니다.';
}

export const backend = {
  noteInit: (id: string) => invoke<NoteInit>('note_init', { id }),
  saveMemo: (memoId: string, req: SaveRequest) =>
    invoke<MemoDTO>('save_memo', {
      input: {
        memoId,
        revision: req.revision,
        payload: req.payload,
        saveId: req.saveId,
        autosave: req.autosave,
        keepVersion: req.keepVersion,
      },
    }),
  saveDraft: (memoId: string, payload: MemoSavePayload, baseRevision: number | null) =>
    invoke<void>('save_draft', { memoId, payload, baseRevision }),
  deleteDraft: (memoId: string) => invoke<void>('delete_draft', { memoId }),
  searchTags: (query: string) => invoke<EditorTagCandidate[]>('search_tags', { query }),
  uploadAttachment: async (file: File) =>
    invoke<AttachmentDTO>('upload_attachment', new Uint8Array(await file.arrayBuffer()), {
      headers: { 'x-filename': encodeURIComponent(file.name), 'x-mime': encodeURIComponent(file.type) },
    }),
  /** 첨부 ID만 주소에 담는다. 실제 파일 위치는 Rust만 안다. */
  attachmentUrl: (id: string) => convertFileSrc(id, 'moa-file'),
  openAttachment: (id: string) => invoke<void>('open_attachment', { id }),
  openLink: (url: string) => invoke<void>('open_link', { url }),
  updateNoteView: (id: string, patch: Partial<NoteView>) => invoke<NoteView>('update_note_view', { id, patch }),
  newNote: () => invoke<void>('new_note'),
  openNote: (id: string) => invoke<void>('open_note', { id }),
  closeNote: (id: string) => invoke<void>('close_note', { id }),
  minimizeNote: () => invoke<void>('minimize_note'),
  flushDone: (token: number, ok: boolean) => invoke<void>('flush_done', { token, ok }),
  listMemos: (query: string, trashed: boolean) => invoke<MemoListEntry[]>('list_memos', { query, trashed }),
  trashMemo: (id: string) => invoke<void>('trash_memo', { id }),
  restoreMemo: (id: string) => invoke<void>('restore_memo', { id }),
  showList: () => invoke<void>('show_list'),
  showSettings: () => invoke<void>('show_settings'),
  getSettings: () => invoke<SettingsView>('get_settings'),
  updateSettings: (settings: AppSettings) => invoke<SettingsView>('update_settings', { settings }),
  setAutostart: (enabled: boolean) => invoke<boolean>('set_autostart', { enabled }),
  openDataDir: () => invoke<void>('open_data_dir'),
  moveDataDir: () => invoke<boolean>('move_data_dir'),
};
