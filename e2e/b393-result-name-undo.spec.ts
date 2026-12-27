import { expect, test } from '@playwright/test';

import { commitOneFace, launchApp, targetSelectedFace } from './helpers';

for (const tool of ['knife', 'drill'] as const) {
  for (const mode of ['untouched', 'blurred', 'sibling', 'cleared', 'cleared-only'] as const) {
    test(`B393: ${tool} の種別欄に焦点がある Ctrl+Z (${mode})`, async () => {
      const { app, page } = await launchApp();
      try {
        const { cx, cy } = await commitOneFace(page);
        await page.getByTestId(`tool-edit.${tool}`).click();
        await targetSelectedFace(page, `edit.${tool}`, cx, cy);
        if (tool === 'knife') {
          await page.mouse.click(cx - 200, cy);
          await page.mouse.click(cx + 200, cy);
          await page.getByTestId('knife-confirm-cut').click();
          await page.getByTestId('knife-confirm-inheritor').click();
        } else {
          await page.mouse.click(cx - 30, cy - 30);
          await page.mouse.click(cx + 30, cy - 25);
          await page.mouse.click(cx, cy + 30);
          await page.getByTestId('drill-confirm').click();
        }

        const name = page.getByTestId('add-name');
        const kind = page.getByTestId('add-kind-label');
        const redo = page.getByTestId('app-can-redo');
        await expect(redo).toHaveText('0');
        if (mode === 'untouched') {
          await kind.focus();
          await page.keyboard.press('Control+z');
          await expect(redo).toHaveText('1');
          return;
        }
        if (mode === 'blurred') {
          // 入力欄の外をクリックしてフォーカスがどの欄にも無い状態でも、欄の中と同じく分割・
          // 穴あけの前の編集を取り消す（所有者の答え「イ」）。
          await name.focus();
          await page.evaluate(() => {
            (document.activeElement as HTMLElement | null)?.blur();
          });
          await page.keyboard.press('Control+z');
          await expect(redo).toHaveText('1');
          return;
        }
        if (mode !== 'cleared-only') await name.pressSequentially('Draft name');
        if (mode === 'sibling') {
          await kind.focus();
          await page.keyboard.press('Control+z');
          expect(await redo.textContent()).toBe('0');
          await expect(name).toHaveValue('Draft name');
          await expect(kind).toHaveValue('');
          return;
        }
        await kind.pressSequentially('county');
        await kind.press('Home');
        await kind.press('Shift+End');
        await kind.press('Backspace');
        await expect(kind).toHaveValue('');
        await expect(kind).toBeFocused();
        await page.keyboard.press('Control+z');

        expect.soft(await redo.textContent()).toBe('0');
        await expect(name).toHaveValue(mode === 'cleared-only' ? '' : 'Draft name');
        await expect(kind).toHaveValue('county');
        await expect(kind).toBeFocused();
      } finally {
        await app.close();
      }
    });
  }
}
