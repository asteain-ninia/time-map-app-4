// B343（所有者の答え 2026-12-11 の問 25）: 鍵を開けた［選択］で、面情報の境に重ねた線情報や小さい面情報を
// 地図で押して、動かさずに離したら、押した所の地物を選ぶ（近くの頂点を掴まない）。
//
// ［選択］は頂点と辺の印を描かず、掴みもしない（B114。`shell/tools.ts` の `toolShowsVertexHandles`）。左で
// 押すと地図の移動として始まり、動かさずに離したときだけ、押した所の地物を選ぶ（`PointerDispatcher.pointerUp`）。
// 比べのため、同じ点を［頂点］の道具で押すと頂点を掴むことも確かめる ―― ［頂点］は頂点を先に見る道具で、
// この答えの外である。
//
// 材料はこの spec の中で、追加の道具で描いて作る（見本のファイルもネットも読まない）。見本 21（西サハラ）の砂の壁と
// 見本 20（カシミール）のシアチェン氷河の形を、画素の間隔で写したもの:
//   - 上の辺に 10 画素おきに頂点を打った面情報と、その上の辺と同じ所に 10 画素おきに頂点を打った線情報。線の上の
//     どこを押しても、頂点まで 5 画素以内（掴む半径の下限 8 画素の内）。
//   - 8 画素四方の小さい面情報。内側のどこを押しても、頂点まで 8 画素未満。

import { test, expect, type Page } from '@playwright/test';

import { GRAB_RADIUS_MIN_PX } from '../src/ui/map/grab-radius';
import {
  addInputLayerBox,
  armAddAreaTool,
  drawFace,
  enterAddMode,
  launchApp,
  placeVertices,
  squareCorners,
  type ScreenPoint,
} from './helpers';

/** 頂点の間隔（画素）。線の上の点から頂点までは最大でこの半分。 */
const SPACING_PX = 10;
/** 小さい面情報の半径（画素）。中心から頂点までは half×√2。 */
const SMALL_HALF_PX = 4;

/** 線の道具を構えて `points` を打ち、確定して保存する。返り値は確定した線情報の id。 */
async function drawLine(page: Page, points: readonly ScreenPoint[], name: string): Promise<string> {
  await enterAddMode(page);
  const lineTool = page.getByTestId('tool-add.line');
  if ((await lineTool.getAttribute('aria-pressed')) !== 'true') await lineTool.click();
  await expect(lineTool).toHaveAttribute('aria-pressed', 'true');
  await placeVertices(page, points);
  await expect(page.getByTestId('add-vertex-count')).toHaveText(String(points.length));
  await page.getByTestId('add-complete').click();
  await page.getByTestId('add-name').fill(name);
  await page.getByTestId('add-save').click();
  await expect(page.getByTestId('add-property-form')).toHaveCount(0);
  const active = page.getByTestId('app-active-feature');
  await expect(active).toHaveText(/\S/);
  return ((await active.textContent()) ?? '').trim();
}

/** ［選択］で `at` を押して離すと `expected` を選び、頂点を掴まない。 */
async function expectSelectPicks(page: Page, at: ScreenPoint, expected: string): Promise<void> {
  await page.mouse.click(at[0], at[1]);
  await expect(page.getByTestId('app-active-feature')).toHaveText(expected);
  await expect(page.getByTestId('app-active-vertex')).toHaveText('');
}

test('B343: 鍵を開けた［選択］で、面の境に重ねた線情報と小さい面情報を押して離すと、その地物を選ぶ（頂点を掴まない）', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp();
  try {
    // 前提: 下の形では、押す点から頂点までが掴む半径の下限より近い。
    expect(SPACING_PX / 2).toBeLessThan(GRAB_RADIUS_MIN_PX);
    expect(SMALL_HALF_PX * Math.SQRT2).toBeLessThan(GRAB_RADIUS_MIN_PX);

    await armAddAreaTool(page);
    const b = await addInputLayerBox(page);
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    const top = cy - 40;
    const edge: ScreenPoint[] = [];
    for (let x = cx - 80; x <= cx + 80; x += SPACING_PX) edge.push([x, top]);
    const zoneId = await drawFace(page, [...edge, [cx + 80, cy + 40], [cx - 80, cy + 40]], { name: '区域' });
    const lineId = await drawLine(page, edge, '境の線');
    expect(lineId).not.toBe(zoneId);
    await armAddAreaTool(page);
    const small: ScreenPoint = [cx + 140, cy];
    const smallId = await drawFace(page, squareCorners(small[0], small[1], SMALL_HALF_PX), { name: '小さい面' });

    // 鍵を開けたまま［選択］へ持ち替える。
    await page.getByTestId('tool-edit.select').click();
    await expect(page.getByTestId('app-mode')).toHaveText('edit');
    await expect(page.getByTestId('app-active-tool')).toHaveText('edit.select');

    // 線の上の、2 つの頂点のちょうど真ん中（どちらの頂点からも 5 画素）。
    const onLine: ScreenPoint = [cx + SPACING_PX / 2, top];
    await expectSelectPicks(page, onLine, lineId);
    await expectSelectPicks(page, small, smallId);
    // 面の内側の、辺から離れた所は面情報。
    await expectSelectPicks(page, [cx, cy + 10], zoneId);

    // 比べ: ［頂点］の道具で同じ点を押すと、頂点を掴む。
    await page.getByTestId('tool-edit.vertex').click();
    await page.mouse.click(onLine[0], onLine[1]);
    await expect(page.getByTestId('app-active-vertex')).not.toHaveText('');
  } finally {
    await app.close();
  }
});
