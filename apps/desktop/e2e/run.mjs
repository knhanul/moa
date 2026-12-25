/**
 * 사용: node apps/desktop/e2e/run.mjs <실행 파일> [캡처를 둘 폴더]
 * 임시 자료 폴더만 쓰므로 실제 메모는 건드리지 않는다. 같은 앱이 이미 실행 중이면 먼저 종료해야 한다.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import zlib from 'node:zlib';
import { App, pids, until } from './driver.mjs';

const WINDOWS = process.platform === 'win32';
const binary = path.resolve(process.argv[2] ?? '');
const shots = process.argv[3] && path.resolve(process.argv[3]);
if (!fs.existsSync(binary) || !process.argv[2]) throw new Error('실행 파일 경로를 적어 주세요.');
if (pids(binary).length > 0) throw new Error('누니 모아가 실행 중입니다. 트레이에서 완전 종료한 뒤 다시 실행해 주세요.');
if (shots) fs.mkdirSync(shots, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moa-e2e-'));
const app = new App(binary, dataDir);

/** 앱과 별개의 연결로 실제 저장된 값을 확인한다. */
function query(sql, ...args) {
  const db = new DatabaseSync(path.join(dataDir, 'moa.db'), { readOnly: true });
  try {
    return db.prepare(sql).all(...args);
  } finally {
    db.close();
  }
}
const memoOf = (note) => query('SELECT * FROM memos WHERE id = ?', note.label.slice(5))[0];
const viewOf = (note) => query('SELECT * FROM note_windows WHERE memo_id = ?', note.label.slice(5))[0];
const byText = async (notes, text) => {
  for (const n of notes) if ((await n.text()).includes(text)) return n;
  throw new Error(`"${text}" 포스트잇이 없습니다.`);
};

function png(width, height, [r, g, b]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(width).fill([r, g, b]).flat())]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(height).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const paste = (note, bytes) =>
  note.js(
    `const data = new DataTransfer();
     data.items.add(new File([new Uint8Array(arguments[0])], '캡처 화면.png', { type: 'image/png' }));
     document.querySelector('.moa-tiptap-content').dispatchEvent(
       new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));`,
    [...bytes],
  );

const imageWidths = (note) =>
  note.js(`return [...document.querySelectorAll('.moa-tiptap-content img')].map((i) => i.naturalWidth)`);

/** 앱과 WebView 자식 프로세스가 이 PC 밖으로 맺은 연결 */
function outsideConnections() {
  const script = `
    $all = Get-CimInstance Win32_Process
    $ids = @(${pids(binary).join(',')})
    do { $n = $ids.Count; $ids = @($ids + ($all | Where-Object { $ids -contains $_.ParentProcessId }).ProcessId | Sort-Object -Unique) } while ($ids.Count -gt $n)
    Get-NetTCPConnection -ErrorAction SilentlyContinue |
      Where-Object { $ids -contains $_.OwningProcess -and $_.State -ne 'Listen' -and $_.RemoteAddress -notin '127.0.0.1','::1','0.0.0.0','::' } |
      ForEach-Object { "$($_.RemoteAddress):$($_.RemotePort)" }`;
  return execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).split(/\s+/).filter(Boolean);
}

/** 화면에 보이는 앱 창 수. WebView2는 창을 숨겨도 visibilityState를 바꾸지 않아 윈도우에 직접 묻는다. */
async function visibleNotes() {
  if (!WINDOWS) {
    const states = await Promise.all((await app.notes()).map((n) => n.js('return document.visibilityState')));
    return states.filter((s) => s === 'visible').length;
  }
  const script = `
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Native {
  delegate bool Callback(IntPtr window, IntPtr data);
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  public static int Count(uint wanted) {
    int count = 0;
    EnumWindows((window, data) => {
      uint process; Rect rect;
      GetWindowThreadProcessId(window, out process);
      if (process == wanted && IsWindowVisible(window) && GetWindowRect(window, out rect) && rect.Right - rect.Left >= 100) count++;
      return true;
    }, IntPtr.Zero);
    return count;
  }
}
'@
    [Native]::Count(${pids(binary)[0]})`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return Number(execFileSync('powershell', ['-NoProfile', '-EncodedCommand', encoded], { encoding: 'utf8' }).trim());
}

