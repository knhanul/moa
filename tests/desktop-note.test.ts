import { describe, expect, it } from 'vitest';
import type { AttachmentDTO, MemoDTO } from '../packages/core/src/index.js';
import { isCleared, looseAttachments, toNoteState, toPayload } from '../apps/desktop/src/note/state.js';
import { shortcutFromEvent } from '../apps/desktop/src/shortcut.js';

const att = (id: string, isInline: boolean) => ({ id, isInline }) as AttachmentDTO;
const memo = {
  contentHtml: '<p>글</p><img data-attachment-id="a">',
  customTitle: '다른 화면에서 붙인 제목',
  tags: [{ id: 't1' }],
  attachments: [att('a', true), att('b', false)],
} as MemoDTO;

describe('포스트잇 저장 내용', () => {
  it('제목, 태그, 첨부를 그대로 지킨다', () => {
    expect(toPayload(toNoteState(memo))).toEqual({
      contentHtml: memo.contentHtml,
      customTitle: memo.customTitle,
      tagIds: ['t1'],
      tagPaths: [],
      attachmentIds: ['a', 'b'],
    });
    expect(looseAttachments(toNoteState(memo)).map((a) => a.id)).toEqual(['b']);
  });

  it('본문에서 지운 그림은 빼고, 되돌리면 다시 붙인다', () => {
    const state = toNoteState(memo);
    expect(toPayload({ ...state, contentHtml: '<p>글</p>' }).attachmentIds).toEqual(['b']);
    expect(toPayload({ ...state, contentHtml: memo.contentHtml }).attachmentIds).toEqual(['a', 'b']);
  });

  it('저장된 메모를 비웠을 때만 휴지통으로 보낸다', () => {
    const empty = toPayload(toNoteState(null));
    expect(isCleared(empty, { kind: 'empty' }, true)).toBe(true);
    expect(isCleared(empty, { kind: 'empty' }, false)).toBe(false);
    // 태그만 있던 메모는 저장된 본문이 원래 비어 있다.
    expect(isCleared(empty, { kind: 'saved' }, true)).toBe(false);
  });
});

describe('단축키 입력', () => {
  const press = (code: string, mods: Partial<KeyboardEvent> = {}) =>
    shortcutFromEvent({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

  it('한글 자판에서도 자판 위치로 조합을 만든다', () => {
    expect(press('KeyN', { ctrlKey: true, altKey: true })).toBe('Ctrl+Alt+N');
    expect(press('F9', { ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+F9');
  });

  it('보조키만 눌렀거나 평소 입력을 가로챌 조합은 받지 않는다', () => {
    expect(press('ControlLeft', { ctrlKey: true })).toBeNull();
    expect(press('KeyN')).toBeNull();
    expect(press('KeyN', { shiftKey: true })).toBeNull();
  });
});
