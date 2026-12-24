import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import {
  committedVertices, enterEditMode, expectCoveredByDraftConfirm, jumpToYear, launchApp, loadProject, projectStats,
  worldToClient,
} from './helpers';

// 選択解除の確認は画面を覆うので、答えるまで時間軸を動かせない。年を動かしてから答える形は無くなり、
// ［入力中の内容を捨てる］は 1 回で効いて選択も外れる。
for (const response of ['return', 'discard', 'two-points'] as const) {
  test(`B431: 選択解除の確認の間は時間軸を動かせず、答えは 1 回で効く (${response})`, async () => {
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
      const before = await projectStats(page);
      const vertices = await committedVertices(page, 'b');
      await page.getByTestId('menu-edit').click();
      await page.getByTestId('menu-items-edit').locator('[data-command="edit.deselect"]').click();
      const prompt = page.getByTestId('draft-discard-confirm');
      await expect(prompt).toBeVisible();
      // 選択が外れた後の確認ではなく、選択解除の前に止めている。
      await expect(selected).toHaveText('b');
      await expect(count).toHaveText(String(points));
      await expectCoveredByDraftConfirm(page, 'rail-ymd-button');
      await expectCoveredByDraftConfirm(page, 'knife-input-layer');
      await page.getByTestId(response === 'return' ? 'draft-discard-confirm-cancel' : 'draft-discard-confirm-confirm').click();
      await expect(prompt).toHaveCount(0, { timeout: 3000 });
      await expect(page.getByTestId('timeline-current')).toHaveText('1150年');
      await expect(selected).toHaveText(response === 'return' ? 'b' : '');
      if (response === 'return') await expect(name).toHaveValue('編集中の名');
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
      expect(await projectStats(page)).toEqual(before);
      expect(await committedVertices(page, 'b')).toEqual(vertices);
    } finally {
      await app.close();
    }
  });
}
