import { isEmptyPayload, type AttachmentDTO, type MemoDTO, type MemoSavePayload, type SaveStatus } from '@nuni-moa/core';

export interface NoteState {
  contentHtml: string;
  /** 포스트잇에는 제목 칸이 없지만, 다른 화면에서 붙인 제목은 지키며 저장한다. */
  customTitle: string | null;
  tagIds: string[];
  tagPaths: string[];
  attachments: AttachmentDTO[];
  /** 본문에 넣은 적이 있는 첨부. 본문에서 지우면 메모에서도 뺀다(되돌리기로 다시 붙는다). */
  inlineIds: string[];
}

export function toNoteState(memo: MemoDTO | null): NoteState {
  return {
    contentHtml: memo?.contentHtml ?? '',
    customTitle: memo?.customTitle ?? null,
    tagIds: memo?.tags.map((t) => t.id) ?? [],
    tagPaths: [],
    attachments: memo?.attachments ?? [],
    inlineIds: memo?.attachments.filter((a) => a.isInline).map((a) => a.id) ?? [],
  };
}

/** 본문 안의 그림이 아니라 아래쪽에 따로 보여 줄 첨부 */
export function looseAttachments(s: NoteState): AttachmentDTO[] {
  return s.attachments.filter((a) => !s.inlineIds.includes(a.id));
}

export function toPayload(s: NoteState): MemoSavePayload {
  return {
    contentHtml: s.contentHtml,
    customTitle: s.customTitle,
    tagIds: s.tagIds,
    tagPaths: s.tagPaths,
    attachmentIds: s.attachments
      .filter((a) => !s.inlineIds.includes(a.id) || s.contentHtml.includes(`data-attachment-id="${a.id}"`))
      .map((a) => a.id),
  };
}

/** 저장된 메모의 내용을 모두 지운 상태로 창을 닫는지. 그런 메모는 휴지통으로 보낸다. */
export function isCleared(payload: MemoSavePayload, status: SaveStatus, exists: boolean): boolean {
  return exists && status.kind === 'empty' && isEmptyPayload(payload);
}

export function describeStatus(
  status: SaveStatus,
  exists: boolean,
): { label: string; tone: 'saved' | 'busy' | 'idle' | 'error' } {
  switch (status.kind) {
    case 'saved': return exists ? { label: '저장됨', tone: 'saved' } : { label: '새 메모', tone: 'idle' };
    case 'empty': return { label: exists ? '닫으면 휴지통' : '새 메모', tone: 'idle' };
    case 'pending': return { label: '입력 중', tone: 'idle' };
    case 'saving': return { label: '저장 중', tone: 'busy' };
    case 'offline':
    case 'error': return { label: '저장 실패', tone: 'error' };
    case 'conflict': return { label: '저장 멈춤', tone: 'error' };
  }
}
