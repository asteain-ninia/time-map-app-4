import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { committedVertices, enterEditMode, jumpToYear, launchApp, loadProject, projectStats, worldToClient } from './helpers';

for (const response of ['return', 'month-return', 'discard', 'round-trip', 'same-year', 'two-points'] as const) {
  test(`B431: 選択解除の確認中に時刻を動かす (${response})`, async () => {
    const face = leafTile('b', -20, -20, 40, 40);
    const path = test.info().outputPath('time-during-deselect.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({
      manifest: serialize({
        ...buildEmptyProject(),
        histories: [history('b', [{ year: 1000, features: [face.feature], vertices: face.vertices }])],
      }),
      baseMapImage: new Uint8Array(),
    }));
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1150);
      await enterEditMode(page);
      await page.getByTestId('tool-edit.knife').click();
      const clickMap = async (lon: number, lat: number) => {
        const point = await worldToClient(page, { lon, lat });
        await page.mouse.click(point.x, point.y);
      };
      await clickMap(0, 0);
      await clickMap(-14, -10);
      const count = page.getByTestId('knife-point-count');
      const points = response === 'two-points' ? 2 : 1;
      if (points === 2) await clickMap(14, 10);
      await expect(count).toHaveText(String(points));
      const selected = page.getByTestId('app-active-feature');
      await expect(selected).toHaveText('b');
      await page.getByTestId('sidebar-tab-properties').click();
      const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
      await name.fill('編集中の名');
      await expect(name).toHaveValue('編集中の名');
      const jumpMonth = async (month: number) => {
        if (!await page.getByTestId('rail-ymd-panel').isVisible()) await page.getByTestId('rail-ymd-button').click();
        const field = page.getByLabel(RAIL_STRINGS.jumpFieldMonthLabel(RAIL_STRINGS.jumpFieldTitle), { exact: true });
        if (await field.isDisabled()) await page.getByLabel(RAIL_STRINGS.jumpFieldMonthUnsetLabel(RAIL_STRINGS.jumpFieldTitle), { exact: true }).click();
        await field.fill(String(month));
        await page.getByTestId('rail-jump').click();
        await expect(page.getByTestId('timeline-current')).toHaveText(`1150年${month}月`);
      };
      if (response === 'month-return') {
        await jumpMonth(6);
        if (await page.getByTestId('knife-confirm-cut').count() === 0) await clickMap(0, 0);
        await clickMap(-14, -10);
        await expect(count).toHaveText('1');
      }
      const before = await projectStats(page);
      const vertices = await committedVertices(page, 'b');
      await page.getByTestId('menu-edit').click();
      await page.getByTestId('menu-items-edit').locator('[data-command="edit.deselect"]').click();
      const prompt = page.getByTestId('draft-discard-confirm');
      await expect(prompt).toBeVisible();
      // 選択が外れた後の確認ではなく、選択解除の前に止めている。
      await expect(selected).toHaveText('b');
      await expect(count).toHaveText(String(points));
      if (response === 'month-return') await jumpMonth(9);
      else if (response !== 'two-points') await jumpToYear(page, response === 'same-year' ? 1150 : 1200);
      if (response === 'round-trip') await jumpToYear(page, 1150);
      await expect(prompt).toBeVisible();
      await page.getByTestId((response === 'return' || response === 'month-return') ? 'draft-discard-keep' : 'draft-discard-drop').click();
      const goesAway = response === 'discard';
      const deselects = response === 'same-year' || response === 'round-trip' || response === 'two-points';
      if (goesAway) {
        await expect(page.getByTestId('statusbar-result')).toContainText(PROPERTY_STRINGS.draftDiscardChangedContext);
        await expect(name).toHaveValue('編集中の名');
        await expect(prompt).toBeVisible();
      } else {
        await expect(prompt).toHaveCount(0, { timeout: 3000 });
      }
      await expect(page.getByTestId('timeline-current')).toHaveText(goesAway ? '1200年' : response === 'month-return' ? '1150年6月' : '1150年');
      await expect(selected).toHaveText(deselects ? '' : 'b');
      if (response === 'return' || response === 'month-return') await expect(name).toHaveValue('編集中の名');
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
      expect(await projectStats(page)).toEqual(before);
      expect(await committedVertices(page, 'b')).toEqual(vertices);
    } finally {
      await app.close();
    }
  });
}
