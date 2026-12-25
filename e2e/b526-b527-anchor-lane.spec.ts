import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { anchorOf, fid, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../src/domain/time/time-point';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { enterEditMode, jumpToYear, launchApp, loadProject, railMarkPositions, railView } from './helpers';

function material(times: readonly TimePoint[]): string {
  const face = leafTile('a', 0, 0, 10, 10);
  const path = test.info().outputPath('lane.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({ manifest: serialize({
    ...buildEmptyProject(),
    histories: [{ featureId: fid('a'), series: {
      entries: times.map((start, i) => ({
        start, end: null,
        // 錨の中身が同じときの読み込み時の畳み込みを避ける。
        anchor: anchorOf(`lane-${String(i)}`, [{ ...face.feature, attributes: { ...face.feature.attributes, name: `地物${String(i)}` } }], face.vertices),
      })),
    } }],
  }), baseMapImage: new Uint8Array() }));
  return path;
}

async function select(page: Page, path: string, year: number): Promise<void> {
  expect(await loadProject(page, path)).toBe('loaded');
  await jumpToYear(page, year);
  await enterEditMode(page);
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('feature-list-item-a').click();
  await expect(page.getByTestId('app-active-feature')).toHaveText('a');
}

async function laneBox(page: Page) {
  const box = await page.getByTestId('anchor-lane').boundingBox();
  if (box === null) throw new Error('錨レーンが見えません');
  return box;
}

test('B526: 2件の束に後の錨は出ず、月日付きの行で飛べる', async () => {
  const path = material([timePointYear(1200), timePointYearMonthDay(1200, 7, 1),
    timePointYear(1600), timePointYear(2200), timePointYear(3000)]);
  const { app, page } = await launchApp();
  try {
    await select(page, path, 1500);
    const box = await laneBox(page);
    const v = await railView(page);
    const px = ((1200.5 - v.minYear) / (v.maxYear - v.minYear)) * v.pixelLength;
    await page.mouse.click(box.x + px, box.y + box.height / 2);
    await expect(page.getByTestId('anchor-bundle-title')).toContainText('2 件');
    const rows = page.getByTestId('anchor-bundle').locator('li button');
    await expect(rows).toHaveText(['1200年', '1200年7月1日']);
    await rows.nth(1).click();
    await expect(page.getByTestId('timeline-current')).toHaveText('1200年7月1日');
    await expect(page.getByTestId('anchor-bundle')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('B527: 時間軸の上限に錨の印があり、右クリックで錨の操作を選んで飛べる（拡大前後）', async () => {
  const path = material([timePointYear(1000), timePointYear(10000)]);
  const { app, page } = await launchApp();
  try {
    await select(page, path, 1100);
    const assertTerminalAndJump = async (from: string): Promise<void> => {
      const v = await railView(page);
      expect(v.maxYear).toBe(10000);
      const terminal = Math.floor(v.pixelLength) - 1;
      await expect.poll(() => railMarkPositions(page)).toContain(terminal);
      const box = await laneBox(page);
      await page.mouse.click(box.x + Math.min(terminal + 0.5, box.width - 0.5), box.y + box.height / 2, { button: 'right' });
      const menu = page.getByTestId('context-menu');
      await expect(menu).toHaveAttribute('data-rail-target', 'anchor');
      await expect(page.getByTestId('timeline-current')).toHaveText(from);
      await menu.locator('[data-rail-item="jumpToAnchor"]').click();
      await expect(page.getByTestId('timeline-current')).toHaveText('10000年');
    };
    await assertTerminalAndJump('1100年');
    for (let i = 0; i < 3; i += 1) await page.getByTestId('rail-zoom-in').click();
    await jumpToYear(page, 9900);
    await assertTerminalAndJump('9900年');
  } finally {
    await app.close();
  }
});
