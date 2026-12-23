// B56: 道具ボタンは設計書 §C.3 の既定 36px。1366×768 ではレールに縦の
// 条が出ず、窓の高さ 687px 以下で条が出る分だけレールの幅を 88px から
// 104px へ広げる（shell.css の @media (max-height: 687px)）。予算の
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

test('B56: 窓の高さ 687px を境にレールの幅が切り替わり、1366×768 では条が出ない', async () => {
  const { app, page } = await launchApp();
  try {
    await setContentSize(app, page, 1366, 768);
    await expect.poll(async () => (await railMetrics(page)).railWidth).toBe(88);
    const tall = await railMetrics(page);
    expect(tall.buttonHeight).toBe(36);
    expect(tall.scrollable).toBe(false);

    // 境界のすぐ上（688px）はまだ 88px、境界以下（684px）で 104px へ広がる。
    await setContentSize(app, page, 1280, 688);
    await expect.poll(async () => (await railMetrics(page)).railWidth).toBe(88);
    await setContentSize(app, page, 1280, 684);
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

// B476: 道具が全部見えている高さでも、下の余白が入らないだけで縦の条が出ていた（高さ 690〜700px で 2px）。
// 条が出るのは、いちばん下の道具が切れるときだけ、という関係を高さを刻んで確かめる。
test('B476: 縦の条は、いちばん下の道具が切れる高さでだけ出る', async () => {
  const { app, page } = await launchApp();
  try {
    const wrong: string[] = [];
    let withBar = 0;
    for (let height = 706; height >= 680; height -= 2) {
      await page.setViewportSize({ width: 1280, height });
      // 表示倍率の丸めで 1〜2px ずれることがある。条の有無と道具の切れを同じ高さで比べるので、
      // 頼んだ高さちょうどでなくてよい。
      await expect
        .poll(() => page.evaluate((h) => Math.abs(window.innerHeight - h), height))
        .toBeLessThanOrEqual(2);
      const m = await page.evaluate(() => {
        const rail = document.querySelector('.app-shell__toolbar')!;
        const buttons = document.querySelectorAll('.toolbar button');
        const last = buttons[buttons.length - 1]!.getBoundingClientRect();
        return {
          height: window.innerHeight,
          bar: rail.scrollHeight > rail.clientHeight,
          // 1px に満たない端数は、表示倍率による丸めなので切れたと数えない。
          cut: last.bottom - rail.getBoundingClientRect().bottom >= 0.5,
          over: rail.scrollHeight - rail.clientHeight,
        };
      });
      if (m.bar) withBar += 1;
      if (m.bar !== m.cut) wrong.push(`${String(m.height)}px: 条 ${String(m.over)}px、道具が切れた ${String(m.cut)}`);
    }
    expect(wrong).toEqual([]);
    // 条が出る高さも範囲に入っている（検査が空振りしていない）。
    expect(withBar).toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});
