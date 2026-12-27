// B735: 右サイドバーの［この錨を削除］と［保存］が拒否されたとき、欄を下へスクロールしていても理由の
// 全体が見えるようにする。
import { expect, test, type Locator } from '@playwright/test';

import {
  enterEditMode,
  jumpToYear,
  launchApp,
  loadSyntheticNested,
  openPropertySection,
  resizeWindow,
} from './helpers';

/** 合成の入れ子の上位領域。 */
const PARENT_ID = 'syn-nest-parent';

/** 要素の全体が、窓とスクロールする祖先の見える範囲の中にあり、手前に出ているか。 */
const fullyVisible = (locator: Locator): Promise<boolean> =>
  locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    let [top, bottom] = [0, window.innerHeight];
    for (let p = el.parentElement; p !== null; p = p.parentElement) {
      if (getComputedStyle(p).overflowY === 'visible') continue;
      const box = p.getBoundingClientRect();
      top = Math.max(top, box.top);
      bottom = Math.min(bottom, box.bottom);
    }
    const inside = r.height > 0 && r.top >= top - 0.5 && r.bottom <= bottom + 0.5;
    const front = [r.top + 3, r.bottom - 3].every((y) => {
      const hit = document.elementFromPoint(r.left + 6, y);
      return hit !== null && el.contains(hit);
    });
    return inside && front;
  });

for (const size of [
  { width: 800, height: 600 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
]) {
  const label = `${String(size.width)}×${String(size.height)}`;

  test(`B735: ${label} で、歴史の錨の削除と保存の断りの全体が見える`, async () => {
    const { app, page } = await launchApp();
    try {
      await resizeWindow(app, page, size.width, size.height);
      // 上位領域の開始年を 900 年へ動かすと、900〜1000 年は末端地物、1000 年からは集約地物になる。1000 年の錨は、
      // 削除すると下位領域のある年を末端地物の記録が覆うので断られる。
      await loadSyntheticNested(page, 3, [1000]);
      await enterEditMode(page);
      await jumpToYear(page, 1000);
      await page.getByTestId(`feature-list-item-${PARENT_ID}`).click();
      await page.getByTestId('sidebar-tab-properties').click();
      await openPropertySection(page, 'anchor-section');
      await page.locator('[data-testid^="anchor-interval-summary-"]').first().click();
      const start = page.locator('[data-testid^="anchor-interval-start-"][data-testid$="-year"]').first();
      await start.fill('900');
      await page.getByTestId('save-button').click();
      await expect(page.locator('[data-testid^="anchor-row-"]')).toHaveCount(2);
      if (!(await start.isVisible())) {
        await page.locator('[data-testid^="anchor-interval-summary-"]').first().click();
      }
      await expect(start).toHaveValue('1000');
      await page.locator('[data-testid^="anchor-interval-delete-"]').first().click();
      const confirm = page.getByTestId('anchor-delete-impact-confirm');
      const refusal = page.getByTestId('save-message');
      await expect(confirm.or(refusal).first()).toBeAttached();
      if (await confirm.isVisible()) await confirm.click();

      await expect(refusal).toContainText('できません');
      await expect.poll(() => fullyVisible(refusal), { message: `${label}: 削除の断り` }).toBe(true);

      // ［保存］の断り（開始年が空）も同じ場所に出て、全体が見える。
      await start.fill('');
      await page.getByTestId('save-button').click();
      await expect(refusal).toContainText('年を入力してください');
      await expect.poll(() => fullyVisible(refusal), { message: `${label}: 保存の断り` }).toBe(true);
    } finally {
      await app.close();
    }
  });
}