const results = [];
async function step(name, work) {
  const started = Date.now();
  await work();
  results.push(name);
  console.log(`✓ ${name} (${((Date.now() - started) / 1000).toFixed(1)}초)`);
}

let first;
let positions;
const RED = png(48, 32, [220, 60, 40]);

async function scenario() {
  await step('처음 실행하면 로그인 없이 빈 포스트잇이 열린다', async () => {
    await app.start();
    [first] = await app.waitNotes(1);
    assert.equal(await first.status(), '새 메모');
    assert.equal(query('SELECT count(*) AS n FROM memos')[0].n, 0);
  });

  await step('한글을 입력하면 저절로 SQLite에 저장된다', async () => {
    await first.type('안녕하세요 포스트잇');
    await first.waitSaved();
    assert.equal(memoOf(first).content_text, '안녕하세요 포스트잇');
    if (first.compose) {
      await first.press('Enter');
      await first.compose(['ㅎ', '하', '한', '한ㄱ', '한그', '한글'], '한글');
      await until('조합한 글자 저장', () => memoOf(first).content_text === '안녕하세요 포스트잇\n한글');
    }
  });

  await step('# 태그는 Ctrl+S를 누르면 폴더가 된다', async () => {
    await first.type(' #업무/회의 ');
    await first.press('Control+s');
    await until('태그', () => query('SELECT name FROM tags').length === 2);
    await until('태그 칩', () => first.js(`return document.querySelector('.note-tag')?.textContent.includes('업무/회의')`));
  });

  await step('이미지를 붙여 넣으면 파일로 보관하고 화면에 보인다', async () => {
    await paste(first, RED);
    await until('이미지 표시', async () => (await imageWidths(first)).includes(48));
    await until('이미지 저장', () => memoOf(first).content_html.includes('data-attachment-id'));
    const html = memoOf(first).content_html;
    assert.ok(!/src=|base64|blob:/.test(html), html);
    const [att] = query('SELECT * FROM attachments');
    assert.equal(att.original_filename, '캡처 화면.png');
    const stored = fs.readFileSync(path.join(dataDir, 'attachments', att.storage_key));
    assert.deepEqual(stored, RED);
    assert.equal(att.sha256, crypto.createHash('sha256').update(RED).digest('hex'));
  });

  if (WINDOWS) {
    await step('윈도우 클립보드의 화면 캡처를 Ctrl+V로 붙여 넣는다', async () => {
      const file = path.join(dataDir, 'clip.png');
      fs.writeFileSync(file, png(64, 40, [40, 90, 200]));
      execFileSync('powershell', ['-NoProfile', '-STA', '-Command',
        `Add-Type -AssemblyName System.Windows.Forms, System.Drawing;
         $image = [System.Drawing.Image]::FromFile('${file}');
         [System.Windows.Forms.Clipboard]::SetDataObject([System.Windows.Forms.DataObject]::new([System.Windows.Forms.DataFormats]::Bitmap, $image), $true)`]);
      await first.js(`document.querySelector('.moa-tiptap-content').focus()`);
      await first.press('Control+End');
      await first.press('Control+v');
      await until('클립보드 이미지', async () => (await imageWidths(first)).includes(64));
      await first.waitSaved();
    });
  }

  await step('여러 포스트잇을 동시에 띄우고 색과 고정을 따로 정한다', async () => {
    await first.click('button[aria-label="새 메모"]');
    await until('두 번째', async () => (await app.notes()).length === 2);
    await app.invoke('new_note');
    const notes = await app.waitNotes(3);
    const [b, c] = notes.filter((n) => n.label !== first.label);
    await b.type('두 번째 메모');
    await c.type('세 번째 메모');
    await Promise.all([b.waitSaved(), c.waitSaved()]);
    await b.click('button[aria-label="색상과 더보기"]');
    await b.click('button[aria-label="분홍"]');
    await b.click('button[aria-label="색상과 더보기"]');
    await b.click('button[aria-label="항상 위에 표시"]');
    await until('창 설정 기록', () => viewOf(b).color === 'pink' && viewOf(b).pinned === 1);
    if (shots) for (const [i, n] of [first, b, c].entries()) await n.shot(path.join(shots, `note-${i + 1}.png`));
  });

  await step('X는 포스트잇만 닫고 메모는 남긴다', async () => {
    const third = await byText(await app.notes(), '세 번째');
    void third.click('button[aria-label="포스트잇 닫기"]').catch(() => {});
    await app.waitNotes(2);
    await until('닫힘 기록', () => viewOf(third).is_open === 0);
    assert.equal(memoOf(third).trashed_at, null);
  });

  await step('전체 숨김은 닫기와 달리 다시 표시하면 그대로 돌아온다', async () => {
    await until('모두 보임', async () => (await visibleNotes()) === 2, 30_000);
    await app.invoke('toggle_notes');
    await until('숨김', async () => (await visibleNotes()) === 0 || Promise.reject(new Error('아직 보이는 창이 있음')), 30_000);
    assert.equal(query('SELECT count(*) AS n FROM note_windows WHERE is_open = 1')[0].n, 2);
    await app.invoke('toggle_notes');
    await until('다시 표시', async () => (await visibleNotes()) === 2, 30_000);
    await app.waitNotes(2);
  });

  await step('두 번 실행해도 앱은 하나만 돈다', async () => {
    const before = pids(binary);
    await app.runAgain();
    assert.deepEqual(pids(binary), before);
    await app.waitNotes(2);
  });

  if (WINDOWS) {
    await step('인터넷으로 나가는 연결이 없다', async () => assert.deepEqual(outsideConnections(), []));
  }

  await step('입력하자마자 종료해도 마지막 글자까지 저장한다', async () => {
    const second = await byText(await app.notes(), '두 번째');
    await second.type(' 마지막 글자');
    await app.quit();
    assert.equal(memoOf(second).content_text, '두 번째 메모 마지막 글자');
    positions = query('SELECT memo_id, x, y, round(width) AS w, round(height) AS h FROM note_windows WHERE is_open = 1 ORDER BY memo_id');
    assert.equal(positions.length, 2);
    assert.ok(positions.every((p) => p.x !== null));
  });

  await step('다시 실행하면 열려 있던 포스트잇만 내용·색·자리 그대로 복원한다', async () => {
    await app.start();
    const notes = await app.waitNotes(2);
    first = await byText(notes, '안녕하세요');
    const second = await byText(notes, '두 번째 메모 마지막 글자');
    assert.ok(await second.js(`return !!document.querySelector('.note-pink .note-bar button.active')`));
    await until('이미지 복원', async () => (await imageWidths(first)).includes(48));
    await sleep(1500);
    const now = query('SELECT memo_id, x, y, round(width) AS w, round(height) AS h FROM note_windows WHERE is_open = 1 ORDER BY memo_id');
    assert.deepEqual(now, positions);
  });

  await step('강제로 꺼도 저장된 글은 남는다', async () => {
    const second = await byText(await app.notes(), '두 번째');
    await second.type(' 전원 꺼짐');
    await second.waitSaved();
    await app.kill();
    await app.start();
    await byText(await app.waitNotes(2), '두 번째 메모 마지막 글자 전원 꺼짐');
  });

  await step('데이터 파일이 잠겨 있으면 초안을 남기고, 풀리면 저절로 저장한다', async () => {
    const second = await byText(await app.notes(), '두 번째');
    const locker = new DatabaseSync(path.join(dataDir, 'moa.db'));
    locker.exec('BEGIN IMMEDIATE');
    await second.type(' 잠김');
    const draft = path.join(dataDir, 'drafts', `${second.label.slice(5)}.json`);
    await until('초안', () => fs.existsSync(draft) && fs.readFileSync(draft, 'utf8').includes('잠김'));
    assert.equal(await second.status(), '저장 실패');
    locker.exec('ROLLBACK');
    locker.close();
    await second.waitSaved();
    assert.ok(memoOf(second).content_text.endsWith('잠김'));
    await until('초안 정리', () => !fs.existsSync(draft));
  });

  await step('목록에서 검색해 닫은 포스트잇을 다시 연다', async () => {
    await app.invoke('show_list');
    const list = await app.window('list');
    await until('목록', () => list.js(`return document.querySelectorAll('.memo-row').length === 3`));
    if (shots) await list.shot(path.join(shots, 'list.png'));
    const found = await list.invoke('list_memos', { query: '세 번', trashed: false });
    assert.equal(found.length, 1);
    await list.js(`[...document.querySelectorAll('.memo-open')].find((b) => b.textContent.includes('세 번째')).click()`);
    await app.waitNotes(3);
    await app.invoke('show_settings');
    const settings = await app.window('settings');
    await until('설정', () => settings.js(`return document.querySelectorAll('.setting-shortcut').length === 3`));
    if (shots) await settings.shot(path.join(shots, 'settings.png'));
  });

  await step('내용을 모두 지우고 닫으면 휴지통으로 가며 복원할 수 있다', async () => {
    const third = await byText(await app.notes(), '세 번째');
    await third.js(`document.querySelector('.moa-tiptap-content').focus()`);
    await third.press('Control+a');
    await third.press('Backspace');
    await until('비움 안내', async () => (await third.status()) === '닫으면 휴지통');
    void third.click('button[aria-label="포스트잇 닫기"]').catch(() => {});
    await until('휴지통', () => memoOf(third).trashed_at !== null);
    assert.equal(memoOf(third).content_text, '세 번째 메모');
    await app.waitNotes(2);
    await app.invoke('restore_memo', { id: third.label.slice(5) });
    assert.equal(memoOf(third).trashed_at, null);
  });

  await step('포스트잇을 모두 닫아도 트레이에 남고, 다시 실행하면 새 메모가 열린다', async () => {
    for (const w of await app.windows()) {
      if (w.label.startsWith('note-')) void w.click('button[aria-label="포스트잇 닫기"]').catch(() => {});
      await sleep(300);
    }
    await until('모두 닫힘', async () => (await app.notes()).length === 0);
    assert.ok(app.alive());
    assert.equal(query('SELECT count(*) AS n FROM note_windows WHERE is_open = 1')[0].n, 0);
    await app.runAgain();
    await app.waitNotes(1);
    await app.quit();
  });

  await step('저장 파일이 온전하다', async () => {
    assert.equal(query('PRAGMA integrity_check')[0].integrity_check, 'ok');
    assert.deepEqual(query('PRAGMA foreign_key_check'), []);
    assert.equal(query('SELECT count(*) AS n FROM memos')[0].n, 3);
  });
}

try {
  await scenario();
  console.log(`\n${results.length}개 확인을 모두 통과했습니다.`);
  // Windows에서는 WebView가 파일을 늦게 놓을 수 있다.
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  process.exit(0);
} catch (err) {
  console.error(`\n✗ ${results.length + 1}번째 확인에서 실패했습니다.\n`, err);
  for (const [i, w] of (await app.windows().catch(() => [])).entries()) {
    console.error(w.label, await w.js('return document.body.innerText').catch(() => ''));
    if (shots) await w.shot(path.join(shots, `failed-${i}.png`)).catch(() => {});
  }
  console.error('자료 폴더:', dataDir);
  if (!process.env.CI) for (const pid of pids(binary)) process.kill(pid, 'SIGKILL');
  process.exit(1);
}
