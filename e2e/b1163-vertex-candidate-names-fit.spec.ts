// B1163: 頂点の候補一覧の行は、共有する相手の名前が長くても枠の中で折り返し、距離の欄まで見える。
import { expect, test } from '@playwright/test';

import { withName } from '../src/domain/attributes';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { armVertexTool, centroidOf, jumpToYear, launchApp, loadProject, vertexHandlePositions, worldToClient } from './helpers';
import { writeProjectFile } from './fixtures/project-file';
import { LONG_NAMES } from './fixtures/window-fit';

/** 一辺 0.05° の四角 2 つ。東西に並び、間の 2 つの角を共有する。 */
function writeNeighbours(longName: string): string {
  const west = leafTile('west', 10, 10, 0.05, 0.05);
  const east = leafTile('east', 10.05, 10, 0.05, 0.05, undefined, [west]);
  return writeProjectFile('vertex-candidate-names.gimoza', {
    histories: [
      history('west', [{ year: 1000, features: [west.feature], vertices: west.vertices }]),
      history('east', [{
        year: 1000,
        features: [{ ...east.feature, attributes: withName(east.feature.attributes, longName) }],
        vertices: east.vertices,
      }]),
    ],
  });
}

for (const [title, longName] of Object.entries(LONG_NAMES)) {
  test(`B1163: 候補一覧の行が枠に収まる（共有する相手の名前が${title}）`, async () => {
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, writeNeighbours(longName))).toBe('loaded');
      await jumpToYear(page, 1000);
      await armVertexTool(page);
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('feature-list-item-west').click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('west');
      await expect.poll(async () => (await vertexHandlePositions(page)).length).toBe(4);
      const at = await worldToClient(page, centroidOf(await vertexHandlePositions(page)));
      await page.mouse.click(at.x, at.y);
      const list = page.getByTestId('vertex-candidates');
      await expect(list).toBeVisible();
      const rows = list.locator('button[data-feature-id]');
      // 西の四角の角と、掴める距離に入る東の四角の角が並ぶ。東の四角の名前が入る行が、枠より長い。
      await expect(rows.filter({ hasText: longName }).first()).toBeVisible();
      const rowCount = await rows.count();

      // 横へはみ出さない（はみ出すと横の送りが出て、距離の欄が隠れる）。
      const overflow = await list.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow, '一覧の横のはみ出し (px)').toBeLessThanOrEqual(0);
      const frame = (await list.boundingBox())!;
      for (let i = 0; i < rowCount; i += 1) {
        const name = (await rows.nth(i).locator('.vertex-candidates__name').boundingBox())!;
        const dist = (await rows.nth(i).locator('.vertex-candidates__dist').boundingBox())!;
        expect(name.x, `${String(i)} 行目の名前の左端`).toBeGreaterThanOrEqual(frame.x);
        expect(name.x + name.width, `${String(i)} 行目の名前の右端`).toBeLessThanOrEqual(dist.x);
        expect(dist.x + dist.width, `${String(i)} 行目の距離の右端`).toBeLessThanOrEqual(frame.x + frame.width);
      }
    } finally {
      await app.close();
    }
  });
}
