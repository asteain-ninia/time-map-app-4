// 世界を一周する輪郭を持つ面情報の重なりの解決と結合を、画面の操作から保存・開き直しまで見る。
// どの面の土地になったかは、地図をクリックして選ばれる面で確かめる。

import { expect, test, type Page } from '@playwright/test';

import {
  armAddAreaTool,
  committedVertices,
  enterEditMode,
  listedFeatureCount,
  returnToViewMode,
  armToolUnselected,
  type LonLat,
  clickWorld,
} from './helpers';
import { saveAndReopen, withSavePath } from './save-reopen';

/** 北極を囲む海岸線。東へ一周する。 */
const COAST: readonly LonLat[] = [[-150, 50], [-50, 55], [50, 50], [150, 55]];
/** 海岸線をまたぐ四角。外から描き始めた頂点は一周する面の内側に配置できない（FR-29）ので、内側の 2 点から描き始める。 */
const SQUARE: readonly LonLat[] = [[20, 70], [-20, 70], [-20, 20], [20, 20]];

const NEAR_POLE: LonLat = [40, 85];
const IN_BOTH: LonLat = [5, 62];
const SQUARE_ONLY: LonLat = [5, 30];
const SEA: LonLat = [40, -60];

/** 面のツールで描き、名前を入れて［保存］を押すところまで進める。 */
async function drawAs(page: Page, points: readonly LonLat[], name: string): Promise<void> {
  await armAddAreaTool(page);
  for (const point of points) await clickWorld(page, point);
  await page.getByTestId('add-complete').click();
  await page.getByTestId('add-name').fill(name);
  await page.getByTestId('add-save').click();
}

async function activeFeature(page: Page): Promise<string> {
  await expect(page.getByTestId('add-property-form')).toHaveCount(0);
  await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);
  return (await page.getByTestId('app-active-feature').innerText()).trim();
}

/** 地図の点をクリックして、`id` の面が選ばれるのを確かめる。 */
async function expectOwner(page: Page, at: LonLat, id: string): Promise<void> {
  await clickWorld(page, at);
  await expect(page.getByTestId('app-active-feature')).toHaveText(id);
}

test('一周の面に四角を重ねて四角を残し、2 つを結合して保存する。開き直しても、北極の側と四角の土地が 1 つの面になっている', async () => {
  test.setTimeout(180_000);
  await withSavePath('circling-overlap', async ({ page }, file) => {
    await drawAs(page, COAST, '北の大陸');
    const north = await activeFeature(page);

    await drawAs(page, SQUARE, '半島');
    await expect(page.getByTestId('conflict-dialog')).toBeVisible();
    await expect(page.getByTestId('conflict-rows').locator('li')).toHaveCount(1);
    // 選択肢は 2 つで、一周の面でないほうが四角である。
    const choices = page.getByTestId('policy-choice-option');
    await expect(choices).toHaveCount(2);
    await choices.filter({ hasNot: page.locator(`[data-testid$="-${north}"]`) }).click();
    await page.getByTestId('conflict-apply').click();
    await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
    const square = await activeFeature(page);
    expect(square).not.toBe(north);

    // 四角は描いたまま残り、一周の面は重なりの分だけ減る。削った縁の角 4 個は、2 つの面で共有する。
    const squareVertices = await committedVertices(page, square);
    const northVertices = await committedVertices(page, north);
    expect([...northVertices.keys()].filter((id) => squareVertices.has(id))).toHaveLength(4);
    await returnToViewMode(page);
    await expectOwner(page, NEAR_POLE, north);
    await expectOwner(page, IN_BOTH, square);
    await expectOwner(page, SQUARE_ONLY, square);

    await enterEditMode(page);
    await armToolUnselected(page, 'edit.merge');
    await clickWorld(page, NEAR_POLE);
    await clickWorld(page, SQUARE_ONLY);
    await expect(page.getByTestId('merge-target-count')).toHaveText('2');
    await page.getByTestId('merge-confirm').click();
    await expect(page.getByTestId('merge-options-dialog')).toBeVisible();
    await page.getByTestId('merge-options-confirm').click();
    await expect(page.getByTestId('merge-options-dialog')).toHaveCount(0);

    const expectOneLand = async (): Promise<void> => {
      await returnToViewMode(page);
      await expect.poll(() => listedFeatureCount(page), { timeout: 15_000 }).toBe(1);
      await clickWorld(page, NEAR_POLE);
      const merged = await activeFeature(page);
      // 海をクリックして選択を外してから、四角だった土地をクリックする。
      await clickWorld(page, SEA);
      await expect(page.getByTestId('app-active-feature')).not.toHaveText(merged);
      await expectOwner(page, SQUARE_ONLY, merged);
      await expectOwner(page, IN_BOTH, merged);
    };
    await expectOneLand();

    await saveAndReopen(page, file);
    await expectOneLand();
  });
});
