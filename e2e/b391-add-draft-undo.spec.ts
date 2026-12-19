import { expect, test } from '@playwright/test';

import { STATUS_STRINGS } from '../src/ui/shell/strings';

import {
  armAddAreaTool,
  besideSquareX,
  commitOneFace,
  DEFAULT_FACE_HALF,
  launchApp,
  placeVertices,
  squareCorners,
} from './helpers';

test('面の追加: 最初の点が画面に出た直後の Ctrl+Z は点だけを戻す（B391）', async () => {
  const { page, app } = await launchApp();
  try {
    const first = await commitOneFace(page);
    await armAddAreaTool(page);
    const redo = page.getByTestId('app-can-redo');
    const owner = page.getByTestId('app-focus-owner');
    const count = page.getByTestId('add-vertex-count');
    await expect(count).toHaveText('0');
    await expect(owner).toHaveText('map');
    await expect(redo).toHaveText('0');

    // 点を受け付けた描画の更新を見たその場で Ctrl+Z を届ける。
    await count.evaluate((indicator) => {
      const observer = new MutationObserver(() => {
        if (indicator.textContent?.trim() !== '1') return;
        observer.disconnect();
        indicator.setAttribute('data-accepted-point', '1');
        (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', {
          key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
        }));
      });
      observer.observe(indicator, { childList: true, characterData: true, subtree: true });
    });
    await page.mouse.click(first.cx - 20, first.cy - 20);
    await expect(count).toHaveAttribute('data-accepted-point', '1');
    await expect(count).toHaveText('0');
    expect(await redo.textContent()).toBe('0');

    // 点を戻し切ったら次の取り消しは大域へ届く。道具を離れた後も大域へ届く。
    await expect(owner).toHaveText('map');
    await expect(page.getByTestId('statusbar-undo')).toContainText(STATUS_STRINGS.undoAvailablePrefix);
    await page.keyboard.press('Control+z');
    await expect(redo).toHaveText('1');
    await page.keyboard.press('Control+y');
    await expect(redo).toHaveText('0');
    await page.getByTestId('tool-edit.select').click();
    await page.keyboard.press('Control+z');
    await expect(redo).toHaveText('1');
  } finally {
    await app.close();
  }
});

test('面の追加: 素性入力の文字の取り消しと、保存後の大域の取り消しを保つ（B391）', async () => {
  const { page, app } = await launchApp();
  try {
    const first = await commitOneFace(page);
    await armAddAreaTool(page);
    const redo = page.getByTestId('app-can-redo');
    const owner = page.getByTestId('app-focus-owner');
    const form = page.getByTestId('add-property-form');
    const name = page.getByTestId('add-name');

    const cx = besideSquareX(first.cx, DEFAULT_FACE_HALF, 60);
    await placeVertices(page, squareCorners(cx, first.cy, 60));
    await page.getByTestId('add-complete').click();
    await expect(form).toBeVisible();
    await name.focus();
    const initial = await name.inputValue();
    await expect(owner).toHaveText('text');
    await page.keyboard.type('abc');
    await expect(name).not.toHaveValue(initial);
    await page.keyboard.press('Control+z');
    await expect(name).toHaveValue(initial);
    await expect(redo).toHaveText('0');

    await name.blur();
    await expect(owner).toHaveText('tool-drawing');
    await page.keyboard.press('Control+z');
    await expect(form).toBeVisible();
    await expect(redo).toHaveText('0');

    await name.fill('B391');
    await page.getByTestId('add-save').click();
    await expect(form).toHaveCount(0);
    await expect(owner).toHaveText('map');
    await expect(page.getByTestId('add-vertex-count')).toHaveText('0');
    await page.keyboard.press('Control+z');
    await expect(redo).toHaveText('1');
  } finally {
    await app.close();
  }
});
