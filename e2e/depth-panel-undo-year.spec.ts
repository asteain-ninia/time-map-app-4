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
  commitOneFace,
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
      // 文字の取り消しはキー入力と同じ処理の中で完了するため、断りの文が表示された後に 1
      // 回確認すればよい。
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

// B499: パネルの中の数値欄にフォーカスがあるとき。取り消す文字がその欄に無いと、ブラウザの入力取り消しが年の欄の値を
// 戻す。
const FIELDS = {
  '深さの「ここから M 段」': {
    button: 'option-depth-button',
    enable: 'depth-focus-apply',
    field: 'depth-focus-depth',
  },
  '表示の「深さを強調」': {
    button: 'option-display-button',
    enable: 'display-filter-emphasize-depth-toggle',
    field: 'display-filter-emphasize-depth',
  },
  '表示の「深さで隠す」': {
    button: 'option-display-button',
    enable: 'display-filter-depth-toggle',
    field: 'display-filter-depth',
  },
} as const;

for (const [title, ids] of Object.entries(FIELDS)) {
  test(`B499: ${title}の欄の Ctrl+Z・Ctrl+Y は打った分だけを戻し、無ければ断る。年の欄は変わらない`, async () => {
    const { app, page } = await launchApp();
    try {
      for (const year of [1200, 1500]) await jumpToYear(page, year);
      await commitOneFace(page);
      const year = jumpControls(page).year;
      const result = page.getByTestId('statusbar-result');
      const field = page.getByTestId(ids.field);
      await page.getByTestId(ids.button).click();
      await page.getByTestId(ids.enable).click();

      /**
       * キー入力の後、欄の値・年の欄・フォーカス・断りの文の有無を確認する。断りの文は、前の文を別の文に
       * 替えてから確認する。
       */
      const expectAfter = async (key: 'z' | 'y', value: string, refused: boolean): Promise<void> => {
        const text = APP_STRINGS.shortcutBusyPopover(MENU_ITEM_LABELS[key === 'z' ? 'edit.undo' : 'edit.redo']);
        await page.keyboard.press(`Control+${key}`);
        if (refused) await expect(result).toContainText(text);
        else await expect(result).not.toContainText(text);
        await expect(field).toHaveValue(value);
        await expect(field).toBeFocused();
        expect(await year.inputValue(), '年の欄の値').toBe('1500');
      };

      // 何も打っていない。
      await field.focus();
      const initial = await field.inputValue();
      await expectAfter('y', initial, true);
      await expectAfter('z', initial, true);

      // 矢印キーで変えた値は、打った文字ではないので残る。
      await page.keyboard.press('ArrowUp');
      const stepped = String(Number(initial) + 1);
      await expect(field).toHaveValue(stepped);
      await expectAfter('z', stepped, true);

      // 打った分は 1 回で戻り、戻し切った後のもう 1 回は断る。やり直しも同じ。
      await page.keyboard.press('Control+a');
      await page.keyboard.type('45');
      await expect(field).toHaveValue('45');
      // 板の中の別の部品へ移って戻っても、打った分は残っている。
      await page.keyboard.press('Tab');
      await expect(field).not.toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(field).toBeFocused();
      await page.keyboard.press('Control+z');
      await expect(field).toHaveValue(stepped);
      expect(await year.inputValue()).toBe('1500');
      await expectAfter('z', stepped, true);
      await page.keyboard.press('Control+y');
      await expect(field).toHaveValue('45');
      await expectAfter('y', '45', true);
    } finally {
      await app.close();
    }
  });
}
