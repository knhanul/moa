import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoDTO } from '../packages/core/src/index.js';
import {
  isEmptyPayload,
  MemoAutosaver,
  payloadKey,
  type MemoSavePayload,
  type SaveRequest,
  type SaveStatus,
} from '../apps/web/src/lib/autosave.js';

const P = (html: string, extra: Partial<MemoSavePayload> = {}): MemoSavePayload => ({
  contentHtml: html, customTitle: null, tagIds: [], tagPaths: [], attachmentIds: [], ...extra,
});
const memo = (id: string, revision: number) => ({ id, revision }) as MemoDTO;

function setup(opts: { memo?: { id: string; revision: number } | null; auto?: boolean } = {}) {
  const sent: SaveRequest[] = [];
  const answers: Array<{ resolve: (m: MemoDTO) => void; reject: (e: unknown) => void }> = [];
  const statuses: SaveStatus['kind'][] = [];
  const saver = new MemoAutosaver({
    memo: opts.memo === undefined ? { id: 'm1', revision: 1 } : opts.memo,
    payload: P(opts.memo === null ? '' : '<p>처음</p>'),
    auto: opts.auto ?? true,
    send: (req) => {
      sent.push(req);
      return new Promise((resolve, reject) => answers.push({ resolve, reject }));
    },
    onStatus: (s) => statuses.push(s.kind),
    onSaved: () => {},
  });
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return { saver, sent, answers, statuses, tick };
}

describe('MemoAutosaver', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('saves once after a pause, and at least every 10 seconds while typing', async () => {
    const { saver, sent, answers, tick } = setup();
    saver.change(P('<p>가</p>'));
    await tick(1500);
    saver.change(P('<p>가나</p>'));
    await tick(1500);
    expect(sent).toHaveLength(0);
    await tick(500);
    expect(sent.map((r) => r.payload.contentHtml)).toEqual(['<p>가나</p>']);
    expect(sent[0]!.autosave).toBe(true);
    answers[0]!.resolve(memo('m1', 2));
    await tick(0);
    expect(saver.status.kind).toBe('saved');

    for (let i = 0; i < 11; i++) {
      saver.change(P(`<p>계속 ${i}</p>`));
      await tick(1000);
    }
    expect(sent).toHaveLength(2);
  });

  it('never overlaps requests and sends text typed during a save with the new revision', async () => {
    const { saver, sent, answers, tick } = setup();
    saver.change(P('<p>1</p>'));
    await tick(2000);
    saver.change(P('<p>12</p>'));
    await tick(5000);
    expect(sent).toHaveLength(1);
    answers[0]!.resolve(memo('m1', 2));
    await tick(2000);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ revision: 2, payload: { contentHtml: '<p>12</p>' } });
  });

  it('creates a new memo once, then updates it; empty memos are never sent', async () => {
    const { saver, sent, answers, tick } = setup({ memo: null });
    saver.change(P('<p> </p><p></p>', { tagIds: ['t'] }));
    await tick(20_000);
    expect(sent).toHaveLength(0);
    saver.change(P('<p>새 글</p>'));
    await tick(2000);
    expect(sent[0]!.memoId).toBeNull();
    answers[0]!.resolve(memo('new-id', 1));
    await tick(0);
    saver.change(P('<p>새 글 추가</p>'));
    await tick(2000);
    expect(sent[1]).toMatchObject({ memoId: 'new-id', revision: 1 });
  });

  it('repeats the identical request after a lost connection, then sends newer text', async () => {
    const { saver, sent, answers, tick } = setup();
    saver.change(P('<p>끊김</p>'));
    await tick(2000);
    answers[0]!.reject(new TypeError('Failed to fetch'));
    await tick(0);
    expect(saver.status.kind).toBe('offline');
    saver.change(P('<p>끊김 뒤 추가</p>'));
    await tick(3000);
    expect(sent[1]!.saveId).toBe(sent[0]!.saveId);
    expect(sent[1]!.payload.contentHtml).toBe('<p>끊김</p>');
    answers[1]!.resolve(memo('m1', 2));
    await tick(2000);
    expect(sent[2]).toMatchObject({ revision: 2, payload: { contentHtml: '<p>끊김 뒤 추가</p>' } });
  });

  it('stops on a conflict until the person decides', async () => {
    const { saver, sent, answers, tick } = setup();
    saver.change(P('<p>내 글</p>'));
    await tick(2000);
    answers[0]!.reject({ status: 409, code: 'CONFLICT', payload: { current: memo('m1', 7) } });
    await tick(0);
    saver.change(P('<p>내 글 더</p>'));
    await tick(30_000);
    expect(await saver.flush()).toBe(false);
    expect(sent).toHaveLength(1);
    void saver.overwrite(memo('m1', 7));
    expect(sent[1]).toMatchObject({ revision: 7, keepVersion: true, payload: { contentHtml: '<p>내 글 더</p>' } });
  });

  it('flush waits for the running save and sends the rest; leaving finalizes typed #tags', async () => {
    const { saver, sent, answers, tick } = setup();
    saver.change(P('<p>#생활</p>'));
    await tick(2000);
    const done = saver.flush({ finalize: true });
    answers[0]!.resolve(memo('m1', 2));
    await tick(0);
    expect(sent[1]).toMatchObject({ autosave: false, revision: 2 });
    answers[1]!.resolve(memo('m1', 3));
    expect(await done).toBe(true);
    expect(await saver.flush({ finalize: true })).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it('does not send by itself when automatic saving is off', async () => {
    const { saver, sent, tick } = setup({ auto: false });
    saver.change(P('<p>휴지통</p>'));
    await tick(20_000);
    expect(sent).toHaveLength(0);
    void saver.flush();
    expect(sent).toHaveLength(1);
  });

  it('ignores trailing empty paragraphs and recognizes empty content', () => {
    expect(payloadKey(P('<p>a</p><p></p>'))).toBe(payloadKey(P('<p>a</p>')));
    expect(isEmptyPayload(P('<p>&nbsp;</p>'))).toBe(true);
    expect(isEmptyPayload(P('<p><img data-attachment-id="x"></p>'))).toBe(false);
  });
});
