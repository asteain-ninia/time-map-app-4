// B501: 右サイドバー全体に送り棒が出て、幅を食っていた。仕切りの枠線が高さの外へ足されていたのと、仕切りを
// 下げた後に窓を縮めると上の区画が縮まなかったため。窓の高さと仕切りの位置ごとに、区画の合計が枠に収まることを見る。

import { expect, test, type Page } from '@playwright/test';

import { launchApp } from './helpers';

const SIZES = [
  { width: 800, height: 600 },
  { width: 1024, height: 700 },
  { width: 1280, height: 800 },
  { width: 1600, height: 1000 },
] as const;

async function sidebarOverflow(page: Page): Promise<{ readonly hidden: number; readonly barWidth: number }> {
  return page.getByTestId('sidebar').evaluate((sidebar) => {
    const frame = sidebar.closest<HTMLElement>('.app-shell__sidebar');
    if (frame === null) throw new Error('右サイドバーの枠が無い');
    const border = Number.parseFloat(getComputedStyle(frame).borderLeftWidth);
    return {
      hidden: frame.scrollHeight - frame.clientHeight,
      barWidth: Math.round(frame.offsetWidth - frame.clientWidth - border),
    };
  });
}

async function expectNoScrollbar(page: Page, label: string): Promise<void> {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await expect
      .poll(() => sidebarOverflow(page), { message: `${label} ${String(size.width)}x${String(size.height)}`, timeout: 3_000 })
      .toEqual({ hidden: 0, barWidth: 0 });
  }
}

test('B501: 右サイドバー全体に送り棒が出ない（仕切りを動かさない・動かした後・その後に窓を縮める）', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    await expectNoScrollbar(page, '仕切りを動かさない');
    const splitter = page.getByTestId('sidebar-splitter');
    for (const start of SIZES) {
      for (const key of ['End', 'Home']) {
        await page.setViewportSize(start);
        await splitter.press(key);
        await expectNoScrollbar(page, `${String(start.height)}px の窓で ${key} を押した後`);
      }
    }
  } finally {
    await app.close();
  }
});

test('B501: 窓を縮めた後に広げると、仕切りで決めた高さへ戻る。縮んだ位置からも矢印で動く', async () => {
  const { app, page } = await launchApp();
  try {
    const list = page.getByTestId('sidebar-panel-list');
    const height = (): Promise<number> => list.evaluate((el) => Math.round(el.getBoundingClientRect().height));
    const splitter = page.getByTestId('sidebar-splitter');
    await page.setViewportSize({ width: 1600, height: 1000 });
    await splitter.press('End');
    const chosen = await height();
    await page.setViewportSize({ width: 1024, height: 700 });
    await expect.poll(height).toBeLessThan(chosen);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await expect.poll(height).toBe(chosen);

    await page.setViewportSize({ width: 1024, height: 700 });
    await expect.poll(height).toBeLessThan(chosen);
    const shrunk = await height();
    await splitter.press('ArrowUp');
    await expect.poll(height).toBe(shrunk - 16);
  } finally {
    await app.close();
  }
});
