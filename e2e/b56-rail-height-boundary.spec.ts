// B56: 道具ボタンは設計書 §C.3 の既定 36px。1366×768 ではレールに縦スクロールバーが出ず、窓の高さ
// 689px 以下で縦スクロールバーが出る分だけレールの幅を 88px から 104px へ広げる（shell.css の
// @media (max-height: 689px)）。寸法の予算の計算は shell-layout.test.ts が CSS を読んで
// 固定するので、ここでは実際のウィンドウを境界の両側に動かして、幅の切り替わりとスクロールバーの
// 有無だけを確認する。

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { launchApp } from './helpers';

async function setContentSize(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size: { width: number; height: number }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win !== undefined) win.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  // ウィンドウ管理側の丸めで innerHeight が 2px ずれることがあるので、正確な高さではなく
  // 「指定高さの ±2px に収まった」ことだけを待つ。境界の正確さは shell-layout.test.ts が CSS の
  // 数値で固定する。
  await expect
    .poll(() => page.evaluate(() => window.innerHeight))
    .toBeLessThanOrEqual(height + 2);
  await expect.poll(() => page.evaluate(() => window.innerHeight)).toBeGreaterThanOrEqual(height - 2);
}

async function railMetrics(page: Page): Promise<{
  railWidth: number;
  buttonHeight: number;
  scrollable: boolean;
}> {
  return page.evaluate(() => {
    const rail = document.querySelector('.app-shell__toolbar')!;
    const button = document.querySelector('.toolbar button')!;
    return {
      railWidth: rail.getBoundingClientRect().width,
      buttonHeight: button.getBoundingClientRect().height,
      scrollable: rail.scrollHeight > rail.clientHeight,
    };
  });
}

test('B56/B476: 690〜702px では道具が収まり、689px 以下は送れる', async () => {
  const { app, page } = await launchApp();
  try {
    await setContentSize(app, page, 1366, 768);
    await expect.poll(async () => (await railMetrics(page)).railWidth).toBe(88);
    const tall = await railMetrics(page);
    expect(tall.buttonHeight).toBe(36);
    expect(tall.scrollable).toBe(false);

    // 正確な境界では実際の innerHeight から期待値を決める（窓管理側の 2px の丸め）。
    for (const height of [702, 701, 700, 699, 695, 694, 693, 691, 690, 689, 688, 600]) {
      await setContentSize(app, page, 1280, height);
      await expect.poll(async () => {
        const actual = await page.evaluate(() => window.innerHeight);
        const metrics = await railMetrics(page);
        return { correctWidth: metrics.railWidth === (actual <= 689 ? 104 : 88),
          correctScroll: metrics.scrollable === (actual <= 689), buttonHeight: metrics.buttonHeight };
      }).toEqual({ correctWidth: true, correctScroll: true, buttonHeight: 36 });
    }
    // 広がった分でボタンの名前が切れない（横にはみ出さない）。
    const clipped = await page.evaluate(() =>
      [...document.querySelectorAll('.toolbar button')].filter(
        (b) => b.scrollWidth > b.clientWidth,
      ).length,
    );
    expect(clipped).toBe(0);

    // 戻せば 88px に戻る（片道の切り替わりでない）。
    await setContentSize(app, page, 1280, 768);
    await expect.poll(async () => (await railMetrics(page)).railWidth).toBe(88);
  } finally {
    await app.close();
  }
});
