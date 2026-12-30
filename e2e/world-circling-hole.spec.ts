// 世界を一周する輪郭（FR-07）を持つ国に一周の穴をあけ、地図の端まで下ろした昔の描き方の面を一周の輪郭に変換する。
// 画面の操作から保存・開き直しまで見る。土地かどうかは、クリックして選べるかで確かめる。

import { expect, test, type Page } from '@playwright/test';

import { POLE_SIDE } from '../src/domain/ring';
import { ADD_STRINGS } from '../src/ui/add/strings';
import { OUTLINE_STRINGS } from '../src/ui/property/outline-strings';
import {
  committedVertices,
  enterEditMode,
  jumpToYear,
  returnToViewMode,
  type LonLat,
  clickWorld,
} from './helpers';
import { withCountry } from './world-circling-steps';
import { saveAndReopen } from './save-reopen';

/** 南極の面。海岸線は最初の 4 点で、残りは地図の左右の端と極の行。 */
const FRAME: readonly LonLat[] = [
  [-180, -50], [-60, -60], [60, -45], [180, -50], [180, -70], [180, -90], [60, -90], [-60, -90], [-180, -90], [-180, -70],
];

/** 閲覧のみで `point` をクリックして、国が選ばれるか。 */
async function expectLand(page: Page, land: readonly LonLat[], sea: readonly LonLat[]): Promise<void> {
  await returnToViewMode(page);
  for (const point of sea) {
    await clickWorld(page, point);
    await expect(page.getByTestId('app-active-feature')).not.toHaveText('A');
  }
  for (const point of land) {
    await clickWorld(page, point);
    await expect(page.getByTestId('app-active-feature')).toHaveText('A');
  }
}

test('一周の国を選んで一周する線を描くと、一周の穴があく。保存して開き直しても同じ', async () => {
  test.setTimeout(120_000);
  await withCountry([[-120, 20], [0, 30], [120, 20]], POLE_SIDE.North, async (page, file) => {
    await enterEditMode(page);
    await page.getByTestId('tool-edit.ring').click();
    await clickWorld(page, [10, 45]);
    for (const point of [[-140, 60], [-60, 65], [20, 58], [90, 66], [150, 60]] as const) await clickWorld(page, point);
    await expect(page.getByTestId('ring-edit-vertex-count')).toHaveText('5');
    await page.getByTestId('ring-edit-confirm').click();
    await expect.poll(async () => (await committedVertices(page, 'A')).size).toBe(8);
    await expectLand(page, [[10, 45]], [[40, 80], [40, -80]]);
    await expect(page.getByTestId('outline-value')).toHaveText(OUTLINE_STRINGS.circlingWithHoles(1));

    await enterEditMode(page);
    await saveAndReopen(page, file, { overwrites: true });
    await jumpToYear(page, 1000);
    expect((await committedVertices(page, 'A')).size).toBe(8);
    await expectLand(page, [[10, 45]], [[40, 80], [40, -80]]);
  });
});

test('地図の端まで下ろした面を［一周の輪郭に変換］すると、端と極の頂点が外れる。元に戻す・保存・［反対側にする］が効く', async () => {
  test.setTimeout(120_000);
  await withCountry(FRAME, undefined, async (page, file) => {
    await clickWorld(page, [20, -75]);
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
    await saveAndReopen(page, file, { overwrites: true });
    await jumpToYear(page, 1000);
    expect((await committedVertices(page, 'A')).size).toBe(3);
    await expectLand(page, [[20, -80]], [[20, 60]]);

    await enterEditMode(page);
    await page.getByTestId('outline-flip').click();
    await expect(page.getByTestId('outline-value')).toHaveText(ADD_STRINGS.circlingState(POLE_SIDE.North));
    await expectLand(page, [[20, 60]], [[20, -80]]);
  });
});
