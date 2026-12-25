// B672: 面・線・点の後年記録を含む実ファイルを通常の入口から開き、素性欄の確認を通す。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { lineFeature, pointFeature } from '../src/domain/persistence/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { createCoordinate } from '../src/domain/coordinate';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { committedVertices, enterEditMode, jumpToYear, launchApp, loadProject, projectStats } from './helpers';

for (const kind of ['face', 'line', 'point'] as const) {
  test(`B672: ${kind} の後年の改名・形の変更は確認してから終了・Undo/Redoできる`, async () => {
    const point = pointFeature('a', 'エー', 0, 10);
    const source = kind === 'face' ? leafTile('a', 0, 0, 10, 10) :
      kind === 'line' ? lineFeature('a', 'エー') : { feature: point.feature, vertices: [point.vertex] };
    const initial = { ...source.feature, attributes: { ...source.feature.attributes, name: 'エー' } };
    const renamed = { ...initial, attributes: { ...initial.attributes, name: 'エー二' } };
    const moved = source.vertices.map((v, i) => i === source.vertices.length - 1
      ? createVertex(v.id, createCoordinate(v.coordinate.lon, v.coordinate.lat + 4)) : v);
    const path = test.info().outputPath('future.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({
      manifest: serialize({ ...buildEmptyProject(), histories: [history('a', [
        { year: 1000, end: 1200, features: [initial], vertices: source.vertices },
        { year: 1200, end: 1400, features: [renamed], vertices: source.vertices },
        { year: 1400, features: [renamed], vertices: moved },
      ])] }),
      baseMapImage: new Uint8Array(),
    }));
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await enterEditMode(page);
      await jumpToYear(page, 1100);
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('feature-list-item-a').click();
      await page.getByTestId('sidebar-tab-properties').click();
      const before = await projectStats(page);
      expect(before.anchorCount).toBe(3);
      const undo = page.getByTestId('app-can-undo');
      const board = page.getByTestId('end-here-impact');
      const end = page.getByTestId('end-here');
      await expect(undo).toHaveText('0');

      await end.click();
      await expect(board).toBeVisible();
      await expect(page.getByTestId('end-here-impact-ends')).toContainText(PROPERTY_STRINGS.endHereImpactTrimmed('1100年', 2));
      for (const group of ['promoted', 'later-children', 'cascaded']) {
        await expect(page.getByTestId(`end-here-impact-${group}`)).toHaveCount(0);
      }
      expect(await projectStats(page)).toEqual(before);
      await page.getByTestId('end-here-impact-cancel').click();
      await expect(board).toHaveCount(0);
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      await expect(undo).toHaveText('0');
      expect(await projectStats(page)).toEqual(before);

      await end.click();
      await page.getByTestId('end-here-impact-confirm').click();
      await expect(board).toHaveCount(0);
      await expect.poll(async () => (await projectStats(page)).anchorCount).toBe(1);
      await expect(undo).toHaveText('1');
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      await expect(page.getByTestId('statusbar-result')).toContainText(PROPERTY_STRINGS.endHereDoneTrimmed(2));
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Control+z');
      await expect.poll(async () => (await projectStats(page)).anchorCount).toBe(3);
      await expect(undo).toHaveText('0');
      await jumpToYear(page, 1400);
      await page.getByTestId('sidebar-tab-list').click();
      await expect(page.getByTestId('feature-list-item-a')).toContainText('エー二');
      expect(await committedVertices(page, 'a')).toEqual(new Map(moved.map((v) => [String(v.id), v.coordinate])));
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Control+y');
      await expect.poll(async () => (await projectStats(page)).anchorCount).toBe(1);
      await expect(page.getByTestId('feature-list-item-a')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
