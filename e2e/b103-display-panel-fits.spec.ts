// B103: 800×600 で「表示 ▾」の説明文が右端で切れず、横にスクロールしなくても読める。
import { expect, test } from '@playwright/test';

import { launchApp, leaveViewMode, loadSyntheticProject, resizeWindow } from './helpers';

test('B103: 800×600 の「表示 ▾」の説明文は、横にスクロールせずに全部読める', async () => {
  const { app, page } = await launchApp();
  try {
    await resizeWindow(app, page, 800, 600);
    // 合成データの地物は種別を持つので、種別ごとの行も出る。
    await loadSyntheticProject(page, 10);
    await leaveViewMode(page);
    const button = page.getByTestId('option-display-button');
    if (!(await button.isVisible())) await page.getByTestId('option-bar-overflow').click();
    await button.click();
    const panel = page.getByTestId('option-display-panel');
    await expect(page.getByTestId('display-filter')).toBeVisible();
    const measured = await panel.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const right = box.left + el.clientLeft + el.clientWidth;
      const over: string[] = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        if ([...range.getClientRects()].some((r) => r.right > right + 0.5)) over.push(node.textContent ?? '');
      }
      return { scroll: el.scrollWidth - el.clientWidth, over, insideWindow: box.right <= window.innerWidth };
    });
    expect(measured).toEqual({ scroll: 0, over: [], insideWindow: true });
  } finally {
    await app.close();
  }
});
