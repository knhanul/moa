import { expect, test, type Page } from '@playwright/test';

const USERNAME = process.env.E2E_USER ?? 'admin';
const PASSWORD = process.env.E2E_PASS ?? 'TestPass1234!';

const editorOf = (page: Page) => page.locator('.moa-tiptap-content');
const saveButton = (page: Page) => page.getByRole('button', { name: '메모 저장' });
const saved = (page: Page) => expect(saveButton(page)).toHaveText(/저장됨$/, { timeout: 10_000 });
const listItem = (page: Page, text: string) => page.locator('.moa-list-col').getByText(text).first();

async function startMemo(page: Page, text: string) {
  await page.getByRole('button', { name: '새 메모' }).first().click();
  await editorOf(page).click();
  await page.keyboard.type(text);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByPlaceholder('아이디 입력').fill(USERNAME);
  await page.getByPlaceholder('비밀번호 입력').fill(PASSWORD);
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page.getByRole('button', { name: '새 메모' }).first()).toBeVisible({ timeout: 10_000 });
});

test('saves by itself without moving the cursor or losing text typed during a slow save', async ({ page }) => {
  // Every save takes 1.5s, so typing overlaps with it
  await page.route('**/api/v1/memos{,/*}', async (route) => {
    if (route.request().method() !== 'GET') await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  const id = Date.now();
  await startMemo(page, `자동 ${id} 끝`);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(saveButton(page)).toHaveText('저장 중…', { timeout: 5000 });
  await page.keyboard.type(' 가운데', { delay: 400 }); // continues through the creation of the memo
  await expect(saveButton(page)).toHaveText('저장 중…', { timeout: 5000 });
  await page.keyboard.type('에 추가');
  await saved(page);
  await expect(editorOf(page)).toHaveText(`자동 ${id} 가운데에 추가 끝`);
  await expect(editorOf(page)).toBeFocused();

  await page.reload();
  await listItem(page, `자동 ${id}`).click();
  await expect(editorOf(page)).toHaveText(`자동 ${id} 가운데에 추가 끝`);
});

test('leaving a memo right after typing saves it, and typed #tags become folders only then', async ({ page }) => {
  const id = Date.now();
  await startMemo(page, `떠나기 ${id}`);
  await saved(page);
  await page.keyboard.type(` #반쯤${id}`);
  await page.keyboard.press('Escape'); // close tag suggestions
  await saved(page);
  await expect(page.locator('.moa-sidebar').getByText(`반쯤${id}`)).toHaveCount(0);
  await page.keyboard.type(' 바로');
  await startMemo(page, `다음 메모 ${id}`);
  await expect(page.locator('.moa-sidebar').getByText(`반쯤${id}`)).toBeVisible({ timeout: 10_000 });
  await saved(page);
  await listItem(page, `떠나기 ${id}`).click();
  await expect(editorOf(page)).toContainText('바로');
});

test('opening a memo and clicking in it changes nothing', async ({ page }) => {
  const id = Date.now();
  await startMemo(page, `읽기만 ${id}`);
  await page.keyboard.press('Enter');
  await page.keyboard.type('/구분선');
  await page.keyboard.press('Enter');
  await saved(page);
  await page.reload();
  let writes = 0;
  page.on('request', (r) => {
    if (r.method() === 'PUT') writes += 1;
  });
  await listItem(page, `읽기만 ${id}`).click();
  await editorOf(page).click();
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(3000);
  await startMemo(page, `비교 ${id}`);
  await saved(page);
  expect(writes).toBe(0);
});

test('keeps text while offline, retries, and survives closing the tab', async ({ page, context }) => {
  const id = Date.now();
  await startMemo(page, `연결 ${id}`);
  await saved(page);
  await context.setOffline(true);
  await page.keyboard.type(' 끊긴 동안');
  await expect(saveButton(page)).toContainText('연결 끊김', { timeout: 10_000 });
  await page.keyboard.type(' 계속');
  await context.setOffline(false);
  await saved(page);

  await page.route('**/api/v1/memos/*', (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
  await page.keyboard.type(' 닫기 직전');
  await expect(saveButton(page)).toContainText('연결 끊김', { timeout: 10_000 });
  page.on('dialog', (d) => void d.accept()); // "leave site?" warning
  const tab = await context.newPage();
  await page.close();
  await tab.goto('/');
  await listItem(tab, `연결 ${id}`).click();
  await expect(editorOf(tab)).toHaveText(`연결 ${id} 끊긴 동안 계속 닫기 직전`);
  await saved(tab);
});

test('stops on a conflict, and the replaced content can be restored from history', async ({ page, context }) => {
  const id = Date.now();
  await startMemo(page, `충돌 ${id}`);
  await saved(page);
  const other = await context.newPage();
  await other.goto('/');
  await listItem(other, `충돌 ${id}`).click();
  await editorOf(other).click();
  await other.keyboard.press('End');
  await other.keyboard.type(' 다른 기기');
  await saved(other);

  await page.bringToFront();
  await editorOf(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' 이 기기');
  await expect(page.getByText('동시 수정 충돌')).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: '내 내용으로 덮어쓰기' }).click();
  await saved(page);
  await expect(editorOf(page)).toHaveText(`충돌 ${id} 이 기기`);

  await page.getByRole('button', { name: '더보기' }).click();
  await page.getByRole('menuitem', { name: '수정 기록' }).click();
  const dialog = page.getByRole('dialog', { name: '수정 기록' });
  await dialog.getByText('다른 기기').first().click();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/history.png` });
  await dialog.getByRole('button', { name: '이 내용으로 되돌리기' }).click();
  await expect(editorOf(page)).toHaveText(`충돌 ${id} 다른 기기`);
  await saved(page);
});

test('a save during Korean composition does not break the syllable being typed', async ({ page, context }) => {
  const id = Date.now();
  await startMemo(page, `조합 ${id} `);
  const cdp = await context.newCDPSession(page);
  const compose = (text: string) =>
    cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await compose('ㅎ');
  await compose('하');
  await saved(page); // created and saved while the syllable is still open
  await compose('한');
  await cdp.send('Input.insertText', { text: '한' });
  await compose('글');
  await cdp.send('Input.insertText', { text: '글' });
  await saved(page);
  await expect(editorOf(page)).toHaveText(`조합 ${id} 한글`);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/pc.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/mobile.png` });
    await context.setOffline(true);
    await page.keyboard.type('!');
    await expect(saveButton(page)).toContainText('연결 끊김', { timeout: 10_000 });
    await page.setViewportSize({ width: 360, height: 700 });
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/mobile-off.png` });
  }
});

/** Opens an empty memo in "최근 열람" and makes a folder to use in it. */
async function setupFolder(page: Page, name: string) {
  page.once('dialog', (d) => void d.accept(name));
  await page.getByRole('button', { name: '새 폴더 만들기' }).click();
  await expect(page.locator('.moa-tree-row').getByText(name)).toBeVisible();
  await page.locator('.moa-nav-item', { hasText: '최근 열람' }).click();
}
const chips = (page: Page) => page.locator('.moa-chip-bar .moa-tag-chip');

test('a folder typed as #tag stays when typing goes on during Ctrl+S', async ({ page }) => {
  await page.route('**/api/v1/memos/*', async (route) => {
    if (route.request().method() === 'PUT') await new Promise((r) => setTimeout(r, 500));
    await route.continue();
  });
  const id = Date.now();
  await setupFolder(page, `글자${id}`);
  await startMemo(page, `이어쓰기 ${id}`);
  await expect(saveButton(page)).toHaveText('미분류에 저장됨', { timeout: 10_000 });
  await expect(listItem(page, `이어쓰기 ${id}`)).toBeVisible(); // new memos show in "최근 열람"
  await page.keyboard.type(` #글자${id} `);
  await page.keyboard.press('Control+s');
  await expect(saveButton(page)).toHaveText('저장 중…');
  await page.keyboard.type('계속');
  await expect(chips(page)).toHaveText(`글자${id}`);
  await expect(saveButton(page)).toHaveText('저장됨', { timeout: 10_000 });
  await page.reload();
  await listItem(page, `이어쓰기 ${id}`).click();
  await expect(chips(page)).toHaveText(`글자${id}`);
  await expect(editorOf(page)).toContainText('계속');
});

test('a folder dragged from the sidebar onto the memo is assigned to it', async ({ page }) => {
  const id = Date.now();
  await setupFolder(page, `끌기${id}`);
  await startMemo(page, `놓을 메모 ${id}`);
  const row = page.locator('.moa-tree-row', { hasText: `끌기${id}` });
  await row.hover();
  await page.mouse.down();
  const box = (await editorOf(page).boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 40, { steps: 8 });
  await expect(page.locator('.moa-detail-pane.folder-over')).toBeVisible();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/drag.png` });
  await page.mouse.up();
  await expect(page.locator('.moa-detail-pane.folder-over')).toHaveCount(0);
  await expect(chips(page)).toHaveText(`끌기${id}`);
  await expect(saveButton(page)).toHaveText('저장됨', { timeout: 10_000 });
  await expect(editorOf(page)).toHaveText(`놓을 메모 ${id}`); // nothing is inserted into the text
  await row.locator('.moa-tree-label').click();
  await expect(listItem(page, `놓을 메모 ${id}`)).toBeVisible();
});
