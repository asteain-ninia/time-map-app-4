// 世界を一周する輪郭（FR-07）を持つ国に穴をあける。画面の操作から、元に戻す・やり直す、保存・開き直しまで見る。
// 土地がどちらの国のものかは、クリックして選べる国で確かめる。

import { expect, test, type Page } from '@playwright/test';

import { POLE_SIDE } from '../src/domain/ring';
import { ADD_STRINGS } from '../src/ui/add/strings';
import { committedVertices, enterEditMode, jumpToYear, returnToViewMode, clickWorld } from './helpers';
import { ownerAt, COAST, withCountry } from './world-circling-steps';
import { saveAndReopen } from './save-reopen';

/** くり抜いた範囲は新しい国、残りは一周する輪郭のままの国 A。 */
async function expectCarved(page: Page): Promise<string> {
  await returnToViewMode(page);
  for (const rest of [[-90, 60], [40, 85], [150, 60]] as const) expect(await ownerAt(page, rest)).toBe('A');
  await expect(page.getByTestId('outline-value')).toHaveText(ADD_STRINGS.circlingState(POLE_SIDE.North));
  const carved = await ownerAt(page, [40, 55]);
  expect(['A', '']).not.toContain(carved);
  await expect(page.getByTestId('outline-value')).toHaveCount(0);
  return carved;
}

test('一周の国に穴をあけると、囲んだ土地だけが新しい国になる。元に戻しても、保存して開き直しても正しい', async () => {
  test.setTimeout(120_000);
  await withCountry(COAST, POLE_SIDE.North, async (page, file) => {
    await enterEditMode(page);
    await page.getByTestId('tool-edit.drill').click();
    await clickWorld(page, [-60, 60]);
    await page.screenshot({ path: test.info().outputPath('1-target.png') });
    for (const point of [[10, 45], [70, 45], [70, 70], [10, 70]] as const) await clickWorld(page, point);
    await expect(page.getByTestId('drill-vertex-count')).toHaveText('4');
    await page.screenshot({ path: test.info().outputPath('2-region.png') });
    await page.getByTestId('drill-confirm').click();
    await expect(page.getByTestId('add-property-form')).toBeVisible();
    await page.getByTestId('add-save').click();
    // 元の 3 点と、穴の縁の 4 点。
    await expect.poll(async () => (await committedVertices(page, 'A')).size).toBe(7);

    const carved = await expectCarved(page);
    await page.screenshot({ path: test.info().outputPath('3-carved.png') });
    // 穴の縁の 4 点を、両側の国が同じ頂点で引く。
    const shared = [...(await committedVertices(page, carved)).keys()];
    expect(shared).toHaveLength(4);
    const cited = await committedVertices(page, 'A');
    expect(shared.filter((id) => !cited.has(id))).toEqual([]);

    await enterEditMode(page);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await committedVertices(page, 'A')).size).toBe(3);
    await returnToViewMode(page);
    expect(await ownerAt(page, [40, 55])).toBe('A');
    await enterEditMode(page);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+y');
    await expect.poll(async () => (await committedVertices(page, 'A')).size).toBe(7);

    await saveAndReopen(page, file, { overwrites: true });
    await jumpToYear(page, 1000);
    expect(await expectCarved(page)).toBe(carved);
  });
});
