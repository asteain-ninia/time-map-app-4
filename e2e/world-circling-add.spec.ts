// 世界を一周する輪郭（FR-07）を面のツールで描く。点 1 個の円・海岸線・［反対側にする］を、画面の操作から保存・開き直しまで見る。
// 土地の側は、極の近くをクリックして選べるかで確かめる。

import { expect, test, type Page } from '@playwright/test';

import {
  armAddAreaTool,
  committedVertices,
  enterEditMode,
  returnToViewMode,
  type LonLat,
  clickWorld,
} from './helpers';
import { saveAndReopen, withSavePath } from './save-reopen';

const NORTH: LonLat = [40, 85];
const SOUTH: LonLat = [40, -85];
/** 東へ一周する海岸線。途中で西へ戻る入り江がある。 */
const COAST: readonly LonLat[] = [
  [-160, 62], [-120, 50], [-80, 66], [-40, 48], [0, 60], [50, 45], [30, 38], [80, 35], [120, 58], [160, 50],
];

/** 名前を付けて保存し、地物の id を返す。 */
async function confirmAs(page: Page, name: string): Promise<string> {
  await page.getByTestId('add-complete').click();
  await page.getByTestId('add-name').fill(name);
  await page.getByTestId('add-save').click();
  await expect(page.getByTestId('add-property-form')).toHaveCount(0);
  await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);
  return (await page.getByTestId('app-active-feature').innerText()).trim();
}

/** 北と南の極の近くのうち、クリックして `id` が選ばれるのは `land` の側だけである。 */
async function expectLandAt(page: Page, id: string, land: LonLat, sea: LonLat): Promise<void> {
  await returnToViewMode(page);
  await clickWorld(page, sea);
  await expect(page.getByTestId('app-active-feature')).not.toHaveText(id);
  await clickWorld(page, land);
  await expect(page.getByTestId('app-active-feature')).toHaveText(id);
}

test('点 1 個を置いて［一周の輪郭にする］を押すと、近い極の側が土地になる。保存して開き直しても同じ', async () => {
  test.setTimeout(120_000);
  await withSavePath('circling', async ({ page }, file) => {
    await armAddAreaTool(page);
    await clickWorld(page, [20, -60]);
    await expect(page.getByTestId('add-complete')).toBeDisabled();
    await page.getByTestId('add-circle-world').click();
    await expect(page.getByTestId('option-bar-target')).toHaveText('頂点 1 個・一周（南極側が土地）');
    const id = await confirmAs(page, '南の大陸');
    expect((await committedVertices(page, id)).size).toBe(1);
    await expectLandAt(page, id, SOUTH, NORTH);

    await saveAndReopen(page, file);
    expect((await committedVertices(page, id)).size).toBe(1);
    await expectLandAt(page, id, SOUTH, NORTH);
  });
});

test('海岸線をたどって最初の点に戻ると一周の輪郭になる。極や地図の端に頂点はできず、元に戻す・やり直すが効く', async () => {
  test.setTimeout(120_000);
  await withSavePath('circling', async ({ page }) => {
    await armAddAreaTool(page);
    for (const point of COAST) await clickWorld(page, point);
    await clickWorld(page, COAST[0]!);
    await expect(page.getByTestId('add-vertex-count')).toHaveText(String(COAST.length));
    await expect(page.getByTestId('option-bar-target')).toHaveText(
      `頂点 ${String(COAST.length)} 個・一周（北極側が土地）`,
    );
    const id = await confirmAs(page, '北の大陸');
    expect((await committedVertices(page, id)).size).toBe(COAST.length);
    await expectLandAt(page, id, NORTH, SOUTH);

    // 元に戻すは編集モードでだけ効く。
    await enterEditMode(page);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await committedVertices(page, id)).size).toBe(0);
    await page.keyboard.press('Control+y');
    await expect.poll(async () => (await committedVertices(page, id)).size).toBe(COAST.length);
    await expectLandAt(page, id, NORTH, SOUTH);
  });
});

test('確定の前に［反対側にする］を押すと、遠いほうの極の側が土地になる', async () => {
  test.setTimeout(120_000);
  await withSavePath('circling', async ({ page }) => {
    await armAddAreaTool(page);
    for (const point of COAST) await clickWorld(page, point);
    await page.getByTestId('add-flip-circling-side').click();
    await expect(page.getByTestId('option-bar-target')).toContainText('一周（南極側が土地）');
    const id = await confirmAs(page, '海の国');
    await expectLandAt(page, id, SOUTH, NORTH);
  });
});
