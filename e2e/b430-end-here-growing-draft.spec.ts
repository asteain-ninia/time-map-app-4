import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { committedVertices, enterEditMode, jumpToYear, launchApp, loadProject, projectStats, railMarkPositions, worldToClient } from './helpers';

for (const mode of ['grows', 'short', 'approved', 'no-draft', 'future'] as const) {
  test(`B430: ここで終わらせる前の分断線 (${mode})`, async () => {
    const face = leafTile('b', -20, -20, 40, 40);
    const path = test.info().outputPath('end-here-growing-draft.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({
      manifest: serialize({
        ...buildEmptyProject(),
        histories: [history('b', (mode === 'future' ? [1000, 1200] : [1000]).map((year) => ({
          year,
          features: [year === 1000 ? face.feature : {
            ...face.feature, attributes: { ...face.feature.attributes, name: '後の名' },
          }],
          vertices: face.vertices,
        })))],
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
      const startedReady = mode === 'approved' || mode === 'future';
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
      const vertices = await committedVertices(page, 'b');

      if (mode === 'future') {
        await expect.poll(async () => (await railMarkPositions(page)).length).toBe(2);
        const marks = await railMarkPositions(page);
        const lane = (await page.getByTestId('anchor-lane').boundingBox())!;
        await page.mouse.click(lane.x + marks[1]!, lane.y + lane.height / 2, { button: 'right' });
        const menu = page.getByTestId('context-menu');
        await expect(menu).toHaveAttribute('data-rail-target', 'anchor');
        await menu.locator('[data-rail-item="endAtAnchor"]').click();
      } else {
        await page.getByTestId('end-here').click();
      }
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
      if (mode === 'grows') {
        await clickMap(14, 10);
        await expect(count).toHaveText('2');
        await expect(cut).toBeEnabled();
      }
      if (mode !== 'no-draft') await page.getByTestId('draft-discard-drop').click();
      await expect(property).toHaveCount(0);
      const undo = page.getByTestId('app-can-undo');
      if (mode === 'grows') {
        await expect(page.getByTestId('statusbar-result')).toContainText(PROPERTY_STRINGS.draftDiscardChangedContext);
        await expect(undo).toHaveText('0');
        await expect(count).toHaveText('2');
        await expect(name).toHaveValue('未確定の名前');
        expect(await projectStats(page)).toEqual(project);
        expect(await committedVertices(page, 'b')).toEqual(vertices);

        await page.getByTestId('end-here').click();
        await expect(tool).toBeVisible();
        await expect(property).toHaveCount(0);
        await page.getByTestId('knife-draft-discard-no').click();
        await expect(tool).toHaveCount(0);
        await expect(count).toHaveText('2');
        await expect(name).toHaveValue('未確定の名前');
        await expect(undo).toHaveText('0');
      } else {
        await expect(undo).toHaveText('1');
        if (mode === 'future') {
          await expect(page.getByTestId('timeline-current')).toHaveText('1150年');
          await expect(page.getByTestId('statusbar-result')).toContainText(PROPERTY_STRINGS.endHereDone('後の名', '1200年'));
          await expect(count).toHaveText('2');
          expect(await committedVertices(page, 'b')).toEqual(vertices);
        } else {
          await expect.poll(() => committedVertices(page, 'b')).toEqual(new Map());
        }
      }
    } finally {
      await app.close();
    }
  });
}
