import { expect, test } from '@playwright/test';

import { SURVEY_STRINGS } from '../src/ui/survey/strings';

import { commitOneFace, launchApp } from './helpers';
import { undoWhenTextAppears } from './draft-undo-steps';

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

    // 始点が受け付けられたことを案内表示の更新で確認し、その場でキーボード入力を送る。
    await undoWhenTextAppears(next, SURVEY_STRINGS.guideAwaitingEnd);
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

    // 2 点目で線を確定しても全体の履歴を作らず、ツールを離れても線は残る。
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
