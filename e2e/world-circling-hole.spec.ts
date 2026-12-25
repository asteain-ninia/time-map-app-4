// 世界を一周する輪郭（FR-07）を持つ国に一周の穴をあけ、地図の端まで下ろした昔の描き方の面を一周の輪郭に変換する。
// 画面の操作から保存・開き直しまで見る。土地かどうかは、クリックして選べるかで確かめる。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { history } from '../src/domain/deletion/fixtures';
import { createLeafFeature } from '../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { serialize } from '../src/domain/persistence';
import { createShape, createTerritoryRing, POLE_SIDE, type PoleSide } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { ADD_STRINGS } from '../src/ui/add/strings';
import { OUTLINE_STRINGS } from '../src/ui/property/outline-strings';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { committedVertices, enterEditMode, jumpToYear, launchApp, loadProject, returnToViewMode, worldToClient } from './helpers';

type LonLat = readonly [number, number];

/** 南極の面。海岸線は最初の 4 点で、残りは地図の左右の端と極の行。 */
const FRAME: readonly LonLat[] = [
  [-180, -50], [-60, -60], [60, -45], [180, -50], [180, -70], [180, -90], [60, -90], [-60, -90], [-180, -90], [-180, -70],
];

async function clickAt(page: Page, [lon, lat]: LonLat): Promise<void> {
  const at = await worldToClient(page, { lon, lat });
  await page.mouse.click(at.x, at.y);
}

/** 閲覧のみで `point` をクリックして、国が選ばれるか。 */
async function expectLand(page: Page, land: readonly LonLat[], sea: readonly LonLat[]): Promise<void> {
  await returnToViewMode(page);
  for (const point of sea) {
    await clickAt(page, point);
    await expect(page.getByTestId('app-active-feature')).not.toHaveText('A');
  }
  for (const point of land) {
    await clickAt(page, point);
    await expect(page.getByTestId('app-active-feature')).toHaveText('A');
  }
}

/** 国 A 1 つのファイルを開き、存在する年へ移る。 */
async function withCountry(points: readonly LonLat[], side: PoleSide | undefined, run: (page: Page, file: string) => Promise<void>): Promise<void> {
  const file = test.info().outputPath('country.gimoza');
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`v${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId('A'),
    createBasicAttributes('国 A', 0, 1),
    createColorInfo(true, '#102030', '#405060', '#708090'),
    createShape([createTerritoryRing(asRingId('r-A'), vertices.map((v) => v.id), undefined, side)]),
  );
  const histories = [history('A', [{ year: 1000, features: [feature], vertices }])];
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, buildTmap({ manifest: serialize({ ...buildEmptyProject(), histories }), baseMapImage: new Uint8Array() }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, file)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await jumpToYear(page, 1000);
    await run(page, file);
  } finally {
    await app.close();
  }
}

async function saveAndReopen(page: Page, file: string): Promise<void> {
  await page.getByTestId('statusbar').click();
  await page.keyboard.press('Control+s');
  await page.getByTestId('overwrite-confirm').click(); // 開いたファイルへの初回の上書き。
  await expect(page.getByTestId('statusbar-result')).toContainText('保存しました', { timeout: 30_000 });
  expect(await loadProject(page, file)).toBe('loaded');
  await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
  await jumpToYear(page, 1000);
}

test('一周の国を選んで一周する線を描くと、一周の穴があく。保存して開き直しても同じ', async () => {
  test.setTimeout(120_000);
  await withCountry([[-120, 20], [0, 30], [120, 20]], POLE_SIDE.North, async (page, file) => {
    await enterEditMode(page);
    await page.getByTestId('tool-edit.ring').click();
    await clickAt(page, [10, 45]);
    for (const point of [[-140, 60], [-60, 65], [20, 58], [90, 66], [150, 60]] as const) await clickAt(page, point);
    await expect(page.getByTestId('ring-edit-vertex-count')).toHaveText('5');
    await page.getByTestId('ring-edit-confirm').click();
    await expect.poll(async () => (await committedVertices(page, 'A')).size).toBe(8);
    await expectLand(page, [[10, 45]], [[40, 80], [40, -80]]);
    await expect(page.getByTestId('outline-value')).toHaveText(OUTLINE_STRINGS.circlingWithHoles(1));

    await enterEditMode(page);
    await saveAndReopen(page, file);
    expect((await committedVertices(page, 'A')).size).toBe(8);
    await expectLand(page, [[10, 45]], [[40, 80], [40, -80]]);
  });
});

test('地図の端まで下ろした面を［一周の輪郭に変換］すると、端と極の頂点が外れる。元に戻す・保存・［反対側にする］が効く', async () => {
  test.setTimeout(120_000);
  await withCountry(FRAME, undefined, async (page, file) => {
    await clickAt(page, [20, -75]);
    await expect(page.getByTestId('outline-value')).toHaveText(OUTLINE_STRINGS.mapFrame);
    await enterEditMode(page);
    await page.getByTestId('outline-convert').click();
    await expect.poll(async () => (await committedVertices(page, 'A')).size).toBe(3);
    await expect(page.getByTestId('outline-value')).toHaveText(ADD_STRINGS.circlingState(POLE_SIDE.South));

    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await committedVertices(page, 'A')).size).toBe(FRAME.length);
    await page.keyboard.press('Control+y');
    await expect.poll(async () => (await committedVertices(page, 'A')).size).toBe(3);
    await saveAndReopen(page, file);
    expect((await committedVertices(page, 'A')).size).toBe(3);
    await expectLand(page, [[20, -80]], [[20, 60]]);

    await enterEditMode(page);
    await page.getByTestId('outline-flip').click();
    await expect(page.getByTestId('outline-value')).toHaveText(ADD_STRINGS.circlingState(POLE_SIDE.North));
    await expectLand(page, [[20, 60]], [[20, -80]]);
  });
});
