// B734: 断りの文がオプションバーの「次の一手」の枠より長いとき、地図の上の端に全文を出す。
// 帯の高さは固定なので、知らせが出ても地図と時間軸は動かない。地図のクリックも遮らない。
import { expect, test } from '@playwright/test';

import { ADD_STRINGS } from '../src/ui/add/strings';

import { addInputLayerBox, armAddAreaTool, drawFace, launchApp, resizeWindow, squareCorners } from './helpers';

const NAME = 'カル連合';

for (const size of [
  { width: 800, height: 600 },
  { width: 1280, height: 720 },
]) {
  const label = `${String(size.width)}×${String(size.height)}`;

  test(`B734: ${label} で、枠に入り切らない断りの全文が窓の中に見え、地図と時間軸が動かない`, async () => {
    const { app, page } = await launchApp();
    try {
      await resizeWindow(app, page, size.width, size.height);
      await armAddAreaTool(page);
      const map = await addInputLayerBox(page);
      const center = { x: map.x + map.width / 2, y: map.y + map.height / 2 };
      await drawFace(page, squareCorners(center.x, center.y, 80), { name: NAME });
      await armAddAreaTool(page);

      const notice = page.getByTestId('clipped-notice');
      const regions = (): Promise<unknown> =>
        page.evaluate(() =>
          ['.map-area', '.app-shell__timeline', '.option-bar', '.statusbar'].map((selector) => {
            const r = document.querySelector(selector)!.getBoundingClientRect();
            return [r.left, r.top, r.width, r.height];
          }),
        );
      const before = await regions();
      // 普通の案内は、枠で切れていても地図の上には出さない。
      await expect(notice).toHaveCount(0);

      // 国の中に描き始めるときの案内も断りではないので、枠で切れていても重ねない。
      const text = page.locator('.option-bar__next-text');
      await page.mouse.move(center.x - 10, center.y);
      await page.mouse.move(center.x, center.y);
      await expect(text).toHaveText(ADD_STRINGS.insideTerminalNesting(NAME));
      expect(await text.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
      await expect(notice).toHaveCount(0);

      // 1 点目は外側。2 点目で内側を押すと断られる。
      await page.mouse.click(center.x - 110, center.y);
      await expect(notice).toHaveCount(0);
      await page.mouse.click(center.x, center.y);
      await expect(text).toContainText(`ここは「${NAME}」の内側です`);
      // 枠の中では切れている（切れていなければ、下の確認は何も見ていない）。
      expect(await text.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);

      await expect(notice).toBeVisible();
      await expect(notice).toHaveText((await text.textContent())!);
      const shown = await notice.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const t = range.getBoundingClientRect();
        const cell = document.querySelector('.map-area')!.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          textInBox: t.left >= r.left && t.right <= r.right && t.top >= r.top && t.bottom <= r.bottom,
          boxInMap: r.left >= cell.left && r.right <= cell.right && r.top >= cell.top && r.bottom <= cell.bottom,
          hitIsNotice: hit !== null && el.contains(hit),
        };
      });
      expect(shown, label).toEqual({ textInBox: true, boxInMap: true, hitIsNotice: false });
      expect(await regions(), `${label}: 地図・時間軸・帯の位置`).toEqual(before);

      // 外側に頂点を配置すると断りが引っ込み、全文も消える。
      await page.mouse.click(center.x - 110, center.y + 60);
      await expect(page.getByTestId('option-bar-target')).toContainText('2');
      await expect(notice).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
