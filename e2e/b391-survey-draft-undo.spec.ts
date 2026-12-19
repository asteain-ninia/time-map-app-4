import { expect, test } from '@playwright/test';

import { SURVEY_STRINGS } from '../src/ui/survey/strings';

import { commitOneFace, launchApp } from './helpers';

test('測量: 始点の受け付け直後の Ctrl+Z は地物の履歴へ届かない（B391）', async () => {
  const { page, app } = await launchApp();
  try {
    const { cx, cy } = await commitOneFace(page);
    const redo = page.getByTestId('app-can-redo');
    const next = page.getByTestId('option-bar-next-step');
    const toggle = page.getByTestId('survey-toggle');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(redo).toHaveText('0');
    await expect(next).toContainText(SURVEY_STRINGS.nextStepIdle);

    // 始点が受け付けられたことを案内の更新で見て、その場で鍵盤へ送り込む。
    await next.evaluate((indicator, pendingText) => {
      const observer = new MutationObserver(() => {
        if (!indicator.textContent?.includes(pendingText)) return;
        observer.disconnect();
        indicator.setAttribute('data-accepted-point', '1');
        (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', {
          key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true,
        }));
      });
      observer.observe(indicator, { childList: true, characterData: true, subtree: true });
    }, SURVEY_STRINGS.guideAwaitingEnd);
    await page.mouse.click(cx, cy);
    await expect(next).toHaveAttribute('data-accepted-point', '1');
    await expect(next).toContainText(SURVEY_STRINGS.guideAwaitingEnd);
    expect(await redo.textContent()).toBe('0');

    // 測量中の Ctrl+Z は始点を消さない。Escape で捨てると、大域の履歴へ鍵盤を返す。
    await page.keyboard.press('Control+z');
    await expect(next).toContainText(SURVEY_STRINGS.guideAwaitingEnd);
    await expect(redo).toHaveText('0');
    await page.keyboard.press('Escape');
    await expect(next).toContainText(SURVEY_STRINGS.nextStepIdle);
    await page.keyboard.press('Control+z');
    await expect(redo).toHaveText('1');
    await page.keyboard.press('Control+y');
    await expect(redo).toHaveText('0');

    // 二点目で線を確定しても大域の履歴を作らず、道具を離れても線は残る。
    await page.mouse.click(cx, cy);
    await page.mouse.click(cx + 40, cy + 30);
    await expect(page.getByTestId('survey-line-count')).toHaveText('1');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('survey-line-count')).toHaveText('1');
    await page.keyboard.press('Control+z');
    await expect(redo).toHaveText('1');
  } finally {
    await app.close();
  }
});
