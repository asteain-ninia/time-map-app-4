// B599: 最初の案内を、キーボードだけで閉じられるかを実際のウィンドウで確認する。Tab を押すたびに
// フォーカスのある要素を記録し、［閉じる］に届くまでの回数を出す。届いたら Enter で閉じる。同じ要素に 2
// 回止まったら（フォーカスがループして案内に届かない）、通った順を添えてテストを失敗させる。DOM の
// 並びでの移動順は `src/ui/app-first-run-guide-keyboard-b599.test.tsx` で確認する。ここでは、
// スクロールコンテナや無効化された要素で変わる実際の回数と、フォーカスがキーボード操作として視覚的に
// 見えているかを確認する。
import { expect, test } from '@playwright/test';

import { launchApp } from './helpers';

/** これを超えたら届かないとみなす回数。 */
const LIMIT = 200;

interface Stop {
  readonly name: string;
  readonly repeated: boolean;
}

test('B599: 起動した直後の Esc 1 回で最初の案内が閉じる', async () => {
  const { app, page } = await launchApp({ keepFirstRunGuide: true });
  try {
    await expect(page.getByTestId('first-run-guide')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('first-run-guide')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('B599: 最初の案内の［閉じる］に Tab で届き、Enter で閉じる', async () => {
  const { app, page } = await launchApp({ keepFirstRunGuide: true });
  try {
    await expect(page.getByTestId('first-run-guide')).toBeVisible();

    const seen: string[] = [];
    let reached = 0;
    for (let i = 1; i <= LIMIT; i += 1) {
      await page.keyboard.press('Tab');
      const stop: Stop = await page.evaluate(() => {
        const el = document.activeElement;
        if (el === null || el === document.body) return { name: '(なし)', repeated: false };
        const repeated = el.hasAttribute('data-b599-seen');
        el.setAttribute('data-b599-seen', '');
        const label = el.getAttribute('aria-label') ?? (el.textContent ?? '').trim().slice(0, 12);
        const name = el.getAttribute('data-testid') ?? `${el.tagName.toLowerCase()}.${el.className}:${label}`;
        return { name, repeated };
      });
      seen.push(stop.name);
      expect(stop.repeated, `${String(i)} 回目で同じ部品に戻った: ${seen.join(' → ')}`).toBe(false);
      if (stop.name === 'first-run-guide-close') {
        reached = i;
        break;
      }
    }
    expect(reached, `Tab を ${String(LIMIT)} 回押しても［閉じる］に届かない: ${seen.join(' → ')}`).toBeGreaterThan(0);
    // 届くまでの回数と順路を、結果に残す（回数は部品の数で変わるので、値そのものは固定しない）。
    test.info().annotations.push({
      type: '［閉じる］に届くまでの Tab の回数',
      description: `${String(reached)} 回: ${seen.join(' → ')}`,
    });
    console.log(`B599: ［閉じる］に届くまでの Tab は ${String(reached)} 回。順路: ${seen.join(' → ')}`);

    // ［閉じる］の 1 つ前は［今後表示しない］。
    expect(seen.at(-2)).toBe('first-run-guide-dismiss');
    const close = page.getByTestId('first-run-guide-close');
    await expect(close).toBeFocused();
    // キーボードで届いた焦点として扱われている（焦点の枠を出す条件）。
    expect(await close.evaluate((el) => el.matches(':focus-visible'))).toBe(true);

    await page.keyboard.press('Enter');
    await expect(page.getByTestId('first-run-guide')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
