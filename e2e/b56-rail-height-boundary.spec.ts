// B56: 道具ボタンは設計書 §C.3 の既定 36px。1366×768 ではレールに縦の
// 条が出ず、窓の高さ 701px 以下で条が出る分だけレールの幅を 88px から
// 104px へ広げる（shell.css の @media (max-height: 701px)）。予算の
// 計算は shell-layout.test.ts が CSS を読んで固定するので、ここでは
// 実窓を境界の両側へ動かして幅の切り替わりと条の有無だけを見る。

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
  // 窓管理側の丸めで innerHeight が 1px ずれることがあるので、正確な高さ
  // でなく「その高さ以下に収まった」ことだけを待つ。境界の正確さは
  // shell-layout.test.ts が CSS の数値で固定する。
  await expect
    .poll(() => page.evaluate(() => window.innerHeight))
    .toBeLessThanOrEqual(height + 1);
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

test('B56: 窓の高さ 701px を境にレールの幅が切り替わり、1366×768 では条が出ない', async () => {
  const { app, page } = await launchApp();
  try {
    await setContentSize(app, page, 1366, 768);
    await expect.poll(async () => (await railMetrics(page)).railWidth).toBe(88);
    const tall = await railMetrics(page);
    expect(tall.buttonHeight).toBe(36);
    expect(tall.scrollable).toBe(false);

    // 境界のすぐ上（702px）はまだ 88px、境界以下（700px）で 104px へ広がる。
    await setContentSize(app, page, 1280, 702);
    await expect.poll(async () => (await railMetrics(page)).railWidth).toBe(88);
    await setContentSize(app, page, 1280, 700);
    await expect.poll(async () => (await railMetrics(page)).railWidth).toBe(104);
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
