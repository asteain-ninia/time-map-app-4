// バグ狩り 2026-11-08 の 1-7: 一覧で絞り込んでも、スクロールの位置が前のまま残り、上の結果が
// 隠れる。絞り込みの条件が変わったら一覧を先頭へ戻す。
//
// スクロールの位置は jsdom では測れない（教訓 5.49 / 5.62）ので実アプリで見る。
//
//   npm run build && npx playwright test e2e/ledger-filter-scroll.spec.ts

import { expect, test } from '@playwright/test';

import { launchApp, loadSyntheticProject } from './helpers';

test('下のほうまで送った一覧で絞り込むと、先頭の行が見える位置に戻る', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp();
  try {
    await loadSyntheticProject(page, 5000);
    const scroller = page.getByTestId('ledger-scroller');
    await scroller.evaluate((el) => {
      el.scrollTop = 28 * 3000;
    });
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(50_000);
    await expect(page.getByTestId('ledger-row-syn-3000')).toHaveCount(1);

    // 「合成地物10」は 1000〜1099 の 100 行（窓より多く、スクロールの余地が残る件数）。
    await page.getByTestId('unified-list-filter').fill('合成地物10');
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop), { message: '絞り込んだあと先頭へ戻っていない' }).toBe(0);
    await expect(page.getByTestId('ledger-row-syn-1000')).toHaveCount(1);
    // 先頭の行が器と交差している（教訓 5.62: toBeVisible で測らない）。
    await expect.poll(() => page.evaluate(() => {
      const row = document.querySelector('[data-testid="ledger-row-syn-1000"]');
      const box = document.querySelector('[data-testid="ledger-scroller"]');
      if (row === null || box === null) return -1;
      const r = row.getBoundingClientRect();
      const s = box.getBoundingClientRect();
      return Math.max(0, Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top));
    }), { message: '絞り込みの先頭の行が一覧の器の外にある' }).toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});
