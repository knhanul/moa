import { expect, test, type Page } from '@playwright/test';

const USERNAME = process.env.E2E_USER ?? 'admin';
const PASSWORD = process.env.E2E_PASS ?? 'TestPass1234!';

const editorOf = (page: Page) => page.locator('.moa-tiptap-content');
const saved = (page: Page) => expect(page.getByRole('button', { name: '메모 저장' })).toHaveText(/저장됨/, { timeout: 10_000 });

async function writeMemo(page: Page, text: string) {
  await page.getByRole('button', { name: '새 메모' }).first().click();
  await editorOf(page).click();
  await page.keyboard.type(text);
  await saved(page);
}

// 오픈클로가 없는 서버에서도 돌도록 AI 사용 가능 여부와 답만 바꾼다. 저장은 실제 서버에 한다.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/auth/{me,login}', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    if (body.capabilities) body.capabilities.aiAvailable = true;
    await route.fulfill({ response: res, json: body });
  });
  await page.goto('/');
  await page.getByPlaceholder('아이디 입력').fill(USERNAME);
  await page.getByPlaceholder('비밀번호 입력').fill(PASSWORD);
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page.getByRole('button', { name: '새 메모' }).first()).toBeVisible({ timeout: 10_000 });
  await page.evaluate(async () => {
    const me = await (await fetch('/api/v1/auth/me')).json();
    await fetch('/api/v1/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken },
      body: JSON.stringify({ aiEnabled: false, externalAiConsent: false }),
    });
  });
  await page.reload();
});

test('미분류 정리: 동의한 뒤 제안을 고치고, 고른 것만 적용한다', async ({ page }) => {
  const id = Date.now();
  await writeMemo(page, `정리할 메모 ${id}`);
  await writeMemo(page, `그대로 둘 메모 ${id}`);
  await page.route('**/api/v1/ai/organize', async (route) => {
    const { memoIds } = route.request().postDataJSON() as { memoIds: string[] };
    const items = [];
    for (const memoId of memoIds) {
      const memo = await (await page.request.get(`/api/v1/memos/${memoId}?touch=false`)).json();
      const mine = memo.title === `정리할 메모 ${id}`;
      items.push({
        memoId, revision: memo.revision, currentTitle: memo.title, preview: '', title: mine ? `새 제목 ${id}` : null, folder: null, tags: mine ? [`태그${id}`, `뺄것${id}`] : [],
      });
    }
    await route.fulfill({ json: { items, skipped: [] } });
  });

  await page.locator('.moa-sidebar').getByRole('button', { name: /미분류/ }).click();
  await page.getByRole('button', { name: '미분류 정리' }).click();
  const dialog = page.getByRole('dialog', { name: '미분류 정리' });
  await dialog.getByRole('button', { name: '동의하고 사용' }).click();
  await dialog.getByRole('button', { name: '제안받기' }).click();
  const item = dialog.locator('.moa-ai-item').filter({ hasText: `정리할 메모 ${id}` });
  await expect(item).toBeVisible();
  await expect(item.getByRole('checkbox').first()).not.toBeChecked();
  await item.getByLabel('폴더', { exact: true }).fill(`업무/정리${id}`);
  await expect(item).toContainText('폴더를 새로 만듭니다');
  await item.getByLabel(`#뺄것${id}`).uncheck();
  await dialog.getByRole('button', { name: '고른 1개 적용' }).click();
  await expect(dialog.getByText('1개를 정리했습니다.')).toBeVisible();
  await dialog.getByRole('button', { name: '닫기' }).click();

  await expect(page.locator('.moa-list-col').getByText(`그대로 둘 메모 ${id}`)).toBeVisible();
  await expect(page.locator('.moa-list-col').getByText(`새 제목 ${id}`)).toHaveCount(0);
  await page.locator('.moa-sidebar').getByRole('button', { name: /^전체/ }).click();
  await page.locator('.moa-list-col').getByText(`새 제목 ${id}`).click();
  await expect(page.locator('.moa-chip-bar')).toContainText(`업무/정리${id}`);
  await expect(page.locator('.moa-chip-bar')).toContainText(`태그${id}`);
  await expect(page.locator('.moa-chip-bar')).not.toContainText(`뺄것${id}`);
  await expect(editorOf(page)).toHaveText(`정리할 메모 ${id}`);
});

test('요약: 고쳐서 메모 끝에 넣고, 제목은 그대로다', async ({ page }) => {
  const id = Date.now();
  await writeMemo(page, `요약할 메모 ${id}`);
  await page.route('**/ai/summary', (route) => route.fulfill({ json: { summary: '첫 줄\n<b>둘째</b> 줄', truncated: false } }));
  await page.getByRole('button', { name: '더보기' }).click();
  await page.getByRole('menuitem', { name: 'AI 요약' }).click();
  const dialog = page.getByRole('dialog', { name: 'AI 요약' });
  await dialog.getByRole('button', { name: '동의하고 사용' }).click();
  await expect(dialog.getByLabel('요약 내용')).toHaveValue('첫 줄\n<b>둘째</b> 줄');
  await dialog.getByRole('button', { name: '메모 끝에 넣기' }).click();
  await expect(editorOf(page).locator('blockquote')).toContainText('<b>둘째</b> 줄');
  await expect(editorOf(page).locator('p').first()).toHaveText(`요약할 메모 ${id}`);
  await saved(page);
  await page.reload();
  await page.locator('.moa-list-col').getByText(`요약할 메모 ${id}`).first().click();
  await expect(editorOf(page).locator('blockquote')).toContainText('첫 줄');
});
