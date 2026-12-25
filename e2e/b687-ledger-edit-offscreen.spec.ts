// B687: 地物一覧で名前を編集している行をホイールで画面の外へ送っても、入力した文字と焦点が残る。画面の外の行で
// F2 を押すと、その行までスクロールして入力欄が出る。
//
// ホイールで焦点が外れないこと、焦点を取った入力欄までスクロールすることは jsdom では分からないので、実アプリで見る。
//
//   npm run build && npx playwright test e2e/b687-ledger-edit-offscreen.spec.ts

import { expect, test, type Page } from '@playwright/test';

import { enterEditMode, launchApp, loadSyntheticProject } from './helpers';

/** 要素が一覧の器と縦に重なっている高さ（px）。`toBeVisible` は器の外の行も通す（教訓 5.62）。 */
async function shownHeight(page: Page, testid: string): Promise<number> {
  return page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    const box = document.querySelector('[data-testid="ledger-scroller"]');
    if (el === null || box === null) return -1;
    const r = el.getBoundingClientRect();
    const s = box.getBoundingClientRect();
    return Math.max(0, Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top));
  }, testid);
}

async function wheel(page: Page, deltaY: number): Promise<void> {
  await page.getByTestId('ledger-scroller').hover();
  await page.mouse.wheel(0, deltaY);
}

test('編集中の行をホイールで画面の外へ送っても入力が残り、画面の外の行でも F2 で編集できる', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp();
  try {
    await loadSyntheticProject(page, 300);
    await enterEditMode(page);
    const scroller = page.getByTestId('ledger-scroller');
    const row = page.locator('[data-testid^="feature-list-item-"]').first();
    const id = ((await row.getAttribute('data-testid')) ?? '').slice('feature-list-item-'.length);
    const box = page.getByTestId(`ledger-name-input-${id}`);

    // 行を選んでから、一覧を下へ送って F2 を押す。入力欄が画面に入る。
    await row.click();
    await expect(page.getByTestId('app-active-feature')).toHaveText(id);
    await wheel(page, 3000);
    await expect(page.getByTestId(`ledger-row-${id}`)).toHaveCount(0);
    await page.keyboard.press('F2');
    await expect(box).toBeFocused();
    await expect.poll(() => shownHeight(page, `ledger-name-input-${id}`)).toBeGreaterThan(10);

    // 入力の途中でホイールで送る。
    await box.fill('入力中の名前');
    await wheel(page, 3000);
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
    await expect.poll(() => shownHeight(page, `ledger-name-input-${id}`)).toBe(0);
    await expect(box).toBeFocused();
    await expect(box).toHaveValue('入力中の名前');

    // 戻しても入力が残っていて、そのまま確定できる。
    await wheel(page, -10_000);
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
    await expect.poll(() => shownHeight(page, `ledger-name-input-${id}`)).toBeGreaterThan(10);
    await expect(box).toHaveValue('入力中の名前');
    await box.press('Enter');
    await expect(page.getByTestId(`feature-list-item-${id}`)).toContainText('入力中の名前');
  } finally {
    await app.close();
  }
});
