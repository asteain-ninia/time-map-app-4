// B490: 面の移動・頂点の移動・頂点の削除の最初の計算は区切って進み、その間も画面が応える。
// 計算が長いときだけ進みの表示が出て、Esc で動かす前へ戻る。すぐ終わる計算では何も出ない。

import { expect, test, type Page } from '@playwright/test';

import { PROCESS_PROGRESS_STRINGS } from '../src/ui/shell/strings';

import { jumpToYear, launchApp, loadProject, worldToClient } from './helpers';
import { EDITS, writeProject } from './many-anchors';

const DIRECT_EDITS = EDITS.filter((edit) => edit.name !== '存続期間の編集');

/** 計算の間に Ctrl+Z と Esc の両方を届ける長さになる、歴史の錨の数。 */
const LONG = 8000;

/** 進みの表示が一度でも描かれたかを、これから先の全部の描き替えで見る。 */
async function watchProcess(page: Page): Promise<() => Promise<boolean>> {
  await page.evaluate(() => {
    document.body.dataset['processSeen'] = 'false';
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="edit-process"]') !== null) document.body.dataset['processSeen'] = 'true';
    }).observe(document.body, { childList: true, subtree: true });
  });
  return async () => (await page.locator('body').getAttribute('data-process-seen')) === 'true';
}

for (const edit of DIRECT_EDITS) {
  test(`B490: ${edit.name}の計算中は、ほかの操作を受けずに断り、Esc で取りやめると記録されない`, async () => {
    const path = writeProject(edit.other(), LONG);
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, edit.year);
      const panel = page.getByTestId('edit-process');
      const status = page.getByTestId('statusbar-result');

      await edit.run(page);
      await expect(panel).toBeAttached({ timeout: 5_000 });
      // 離した後にマウスを動かし、何も無い所を押しても、計算も選択も変わらない。
      const empty = await worldToClient(page, { lon: 100, lat: 40 });
      await page.mouse.move(empty.x, empty.y, { steps: 3 });
      await page.mouse.click(empty.x, empty.y);
      await expect(status).toContainText(PROCESS_PROGRESS_STRINGS.busyEdit);
      await page.keyboard.press('Control+z');
      await expect(status).toContainText(PROCESS_PROGRESS_STRINGS.busyEdit);
      await expect(panel).toBeAttached();
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await expect(status).toContainText(PROCESS_PROGRESS_STRINGS.cancelledEdit);
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      // 残りの計算が最後まで走る形だと、この間に重なりの解決の画面が出る。
      await page.waitForTimeout(2_000);
      await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');

      // 取りやめた後は同じ所をつかめる（動かす前の形へ戻っている）。今度は最後まで待つ。
      await edit.run(page);
      await expect(page.getByTestId('conflict-dialog')).toBeVisible({ timeout: 30_000 });
      await expect(panel).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test(`B490: ${edit.name}の計算がすぐ終わるときは、進みの表示が一度も出ない`, async () => {
    const path = writeProject(edit.other(), 1);
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, edit.year);
      const seen = await watchProcess(page);
      await edit.run(page);
      await expect(page.getByTestId('conflict-dialog')).toBeVisible({ timeout: 30_000 });
      expect(await seen()).toBe(false);
    } finally {
      await app.close();
    }
  });
}
