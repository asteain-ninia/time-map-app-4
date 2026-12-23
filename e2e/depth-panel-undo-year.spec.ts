// 「深さ ▾」を開いている間の Ctrl+Z は断る。断った打鍵で、点も年の欄の値も変わらない。
//
// アプリの取り消しは止まっても、打鍵の既定の動き（ブラウザの文字の取り消し）を止めないと、前に
// 書き替えた年の欄の値のほうが戻る。焦点は「深さ ▾」のボタンにあるので、触っていない欄が変わって
// 見える。年の欄に一度も書いていなければ戻る文字が無いので、その形も並べて通す。

import { expect, test } from '@playwright/test';

import { APP_STRINGS, MENU_ITEM_LABELS } from '../src/ui/shell/strings';

import {
  addInputLayerBox,
  armAddAreaTool,
  jumpControls,
  jumpToYear,
  launchApp,
  placeVertices,
} from './helpers';

for (const { title, years } of [
  { title: '年の欄に書いていない', years: [] },
  { title: '年の欄に 2 回書いた', years: [1200, 1500] },
]) {
  test(`「深さ ▾」を開いて Ctrl+Z: 断りの文が出て、点も年の欄も変わらない（${title}）`, async () => {
    const { app, page } = await launchApp();
    try {
      for (const year of years) await jumpToYear(page, year);
      const field = jumpControls(page).year;
      const current = page.getByTestId('timeline-current');
      const typed = await field.inputValue();
      const shown = (await current.textContent()) ?? '';

      await armAddAreaTool(page);
      const b = await addInputLayerBox(page);
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      await placeVertices(page, [[cx - 60, cy], [cx + 60, cy], [cx, cy + 60]]);
      const count = page.getByTestId('add-vertex-count');
      await expect(count).toHaveText('3');

      const panel = page.getByTestId('option-depth-panel');
      await page.getByTestId('option-depth-button').click();
      await expect(panel).toBeVisible();
      await page.keyboard.press('Control+z');

      await expect(page.getByTestId('statusbar-result')).toContainText(
        APP_STRINGS.shortcutBusyPopover(MENU_ITEM_LABELS['edit.undo']),
      );
      await expect(panel).toBeVisible();
      await expect(count).toHaveText('3');
      await expect(current).toHaveText(shown);
      // 文字の取り消しは打鍵と同じ処理の中で済むので、断りの文が出た後に 1 回読めば足りる。
      expect(await field.inputValue(), '年の欄の値').toBe(typed);

      // 板を閉じれば、同じ打鍵が点を 1 つ戻す。
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await page.keyboard.press('Control+z');
      await expect(count).toHaveText('2');
      expect(await field.inputValue(), '閉じた後の年の欄の値').toBe(typed);
    } finally {
      await app.close();
    }
  });
}
