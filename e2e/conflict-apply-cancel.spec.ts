// B490: 重なりの解決の［適用］の計算が進んでいる間も、［キャンセル］と Esc で取りやめられる。計算は
// 区切りごとに画面側へ制御を譲るので、実際のクリックとキー入力が計算の途中に届くことを実際の
// アプリで確認する。描きかけを持たない操作（面・頂点の移動・頂点の削除・存続期間の編集）では、
// 操作の前の状態へ戻る。

import { expect, test, type Page } from '@playwright/test';

import { RESOLVED_STRINGS } from '../src/ui/conflict/strings';

import {
  armAddAreaTool,
  drawFace,
  enterEditMode,
  jumpToYear,
  launchApp,
  loadProject,
  worldToClient,
  type ScreenPoint,
} from './helpers';
import { EDITS, pauseCalculation, writeProject } from './many-anchors';

/** b の左半分に重なる面を描き、優先する側を選ぶ所まで進める。 */
async function openConflict(page: Page): Promise<void> {
  await jumpToYear(page, 1000);
  await enterEditMode(page);
  await armAddAreaTool(page);
  const corners: ScreenPoint[] = [];
  for (const [lon, lat] of [[-100, 60], [-25, 60], [-25, -60], [-100, -60]] as const) {
    const p = await worldToClient(page, { lon, lat });
    corners.push([p.x, p.y]);
  }
  await drawFace(page, corners, { name: '新しい面', waitForSelection: false });
  await expect(page.getByTestId('conflict-dialog')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('policy-choice-option').first().locator('input').check();
}

for (const how of ['キャンセルのボタン', 'Esc'] as const) {
  test(`B490: ［適用］の計算が進んでいる間に${how}で取りやめると、描いた点へ戻り、記録は増えない`, async () => {
    const path = writeProject();
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await openConflict(page);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
      const cancel = (await page.getByTestId('conflict-cancel').boundingBox())!;
      // 計算を最初の譲りで止めてから取りやめる。止めないと、進みの表示が見える間に
      // クリックが届くかが計算の速さに依る。
      const resume = await pauseCalculation(page);
      await page.getByTestId('conflict-apply').click();
      await expect(page.getByTestId('conflict-progress')).toBeVisible();
      if (how === 'Esc') await page.keyboard.press('Escape');
      else await page.mouse.click(cancel.x + cancel.width / 2, cancel.y + cancel.height / 2);

      await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
      await expect(page.getByTestId('statusbar-result')).toContainText(RESOLVED_STRINGS.cancelledBackToDrawing);
      await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
      await resume();
      // 残りの計算が最後まで走る形だと、この間に記録される。
      await page.waitForTimeout(2_000);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
    } finally {
      await app.close();
    }
  });
}

for (const edit of EDITS) {
  test(`B490: ${edit.name}で［適用］の計算が進んでいる間に取りやめると、記録は増えず、もう一度行うと 1 手で記録される`, async () => {
    const path = writeProject(edit.other());
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, edit.year);
      await edit.run(page);
      const dialog = page.getByTestId('conflict-dialog');
      await expect(dialog).toBeVisible({ timeout: 30_000 });
      if (await page.getByTestId('conflict-guide').isVisible()) await page.getByTestId('conflict-guide-close').click();
      // b を残し、a を削る。
      await page.getByRole('radio', { name: /leaf-b/ }).first().check();
      const cancel = (await page.getByTestId('conflict-cancel').boundingBox())!;
      // 計算を最初の譲りで止めてから取りやめる。止めないと、進みの表示が見える間に
      // クリックが届くかが計算の速さに依る。
      const resume = await pauseCalculation(page);
      await page.getByTestId('conflict-apply').click();
      await expect(page.getByTestId('conflict-progress')).toBeVisible();
      await page.mouse.click(cancel.x + cancel.width / 2, cancel.y + cancel.height / 2);
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('statusbar-result')).toContainText(RESOLVED_STRINGS.cancelled);
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      await resume();
      // 残りの計算が最後まで走る形だと、この間に記録される。
      await page.waitForTimeout(2_000);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');

      await edit.run(page);
      await expect(dialog).toBeVisible({ timeout: 30_000 });
      await page.getByRole('radio', { name: /leaf-b/ }).first().check();
      await page.getByTestId('conflict-apply').click();
      await expect(dialog).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByTestId('app-can-undo')).toHaveText('1');
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
    } finally {
      await app.close();
    }
  });
}
