// B123・B124（2026-11-03 の所有者の裁定）: 画面下の時間軸に、表示範囲の右端の年と、
// 錨の名前を出す。
//
// **jsdom では測れないものだけをここで測る**（教訓 5.49）。右端の年が軸の右端の真上に
// 並ぶか（実寸）と、帯に入る名前だけが描かれるか（canvas の中身は観測口で読む）。

import { expect, test, type Page } from '@playwright/test';

import { formatYear } from '../src/ui/timeline/time-display';

import { jumpToYear, launchApp, railView } from './helpers';

/** 窓の大きさを変えて、レイアウトが落ち着くまで待つ。 */
async function resizeWindow(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(150);
}

test.describe('B123 — 表示範囲の右端の年', () => {
  test('左端と対になって右端の年が出て、拡大・横送りで動き、軸の右端の真上に並ぶ', async () => {
    const { app, page } = await launchApp();
    try {
      await resizeWindow(page, 1280, 800);
      const min = page.getByTestId('rail-view-min');
      const max = page.getByTestId('rail-view-max');
      // 全体表示では時間軸の両端。
      let view = await railView(page);
      await expect(min).toHaveText(formatYear(view.minYear));
      await expect(max).toHaveText(formatYear(view.maxYear));
      const fullMax = view.maxYear;

      // 拡大すると右端が手前へ来る（観測の右端と同じ値）。
      await jumpToYear(page, 1200);
      for (let i = 0; i < 3; i += 1) await page.getByTestId('rail-zoom-in').click();
      await expect.poll(async () => (await railView(page)).maxYear).toBeLessThan(fullMax);
      view = await railView(page);
      await expect(max).toHaveText(formatYear(view.maxYear));
      await expect(min).toHaveText(formatYear(view.minYear));

      // Shift＋ホイールで横へ送ると、両端が一緒に動く。
      const lane = (await page.getByTestId('anchor-lane').boundingBox())!;
      await page.mouse.move(lane.x + lane.width / 2, lane.y + lane.height / 2);
      await page.keyboard.down('Shift');
      for (let i = 0; i < 2; i += 1) await page.mouse.wheel(0, 120);
      await page.keyboard.up('Shift');
      await expect.poll(async () => (await railView(page)).maxYear).toBeGreaterThan(view.maxYear);
      const moved = await railView(page);
      await expect(max).toHaveText(formatYear(moved.maxYear));
      await expect(min).toHaveText(formatYear(moved.minYear));
      // 半端な日の誤差が文字に出ない（左端と同じ）。
      expect(await max.textContent()).not.toMatch(/\.\d{3}/);

      // 置き場所: 左端の年は軸の左端に、右端の年は軸の右端に揃う（±2px）。
      const laneBox = (await page.getByTestId('rail-lane').boundingBox())!;
      const minBox = (await min.boundingBox())!;
      const maxBox = (await max.boundingBox())!;
      expect(Math.abs(minBox.x - laneBox.x)).toBeLessThanOrEqual(2);
      expect(Math.abs(maxBox.x + maxBox.width - (laneBox.x + laneBox.width))).toBeLessThanOrEqual(2);
      // 文字が器の中に収まっている（切れていない）。
      const clipped = await max.evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(clipped, '右端の年が枠に入りきらない').toBe(false);
    } finally {
      await app.close();
    }
  });

  test('いちばん狭い窓（800px）でも右端の年が読み取りの段からはみ出さない', async () => {
    const { app, page } = await launchApp();
    try {
      await resizeWindow(page, 800, 800);
      const max = page.getByTestId('rail-view-max');
      await expect(max).toBeVisible();
      const readout = (await page.getByTestId('rail-readout').boundingBox())!;
      const box = (await max.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(readout.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(readout.x + readout.width + 1);
      const clipped = await max.evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(clipped).toBe(false);
    } finally {
      await app.close();
    }
  });
});
