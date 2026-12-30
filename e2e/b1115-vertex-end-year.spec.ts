// B1115: 頂点だけの選択から終了年の欄へ移るとき、次の歴史の錨に選択した頂点が無くても地物の編集を
// 続けられる。
import { test, expect } from '@playwright/test';
import { fid, history, leafTile } from '../src/domain/deletion/fixtures';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { armVertexTool, clickClearOfStickyBars, enterEditMode, jumpToYear, launchApp, loadProject, worldToClient } from './helpers';
import { writeProjectFile } from './fixtures/project-file';

test('B1115: 頂点が次の錨に無くても終了年欄を開いて保存できる', async () => {
  const old = leafTile('a', -20, -20, 40, 40);
  const newer = leafTile('a-new', -20, -20, 40, 40);
  const histories = [history('a', [
    { year: 1000, end: 1200, features: [old.feature], vertices: old.vertices },
    { year: 1200, end: 1500, features: [{ ...newer.feature, id: fid('a') }], vertices: newer.vertices },
  ])];
  const path = writeProjectFile('vertex-end-year.gimoza', { histories });
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1100);
    await enterEditMode(page);
    await armVertexTool(page);
    const corner = await worldToClient(page, { lon: -20, lat: -20 });
    await page.mouse.click(corner.x, corner.y);
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
    await expect(page.getByTestId('app-active-vertex-owner')).toHaveText('a');
    await page.getByTestId('sidebar-tab-properties').click();
    await expect(page.getByTestId('end-here-state')).toHaveText(PROPERTY_STRINGS.endHereFuture('1500年'));
    await clickClearOfStickyBars(page.getByTestId('edit-end-year'));
    const field = page.getByTestId('anchor-interval-end-anchor-a-1-year');
    await expect(field).toBeVisible();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('1500');
    await expect(page.getByTestId('app-active-feature')).toHaveText('a');
    await field.fill('1600');
    await clickClearOfStickyBars(page.getByTestId('save-button'));
    await expect(page.getByTestId('end-here-state')).toHaveText(PROPERTY_STRINGS.endHereFuture('1600年'));
  } finally {
    await app.close();
  }
});
