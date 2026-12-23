import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import {
  committedVertices, enterEditMode, jumpToYear, launchApp, loadProject, projectStats, worldToClient,
} from './helpers';

for (const scenario of ['deselect-knife-2', 'deselect-knife-1', 'delete-drill-3'] as const) {
  test(`B429: ${scenario} の右欄の確認を待つ間、別の行を押しても下書きを残す`, async () => {
    const faces = [leafTile('a', 28, -10, 20, 20), leafTile('b', -20, -20, 40, 40)];
    const path = test.info().outputPath('b429.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({
      manifest: serialize({ ...buildEmptyProject(), histories: faces.map((face, i) =>
        history(i === 0 ? 'a' : 'b', [{ year: 1000, features: [face.feature], vertices: face.vertices }])) }),
      baseMapImage: new Uint8Array(),
    }));
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1150);
      await enterEditMode(page);
      const deletion = scenario === 'delete-drill-3';
      const tool = deletion ? 'drill' : 'knife';
      const size = deletion ? 3 : scenario === 'deselect-knife-2' ? 2 : 1;
      await page.getByTestId(`tool-edit.${tool}`).click();
      const click = async (lon: number, lat: number) => {
        const p = await worldToClient(page, { lon, lat });
        await page.mouse.click(p.x, p.y);
      };
      await click(0, 0);
      for (const [lon, lat] of [[-12, -10], [12, -10], [0, 10]].slice(0, size)) {
        await click(lon!, lat!);
      }
      const count = page.getByTestId(deletion ? 'drill-vertex-count' : 'knife-point-count');
      const toolBoard = page.getByTestId(`${tool}-draft-discard-confirm`);
      const selected = page.getByTestId('app-active-feature');
      await expect(count).toHaveText(String(size));
      await expect(selected).toHaveText('b');
      await page.getByTestId('sidebar-tab-properties').click();
      const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
      await name.fill('未確定の素性');
      const stats = await projectStats(page);
      const vertices = await committedVertices(page, 'b');

      await page.getByTestId('menu-edit').click();
      const command = deletion ? 'edit.delete' : 'edit.deselect';
      await page.getByTestId('menu-items-edit').locator(`[data-command="${command}"]`).click();
      if (deletion) {
        await page.getByTestId('delete-impact-confirm').click();
        await expect(toolBoard).toBeVisible();
        await page.getByTestId(`${tool}-draft-discard-yes`).click();
      }
      const propertyBoard = page.getByTestId('draft-discard-confirm');
      await expect(propertyBoard).toBeVisible();
      await expect(count).toHaveText(String(size));

      await page.getByTestId('feature-list-item-a').click();
      await expect(toolBoard).toHaveCount(0, { timeout: 2000 });
      await expect(page.getByTestId('statusbar-result')).toContainText(PROPERTY_STRINGS.draftDiscardConfirmAlreadyOpen);
      await expect(propertyBoard).toBeVisible();
      await expect(selected).toHaveText('b');
      await expect(count).toHaveText(String(size));
      await expect(name).toHaveValue('未確定の素性');
      expect(await projectStats(page)).toEqual(stats);
      expect(await committedVertices(page, 'b')).toEqual(vertices);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');

      // 元の確認にだけ答える。断った行が後から選ばれることはない。
      await page.getByTestId('draft-discard-drop').click();
      await expect(propertyBoard).toHaveCount(0);
      await expect(selected).toHaveText('');
      if (deletion) {
        await expect.poll(() => committedVertices(page, 'b')).toEqual(new Map());
        await expect(page.getByTestId('app-can-undo')).toHaveText('1');
        await page.getByTestId('statusbar').click();
        await page.keyboard.press('Control+z');
        await expect.poll(() => committedVertices(page, 'b')).toEqual(vertices);
      } else {
        expect(await projectStats(page)).toEqual(stats);
        expect(await committedVertices(page, 'b')).toEqual(vertices);
      }
    } finally {
      await app.close();
    }
  });
}
