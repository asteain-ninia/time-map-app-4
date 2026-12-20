import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { committedVertices, enterEditMode, jumpToYear, launchApp, loadProject, projectStats, worldToClient } from './helpers';

for (const mode of ['grows', 'one-point', 'no-drawing'] as const) {
  test(`B430: 分断線が右側の確認中に確定可能になるか ${mode}`, async () => {
    const face = leafTile('b', -20, -20, 40, 40);
    const path = test.info().outputPath('delete-growing-draft.gimoza');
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
      expect(await loadProject(page,path)).toBe('loaded');
      await jumpToYear(page, 1150);
      await enterEditMode(page);
      await page.getByTestId('tool-edit.knife').click();
      const click = async (lon: number, lat: number) => {
        const p = await worldToClient(page, { lon, lat });
        await page.mouse.click(p.x,p.y);
      };
      await click(0, 0);
      const count = page.getByTestId('knife-point-count');
      if (mode !== 'no-drawing') {
        await click(-14, -10);
        await expect(count).toHaveText('1');
      } else {
        await expect(page.getByTestId('knife-confirm-cut')).toBeDisabled();
      }
      const selected = page.getByTestId('app-active-feature');
      await expect(selected).toHaveText('b');
      await page.getByTestId('sidebar-tab-properties').click();
      const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
      await name.fill('未確定の素性');
      const before = await projectStats(page);
      const vertices = await committedVertices(page, 'b');
      const undo = page.getByTestId('app-can-undo');
      await expect(undo).toHaveText('0');
      await page.getByTestId('menu-edit').click();
      await page.getByTestId('menu-items-edit').locator('[data-command="edit.delete"]').click();
      await page.getByTestId('delete-impact-confirm').click();
      await expect(page.getByTestId('draft-discard-confirm')).toBeVisible();
      await expect(page.getByTestId('knife-draft-discard-confirm')).toHaveCount(0);
      if (mode === 'grows') {
        await click(14, 10);
        await expect(count).toHaveText('2');
        await expect(page.getByTestId('knife-confirm-cut')).toBeEnabled();
      }
      await page.getByTestId('draft-discard-drop').click();
      await expect(page.getByTestId('draft-discard-confirm')).toHaveCount(0);
      if (mode === 'grows') {
        await expect(page.getByTestId('statusbar-result')).toContainText(PROPERTY_STRINGS.draftDiscardChangedContext);
        await expect(selected).toHaveText('b');
        await expect(count).toHaveText('2');
        await expect(name).toHaveValue('未確定の素性');
        await expect(undo).toHaveText('0');
        expect(await projectStats(page)).toEqual(before);
        expect(await committedVertices(page, 'b')).toEqual(vertices);
      } else {
        await expect.poll(() => committedVertices(page, 'b')).toEqual(new Map());
        await expect(undo).toHaveText('1');
      }
    } finally {
      await app.close();
    }
  });
}
