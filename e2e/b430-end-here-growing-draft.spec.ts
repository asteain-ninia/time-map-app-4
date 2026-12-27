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

for (const mode of ['short', 'approved', 'no-draft'] as const) {
  test(`B430: ここで終わらせる前の分断線 (${mode})`, async () => {
    const face = leafTile('b', -20, -20, 40, 40);
    const path = test.info().outputPath('end-here-growing-draft.gimoza');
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
      if (mode !== 'no-draft') await page.getByTestId('tool-edit.knife').click();
      const clickMap = async (lon: number, lat: number) => {
        const point = await worldToClient(page, { lon, lat });
        await page.mouse.click(point.x, point.y);
      };
      await clickMap(0, 0);
      const count = page.getByTestId('knife-point-count');
      const cut = page.getByTestId('knife-confirm-cut');
      const startedReady = mode === 'approved';
      if (mode !== 'no-draft') {
        await clickMap(-14, -10);
        if (startedReady) {
          await clickMap(14, 10);
          await expect(count).toHaveText('2');
          await expect(cut).toBeEnabled();
        } else {
          await expect(count).toHaveText('1');
          await expect(cut).toBeDisabled();
        }
      }
      await page.getByTestId('sidebar-tab-properties').click();
      const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
      if (mode !== 'no-draft') await name.fill('未確定の名前');
      const project = await projectStats(page);

      await page.getByTestId('end-here').click();
      const property = page.getByTestId('draft-discard-confirm');
      const tool = page.getByTestId('knife-draft-discard-confirm');
      await expect(page.getByTestId('end-here-impact')).toHaveCount(0);
      if (mode === 'approved') {
        await expect(tool).toBeVisible();
        await expect(property).toHaveCount(0);
        await page.getByTestId('knife-draft-discard-yes').click();
      }
      if (mode !== 'no-draft') await expect(property).toBeVisible();
      await expect(tool).toHaveCount(0);
      if (mode !== 'no-draft') {
        // 確認は画面を覆うので、答えるまで分断線を描き足せない。
        await expectCoveredByDraftConfirm(page, 'knife-input-layer');
        expect(await projectStats(page)).toEqual(project);
        await page.getByTestId('draft-discard-confirm-confirm').click();
      }
      await expect(property).toHaveCount(0);
      const undo = page.getByTestId('app-can-undo');
      await expect(undo).toHaveText('1');
      await expect.poll(() => committedVertices(page, 'b')).toEqual(new Map());
    } finally {
      await app.close();
    }
  });
}
