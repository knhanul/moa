/**
 * 실제로 빌드한 앱을 띄워 창마다 조작한다.
 * - Windows: WebView2의 원격 디버깅(CDP)에 Playwright로 붙는다.
 * - Linux: WebKitWebDriver를 쓴다. 개발 중 확인용이며 제품은 Windows용이다.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const WINDOWS = process.platform === 'win32';
const EDITOR = '.moa-tiptap-content';

export async function until(what, check, timeout = 15_000) {
  const end = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      last = await check();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    if (Date.now() > end) throw new Error(`시간 초과: ${what} (마지막 값: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
    await sleep(80);
  }
}

export class App {
  constructor(binary, dataDir) {
    this.binary = binary;
    this.env = { ...process.env, MOA_DATA_DIR: dataDir };
  }

  async start() {
    this.driver = WINDOWS ? new Cdp(this) : new WebDriver(this);
    await this.driver.start();
    await until('첫 창', async () => (await this.windows()).length > 0, 60_000);
    return this;
  }

  /** 준비된 창 목록. 각 창은 label, js, type, press, click, shot을 가진다. */
  async windows() {
    const all = await this.driver.windows();
    return all.filter((w) => w.label);
  }

  async notes() {
    const notes = (await this.windows()).filter((w) => w.label.startsWith('note-'));
    const ready = [];
    for (const n of notes) if (await n.js(`return !!document.querySelector('${EDITOR}')`).catch(() => false)) ready.push(n);
    return ready;
  }

  async waitNotes(count) {
    return until(`포스트잇 ${count}개`, async () => {
      const notes = await this.notes();
      return notes.length === count && notes;
    }, 40_000);
  }

  async window(label) {
    return until(`${label} 창`, async () => (await this.windows()).find((w) => w.label === label));
  }

  async invoke(cmd, args = {}) {
    const [w] = await this.windows();
    return w.invoke(cmd, args);
  }

  alive() {
    return pids(this.binary).length > 0;
  }

  /** 트레이의 "완전 종료"와 같은 길 */
  async quit() {
    // 응답이 오기 전에 창이 사라질 수 있다.
    void this.invoke('quit_app').catch(() => {});
    await until('앱 종료', () => !this.alive(), 20_000);
    await this.driver.stop();
  }

  async kill() {
    for (const pid of pids(this.binary)) process.kill(pid, 'SIGKILL');
    await until('강제 종료', () => !this.alive());
    await this.driver.stop();
  }

  /** 두 번째 실행. 먼저 실행된 앱에 넘기고 스스로 끝나야 한다. */
  async runAgain() {
    const child = spawn(this.binary, [], { env: this.env, stdio: 'ignore' });
    return Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      sleep(15_000).then(() => {
        child.kill();
        throw new Error('두 번째 실행이 끝나지 않았습니다.');
      }),
    ]);
  }
}

