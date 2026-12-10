// 描く道具で形を確定したあと、カーソルを追う仮の頂点と辺（地図を出た所への辺）を地図に残さない。
//
// 症状（マニュアルの録画）: ［▱ 面］で頂点を打ち、ポインタを上の帯の［閉じて確定］へ動かして押すと、
// ポインタが地図を出た所に仮の頂点が描かれ、最後の頂点からそこへ辺が引かれたまま、［保存］まで残った。
// ［╱ 線］の［線を確定］も同じ。確定のボタンは地図の外にあるので、押す前に必ずポインタが地図を出る。
//
// 原因: 確定が、作図の状態からカーソルの位置（下見の点）を捨てていなかった。ポインタが地図の中に
// あるまま Enter で確定しても同じ点が残る（単体の `AddToolController.test.tsx`）。
//
// 見ること: 地図に描いている道具の重ね描きの数（`__E2E__.getPrimitiveCounts().preview`）。確定の前は
// 置いた形にカーソルへの辺と仮の頂点の 2 つが足されていて、確定のあとは 2 つ減る。置いた形は残る。

import { test, expect, type Page } from '@playwright/test';

import { addInputLayerBox, enterAddMode, launchApp, placeVertices, squareCorners } from './helpers';

/** いま地図に描いている道具の重ね描きの数。 */
async function overlayCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const e2e = (window as unknown as {
      __E2E__?: { getPrimitiveCounts: () => { preview: number } };
    }).__E2E__;
    return e2e === undefined ? -1 : e2e.getPrimitiveCounts().preview;
  });
}

/** 地図の中から確定のボタンへ、地図の縁を通ってポインタを動かす（録画の道具と同じ動き）。 */
async function moveOutToComplete(page: Page, from: { x: number; y: number }): Promise<void> {
  const box = await page.getByTestId('add-complete').boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(from.x, from.y);
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2, { steps: 24 });
}

for (const tool of ['tool-add.area', 'tool-add.line'] as const) {
  test(`${tool}: ポインタが地図を出てから確定を押すと、地図を出た所への辺と仮の頂点が消える`, async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await enterAddMode(page);
      const button = page.getByTestId(tool);
      if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');

      const b = await addInputLayerBox(page);
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      const corners = squareCorners(cx, cy, 80);
      await placeVertices(page, corners);
      await expect(page.getByTestId('add-vertex-count')).toHaveText(String(corners.length));

      // 地図の右上の内側から、上の帯の確定のボタンへ動かす。
      await moveOutToComplete(page, { x: b.x + b.width - 40, y: b.y + 40 });
      // 置いた形だけの数: 面は下塗り・置いた辺・閉じる辺・頂点の目印、線は置いた辺・頂点の目印。
      const placedOnly = tool === 'tool-add.area' ? corners.length + 3 : corners.length + 1;
      // 押す前: 置いた形に、地図を出た所への辺と仮の頂点の 2 つが足されている。
      await expect.poll(() => overlayCount(page)).toBe(placedOnly + 2);

      await page.getByTestId('add-complete').click();
      await expect(page.getByTestId('add-property-form')).toBeVisible();
      // 押した後: カーソルを追う 2 つだけが消え、置いた形はそのまま残る。
      await expect.poll(() => overlayCount(page)).toBe(placedOnly);
    } finally {
      await app.close();
    }
  });
}
