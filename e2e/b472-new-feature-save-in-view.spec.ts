// B472: 窓が低いと、新しい地物の名前を入れる欄の［保存］が右サイドバーの区画の下へ切れ、その位置を
// 押すと下の時刻レールに当たって保存されなかった。分割・穴あけ・面の追加は同じ欄を使うので 3 つとも見る。
//
// 押すのは Playwright の `click()` でなく生のマウスで行う。`click()` は切れた部品を先に巻き取ってから
// 押すので、切れたままでも通ってしまう（教訓 5.105）。

import { expect, test, type Page } from '@playwright/test';

import {
  addInputLayerBox,
  armAddAreaTool,
  drawFace,
  enterEditMode,
  launchApp,
  placeVertices,
  squareCorners,
  targetSelectedFace,
} from './helpers';

const SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 700 },
  { width: 800, height: 600 },
] as const;

const HALF = 70;

/** 部品の中心を押すと、その部品自身に当たるか。 */
async function centerHits(page: Page, testId: string): Promise<boolean> {
  return page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && el.contains(hit);
  });
}

async function openForm(page: Page, tool: 'knife' | 'drill' | 'area'): Promise<void> {
  await armAddAreaTool(page);
  const b = await addInputLayerBox(page);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  if (tool === 'area') {
    await placeVertices(page, squareCorners(cx, cy, HALF));
    await page.keyboard.press('Enter');
    return;
  }
  await drawFace(page, squareCorners(cx, cy, HALF));
  await enterEditMode(page);
  await page.getByTestId(`tool-edit.${tool}`).click();
  await targetSelectedFace(page, `edit.${tool}`, cx, cy);
  if (tool === 'knife') {
    await page.mouse.click(cx - HALF - 30, cy + 10);
    await page.mouse.click(cx + HALF + 30, cy + 10);
    await page.getByTestId('knife-confirm-cut').click();
    await page.getByTestId('knife-choose-0').click();
    await page.getByTestId('knife-confirm-inheritor').click();
    return;
  }
  for (const [dx, dy] of [
    [-30, -30],
    [30, -30],
    [0, 30],
  ] as const) {
    await page.mouse.click(cx + dx, cy + dy);
  }
  await page.getByTestId('drill-confirm').click();
}

for (const size of SIZES) {
  for (const tool of ['knife', 'drill', 'area'] as const) {
    test(`B472: ${String(size.width)}x${String(size.height)} で［保存］が 1 回の押下で効く（${tool}）`, async () => {
      const { app, page } = await launchApp();
      try {
        await page.setViewportSize(size);
        await openForm(page, tool);
        const form = page.getByTestId('add-property-form');
        await expect(form).toBeVisible();

        for (const id of ['add-name', 'add-save', 'add-form-cancel']) {
          expect(await centerHits(page, id), `${id} が押せる位置に見える`).toBe(true);
        }
        // 種別の欄は、欄の並びを巻き取れば［保存］に隠れずに出る。
        await page.getByTestId('add-kind-label').scrollIntoViewIfNeeded();
        expect(await centerHits(page, 'add-kind-label'), '種別の欄に届く').toBe(true);

        const save = await page.getByTestId('add-save').boundingBox();
        if (save === null) throw new Error('［保存］の矩形が取れない');
        await page.mouse.click(save.x + save.width / 2, save.y + save.height / 2);
        await expect(form).toHaveCount(0);
        await expect(page.getByTestId('app-can-undo')).toHaveText('1');
      } finally {
        await app.close();
      }
    });
  }
}
