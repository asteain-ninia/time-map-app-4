// B490: 重なりの解決の［適用］の計算が進んでいる間も、［キャンセル］と Esc で取りやめられる。
// 計算は区切りごとに画面へ譲るので、本物のクリックと打鍵が計算の途中に届くことを実アプリで見る。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { RESOLVED_STRINGS } from '../src/ui/conflict/strings';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';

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

/** 描く面と重なる面の歴史の錨の数。効く年ごとに重なりを見るので、多いほど計算が長くなる。 */
const ANCHORS = 2000;

function writeProject(): string {
  const entries = Array.from({ length: ANCHORS }, (_, i) => {
    // 描く面と重ならない側の辺だけを、年ごとに少しずつ動かす。
    const tile = leafTile('b', -40, -20, 30 + (i % 50) * 0.1, 40);
    return { year: 1000 + i, features: [tile.feature], vertices: tile.vertices };
  });
  const path = test.info().outputPath('conflict-apply-cancel.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories: [history('b', entries)] }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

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
      await page.getByTestId('conflict-apply').click();
      await page.getByTestId('conflict-progress').waitFor({ state: 'visible' });
      if (how === 'Esc') await page.keyboard.press('Escape');
      else await page.mouse.click(cancel.x + cancel.width / 2, cancel.y + cancel.height / 2);

      await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
      await expect(page.getByTestId('statusbar-result')).toContainText(RESOLVED_STRINGS.cancelledBackToDrawing);
      await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
      // 残りの計算が最後まで走る形だと、この間に記録される。
      await page.waitForTimeout(2_000);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
    } finally {
      await app.close();
    }
  });
}
