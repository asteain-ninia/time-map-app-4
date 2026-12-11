// 描く道具で形を確定したあと、カーソルを追う仮の頂点と辺（地図を出た所への辺）を地図に残さない。
//
// 症状（マニュアルの録画）: ［▱ 面］で頂点を打ち、ポインタを上の帯の［閉じて確定］へ動かして押すと、
// ポインタが地図を出た所に仮の頂点が描かれ、最後の頂点からそこへ辺が引かれたまま、［保存］まで残った。
// ［╱ 線］の［線を確定］も同じ。確定のボタンは地図の外にあるので、押す前に必ずポインタが地図を出る。
//
// 原因: 確定が、作図の状態からカーソルの位置（下見の点）を捨てていなかった。ポインタが地図の中に
// あるまま Enter で確定しても同じ点が残る（単体の `AddToolController.test.tsx`）。
//
// 見ること: 地図に描いている道具の重ね描きの数（`__E2E__.getPrimitiveCounts().preview`）。地図の中では
// 置いた形にカーソルへの辺と仮の頂点の 2 つが足されていて、確定のあとは 2 つ減る。置いた形は残る。
//
// B338（所有者の答え 2026-12-11 の問 23）: ポインタが地図を出た時点で、カーソルへの辺と仮の頂点は消える。
// 地図へ戻れば、また出る。確定のボタンへ向かう間も、地図を出た所に止まった形は見せない。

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
  test(`${tool}: ポインタが地図を出るとカーソルへの辺と仮の頂点が消え、戻ればまた出る。確定の後も残らない`, async () => {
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

      // 置いた形だけの数: 面は下塗り・置いた辺・閉じる辺・頂点の目印、線は置いた辺・頂点の目印。
      const placedOnly = tool === 'tool-add.area' ? corners.length + 3 : corners.length + 1;
      // 地図の中: 置いた形に、カーソルへの辺と仮の頂点の 2 つが足されている。
      await page.mouse.move(b.x + b.width - 40, b.y + 40, { steps: 4 });
      await expect.poll(() => overlayCount(page)).toBe(placedOnly + 2);
      // 地図の右上の内側から、上の帯の確定のボタンへ動かす。地図を出た所で 2 つが消える（B338）。
      await moveOutToComplete(page, { x: b.x + b.width - 40, y: b.y + 40 });
      await expect.poll(() => overlayCount(page)).toBe(placedOnly);
      // 地図へ戻ると、また出る。もう一度確定のボタンへ向かう。
      await page.mouse.move(b.x + b.width - 60, b.y + 60, { steps: 6 });
      await expect.poll(() => overlayCount(page)).toBe(placedOnly + 2);
      await moveOutToComplete(page, { x: b.x + b.width - 40, y: b.y + 40 });
      await expect.poll(() => overlayCount(page)).toBe(placedOnly);
      await expect(page.getByTestId('add-vertex-count')).toHaveText(String(corners.length));

      await page.getByTestId('add-complete').click();
      await expect(page.getByTestId('add-property-form')).toBeVisible();
      // 押した後: 置いた形はそのまま残る。
      await expect.poll(() => overlayCount(page)).toBe(placedOnly);
    } finally {
      await app.close();
    }
  });
}

test('tool-add.area: ポインタを地図の中に置いたまま Enter で確定しても、カーソルへの辺と仮の頂点が残らない', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    await enterAddMode(page);
    const button = page.getByTestId('tool-add.area');
    if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');

    const b = await addInputLayerBox(page);
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    const corners = squareCorners(cx, cy, 80);
    await placeVertices(page, corners);
    await expect(page.getByTestId('add-vertex-count')).toHaveText(String(corners.length));
    const placedOnly = corners.length + 3;

    // 地図を出ずに確定する唯一の経路。カーソルは地図の中のまま。
    await page.mouse.move(b.x + b.width - 40, b.y + 40, { steps: 4 });
    await expect.poll(() => overlayCount(page)).toBe(placedOnly + 2);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('add-property-form')).toBeVisible();
    await expect.poll(() => overlayCount(page)).toBe(placedOnly);
  } finally {
    await app.close();
  }
});