export function pids(binary) {
  const name = path.basename(binary);
  try {
    if (WINDOWS) {
      const out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
      return [...out.matchAll(/^"[^"]+","(\d+)"/gm)].map((m) => Number(m[1]));
    }
    return execFileSync('pgrep', ['-x', name], { encoding: 'utf8' }).trim().split('\n').map(Number)
      .filter((pid) => !fs.readFileSync(`/proc/${pid}/stat`, 'utf8').includes(') Z '));
  } catch {
    return [];
  }
}

const INVOKE = 'return window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])';
const LABEL = 'return window.__TAURI_INTERNALS__?.metadata?.currentWebview?.label ?? null';

class Window {
  invoke(cmd, args = {}) {
    return this.js(INVOKE, cmd, args);
  }
  html() {
    return this.js(`return document.querySelector('${EDITOR}').innerHTML`);
  }
  text() {
    return this.js(`return document.querySelector('${EDITOR}').innerText`);
  }
  status() {
    return this.js(`return document.querySelector('.moa-save-btn span').textContent`);
  }
  waitSaved() {
    return until('저장됨 표시', async () => (await this.status()) === '저장됨');
  }
}

// ---------------------------------------------------------------- Windows

class Cdp {
  constructor(app) {
    this.app = app;
    this.port = 9333;
  }

  async start() {
    const { chromium } = await import('@playwright/test');
    this.chromium = chromium;
    // 관리자 권한으로 실행하면 WebView2가 이 변수를 무시한다. 그때는 HKLM 정책으로 넘긴다(워크플로 참고).
    const args = `--remote-debugging-port=${this.port}`;
    spawn(this.app.binary, [], {
      env: { ...this.app.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: args },
      stdio: 'ignore',
    }).unref();
    await this.connect();
  }

  async connect() {
    this.browser = await until('WebView2 연결', () => this.chromium.connectOverCDP(`http://127.0.0.1:${this.port}`), 60_000);
  }

  async windows() {
    if (!this.browser?.isConnected()) await this.connect();
    const pages = this.browser.contexts().flatMap((c) => c.pages());
    const windows = [];
    for (const page of pages) {
      const w = new CdpWindow(page);
      w.label = await w.js(LABEL).catch(() => null);
      windows.push(w);
    }
    return windows;
  }

  async stop() {
    await this.browser?.close().catch(() => {});
  }
}

class CdpWindow extends Window {
  constructor(page) {
    super();
    this.page = page;
    page.setDefaultTimeout(10_000);
  }
  js(body, ...args) {
    return this.page.evaluate(([b, a]) => new Function(b).apply(null, a), [body, args]);
  }
  async type(text) {
    await this.page.focus(EDITOR);
    await this.page.keyboard.press('Control+End');
    await this.page.keyboard.type(text);
  }
  press(combo) {
    return this.page.keyboard.press(combo);
  }
  click(selector) {
    return this.page.click(selector);
  }
  async shot(file) {
    await this.page.screenshot({ path: file });
  }
  /** 두벌식으로 치는 것처럼 조합 중인 글자를 바꿔 가다가 확정한다. */
  async compose(steps, final) {
    const cdp = await this.page.context().newCDPSession(this.page);
    for (const text of steps) {
      await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      await sleep(60);
    }
    await cdp.send('Input.insertText', { text: final });
    await cdp.detach();
  }
}

// ---------------------------------------------------------------- Linux

const KEYS = { Control: '\uE009', Shift: '\uE008', Enter: '\uE007', End: '\uE010', Backspace: '\uE003' };

class WebDriver {
  constructor(app) {
    this.app = app;
    this.queue = Promise.resolve();
  }

  async call(method, url, body) {
    const res = await fetch(`http://127.0.0.1:4460${url}`, { method, body: body && JSON.stringify(body) });
    const { value } = await res.json();
    if (value?.error) throw new Error(`${value.error}: ${value.message}`);
    return value;
  }

  async start() {
    this.process = spawn('WebKitWebDriver', ['--port=4460'], {
      env: { ...this.app.env, TAURI_AUTOMATION: 'true', TAURI_WEBVIEW_AUTOMATION: 'true' },
      stdio: 'ignore',
    });
    await until('WebKitWebDriver', () => this.call('GET', '/status'));
    const session = await this.call('POST', '/session', {
      capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: this.app.binary, args: [] } } },
    });
    this.base = `/session/${session.sessionId}`;
    await this.call('POST', `${this.base}/timeouts`, { script: 20_000 });
  }

  async windows() {
    const handles = await this.call('GET', `${this.base}/window/handles`);
    const windows = [];
    for (const handle of handles) {
      const w = new DriverWindow(this, handle);
      w.label = await w.js(LABEL).catch(() => null);
      windows.push(w);
    }
    return windows;
  }

  async stop() {
    this.process.kill('SIGKILL');
    await sleep(200);
  }
}

class DriverWindow extends Window {
  constructor(driver, handle) {
    super();
    this.driver = driver;
    this.handle = handle;
  }
  /** 창 고르기와 명령 사이에 다른 창의 명령이 끼어들지 않도록 차례대로 보낸다. */
  call(method, url, body) {
    const turn = this.driver.queue.then(async () => {
      await this.driver.call('POST', `${this.driver.base}/window`, { handle: this.handle });
      return this.driver.call(method, this.driver.base + url, body);
    });
    this.driver.queue = turn.catch(() => {});
    return turn;
  }
  async js(body, ...args) {
    const script = `const done = arguments[arguments.length - 1];
      const args = Array.prototype.slice.call(arguments, 0, -1);
      Promise.resolve().then(() => (function () { ${body} }).apply(null, args))
        .then((v) => done({ v }), (e) => done({ e: e?.message ?? JSON.stringify(e) }));`;
    const result = await this.call('POST', '/execute/async', { script, args });
    if (result.e !== undefined) throw new Error(result.e);
    return result.v;
  }
  async element(selector) {
    return Object.values(await this.call('POST', '/element', { using: 'css selector', value: selector }))[0];
  }
  async type(text) {
    await this.js(`document.querySelector('${EDITOR}').focus()`);
    await this.press('Control+End');
    await this.keys([...text].flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]));
  }
  async press(combo) {
    const keys = combo.split('+').map((k) => KEYS[k] ?? k);
    await this.keys([
      ...keys.map((value) => ({ type: 'keyDown', value })),
      ...keys.toReversed().map((value) => ({ type: 'keyUp', value })),
    ]);
  }
  keys(actions) {
    return this.call('POST', '/actions', { actions: [{ type: 'key', id: 'keyboard', actions }] });
  }
  async click(selector) {
    await this.call('POST', `/element/${await this.element(selector)}/click`, {});
  }
  async shot(file) {
    fs.writeFileSync(file, Buffer.from(await this.call('GET', '/screenshot'), 'base64'));
  }
}
