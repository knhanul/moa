import { expect, test } from '@playwright/test';

const USERNAME = process.env.E2E_USER ?? 'admin';
const PASSWORD = process.env.E2E_PASS ?? 'TestPass1234!';
const VIEWPORTS = [360, 390, 412, 768, 1280, 1440, 1920];

test.describe('NUNI MOA 2.0 Web E2E', () => {
  test('core flows: login, create memo, reload persistence, 4-level hashtag folder, responsive viewports & screenshots', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');

    // 1. Login screen
    await expect(page.getByRole('heading', { name: '누니 모아' })).toBeVisible();
    await page.screenshot({ path: 'docs/screenshots/01-login-1280.png', fullPage: true });

    await page.getByPlaceholder('아이디 입력').fill(USERNAME);
    await page.getByPlaceholder('비밀번호 입력').fill(PASSWORD);
    await page.getByRole('button', { name: '로그인' }).click();

    // Wait for topbar search & new memo button
    await expect(page.getByRole('button', { name: '새 메모' }).first()).toBeVisible({ timeout: 10_000 });

    // 2. Create one-line memo + 4-level hashtag folder
    await page.getByRole('button', { name: '새 메모' }).first().click();
    const editor = page.locator('.moa-tiptap-content');
    await expect(editor).toBeVisible();
    const marker = `E2E 확인 메모 ${Date.now()}`;
    await editor.click();
    await editor.type(`${marker} #생활/부동산/트라움/201호`);
    await page.getByRole('button', { name: '메모 저장' }).click();

    await expect(page.getByText('저장되었습니다.')).toBeVisible({ timeout: 8_000 });

    // 3. Reload and confirm persistence
    await page.reload();
    await expect(page.getByText(marker).first()).toBeVisible({ timeout: 10_000 });

    // Verify '생활' folder appears in sidebar
    await expect(page.locator('.moa-sidebar').getByText('생활')).toBeVisible();

    // Open the saved memo and capture PC 3-pane screenshot
    await page.getByText(marker).first().click();
    await expect(page.locator('.moa-detail-pane')).toBeVisible();
    await page.screenshot({ path: 'docs/screenshots/02-pc-3pane-1280.png' });

    // 3b. Notion-style /slash quick insert menu
    await page.getByRole('button', { name: '새 메모' }).first().click();
    await expect(editor).toBeVisible();
    await editor.click();
    await editor.type('/');
    await expect(page.getByRole('listbox', { name: '블록 빠른 삽입' })).toBeVisible();
    await page.screenshot({ path: 'docs/screenshots/08-slash-menu-1280.png' });
    await editor.type('표');
    await page.keyboard.press('Enter');
    await expect(editor.locator('table')).toBeVisible();
    await expect(editor).not.toContainText('/표');

    // 4. Switch to gallery view and capture
    await page.getByRole('button', { name: '갤러리 보기' }).click();
    await page.screenshot({ path: 'docs/screenshots/03-gallery-1280.png' });
    await page.getByRole('button', { name: '리스트 보기' }).click();

    // 5. Open Settings -> Transfer tab and capture
    await page.getByRole('button', { name: '설정 및 관리' }).click();
    await page.getByRole('tab', { name: /가져오기\/내보내기/ }).click();
    await expect(page.getByText('내보내기 (수동 파일 교환)')).toBeVisible();
    await page.screenshot({ path: 'docs/screenshots/04-transfer-1280.png' });
    await page.getByRole('button', { name: '닫기' }).click();

    // 6. Check all 7 required viewports for horizontal overflow & visibility
    for (const width of VIEWPORTS) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(150);
      const overflow = await page.evaluate(() => {
        return document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
      });
      expect(overflow, `Horizontal overflow detected at ${width}px`).toBe(false);
    }

    // 7. Mobile (390px) screenshots: list, folders, editor
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    // Go back to list if in detail
    const backBtn = page.getByRole('button', { name: '목록으로 돌아가기' });
    if (await backBtn.isVisible()) await backBtn.click();
    await page.screenshot({ path: 'docs/screenshots/05-mobile-list-390.png' });

    await page.locator('.moa-bottom-nav').getByRole('button', { name: '폴더' }).click();
    await page.screenshot({ path: 'docs/screenshots/06-mobile-folders-390.png' });

    await page.locator('.moa-bottom-nav').getByRole('button', { name: '새 메모' }).click();
    await expect(page.getByRole('button', { name: '메모 저장' })).toBeVisible();
    await page.screenshot({ path: 'docs/screenshots/07-mobile-editor-390.png' });
  });
});
