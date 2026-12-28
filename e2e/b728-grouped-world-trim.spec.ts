// B728: 一周する面に 12 個の離れた面を残し、実際の確定・履歴・保存ファイルを確かめる。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { withAutoColorEnabled } from '../src/domain/attributes';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { asFeatureId } from '../src/domain/ids';
import { manifestToProject, serialize } from '../src/domain/persistence';
import { WORLD_RING_KIND, worldAreaDeg2 } from '../src/domain/world-ring/world-ring';
import { resolveWorldArea } from '../src/domain/world-ring/recorded-shape';
import { loadTmapBytes } from '../src/shell/io/load';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { featureByIdAt, verticesAt } from '../src/ui/live-lookup';
import { timePointYear } from '../src/domain/time/time-point';
import { armAddAreaTool, jumpToYear, launchApp, leafReport, loadProject, worldToClient } from './helpers';

for (const sign of [1, -1]) {
  test(`B728: 12面を残す一周の面の確定・取り消し・ZIP往復（極の側 ${String(sign)}）`, async () => {
    test.setTimeout(120_000);
    const ids = Array.from({ length: 12 }, (_, i) => 'K' + String(i));
    const histories = ids.map((id, i) => {
      const tile = leafTile(id, -150 + (i % 6) * 45, sign * (50 + Math.floor(i / 6) * 20), 3, 4);
      return history(id, [{
        year: 900, features: [{ ...tile.feature, color: withAutoColorEnabled(tile.feature.color, false) }],
        vertices: tile.vertices,
      }]);
    });
    const manifest = serialize({ ...buildEmptyProject(), histories });
    const file = test.info().outputPath('grouped.gimoza');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, buildTmap({ manifest, baseMapImage: new Uint8Array() }));
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, file)).toBe('loaded');
      await jumpToYear(page, 1150);
      await armAddAreaTool(page);
      const pos = await worldToClient(page, { lon: -60, lat: sign * 35 });
      await page.mouse.click(pos.x, pos.y);
      await page.getByTestId('add-circle-world').click();
      await page.getByTestId('add-complete').click();
      await page.getByTestId('add-name').fill('New cap');
      await page.getByTestId('add-save').click();
      const dialog = page.getByTestId('conflict-dialog');
      await expect(dialog).toBeVisible();
      const guide = page.getByTestId('conflict-guide-close');
      if (await guide.isVisible()) await guide.click();
      await expect(page.getByTestId('conflict-rows').locator('li')).toHaveCount(12);
      for (const id of ids) {
        const choice = dialog.getByTestId(new RegExp('^policy-.*-' + id + '$'));
        await expect(choice).toHaveCount(1);
        await dialog.getByTestId('policy-choice-option').filter({ has: choice }).click();
        await expect(choice).toBeChecked();
      }
      await page.getByTestId('conflict-apply').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('add-property-form')).toHaveCount(0);
      const query = { ids, names: ['New cap'] };
      const read = () => leafReport(page, query);
      await expect.poll(async () => (await read()).entries.length).toBe(13);
      const edited = await read();
      const added = edited.entries.find((entry) => entry.name === 'New cap')!;
      expect(added.ringCount).toBe(13);
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Control+z');
      await expect.poll(async () => (await read()).entries.length).toBe(12);
      await page.keyboard.press('Control+y');
      await expect.poll(async () => (await read()).entries.length).toBe(13);
      expect(await read()).toEqual(edited);
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Control+s');
      await page.getByTestId('overwrite-confirm').click();
      await expect(page.getByTestId('statusbar-result')).toContainText('保存しました', { timeout: 30_000 });
      const loaded = loadTmapBytes(file, readFileSync(file));
      if (!loaded.ok) throw Error(loaded.reason);
      for (const id of ids) {
        expect(loaded.manifest.histories.find((h) => h.featureId === id))
          .toEqual(manifest.histories.find((h) => h.featureId === id));
      }
      const root = manifestToProject(loaded.manifest);
      const time = timePointYear(1150);
      const cap = featureByIdAt(root, time, asFeatureId(added.id));
      if (cap?.kind !== 'leaf') throw Error('保存した新しい面が無い');
      const land = resolveWorldArea(cap.shape, verticesAt(root, time))!;
      expect(land).toHaveLength(1);
      const { outer, holes } = land[0]!;
      expect(outer.kind).toBe(WORLD_RING_KIND.Circling);
      expect(outer.points).toHaveLength(1);
      expect(holes).toHaveLength(12);
      expect(worldAreaDeg2(land)).toBeCloseTo(360 * (90 - Math.abs(outer.points[0]!.lat)) - 144, 5);
      expect(await loadProject(page, file)).toBe('loaded');
      await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
      await jumpToYear(page, 1150);
      expect(await read()).toEqual(edited);
    } finally {
      await app.close();
    }
  });
}
