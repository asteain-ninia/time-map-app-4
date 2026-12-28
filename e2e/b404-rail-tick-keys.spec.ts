// B404: 時間軸の目盛りの行を押すとフォーカスがスライダー（range）に残る。その状態でも「.」で年が
// 進むこと（現状.md の残件）と、時間軸以外のスライダーではキー入力が止まって理由が表示され、Esc で
// フォーカスを外すと効くこと（B404 の残り）を実際の操作経路で検証する。

import { test, expect, type Page } from '@playwright/test';

import { timePointYear } from '../src/domain/time/time-point';
import { STYLE_STRINGS } from '../src/ui/property/messages';
import { COMMAND_ID } from '../src/ui/shell/commands';
import { APP_STRINGS, MENU_ITEM_LABELS } from '../src/ui/shell/strings';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';
import { formatTimePoint } from '../src/ui/timeline/time-display';

import { commitOneFace, jumpToYear, launchApp, openPropertySection, railView } from './helpers';

async function currentYear(page: Page): Promise<number> {
  return (await railView(page)).currentYear;
}

test.describe('B404 — 目盛り・つまみに焦点がある間の打鍵', () => {
  test('目盛りの行を押した直後でも「.」で年が進み、「,」で戻る', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1200);
      const axis = (await page.getByTestId('rail-axis').boundingBox())!;
      await page.mouse.click(axis.x + axis.width / 2, axis.y + axis.height / 2);

      const slider = page.getByRole('slider', { name: RAIL_STRINGS.sliderLabel });
      // 前提: 押したことで焦点が時間軸のつまみに残っている（B404 の出発点）。
      await expect(slider).toBeFocused();
      const landed = await currentYear(page);

      await page.keyboard.press('.');
      await expect.poll(() => currentYear(page)).toBe(landed + 1);
      await expect(page.getByTestId('timeline-current')).toHaveText(
        formatTimePoint(timePointYear(landed + 1)));
      // つまみの理由は出ていない（名乗りで通っている）。
      await expect(page.getByTestId('statusbar-result')).not.toContainText(
        APP_STRINGS.shortcutBusySlider(MENU_ITEM_LABELS[COMMAND_ID.TimeStepForward1]));

      await page.keyboard.press(',');
      await expect.poll(() => currentYear(page)).toBe(landed);

      // Esc で焦点が外れても、打鍵は大域で効き続ける。
      await page.keyboard.press('Escape');
      await expect(slider).not.toBeFocused();
      await page.keyboard.press('.');
      await expect.poll(() => currentYear(page)).toBe(landed + 1);
    } finally {
      await app.close();
    }
  });

  test('時間軸以外のつまみ（不透明度）では「.」が止まって理由が出て、Esc のあと効く', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1200);
      await commitOneFace(page);
      await page.getByTestId('tool-edit.select').click();
      await openPropertySection(page, 'style-section');
      const section = page.getByTestId('style-section');
      await section.getByLabel(STYLE_STRINGS.autoColorLabel).uncheck();
      await page.getByTestId('save-button').click();

      const opacity = section.getByLabel(
        `${STYLE_STRINGS.fillColorLabel}${STYLE_STRINGS.opacityLabel}`, { exact: true });
      await expect(opacity).toBeEnabled();
      await opacity.focus();
      await expect(opacity).toBeFocused();

      await page.keyboard.press('.');
      await expect(page.getByTestId('statusbar-result')).toContainText(
        APP_STRINGS.shortcutBusySlider(MENU_ITEM_LABELS[COMMAND_ID.TimeStepForward1]));
      expect(await currentYear(page)).toBe(1200);

      await page.keyboard.press('Escape');
      await expect(opacity).not.toBeFocused();
      await page.keyboard.press('.');
      await expect.poll(() => currentYear(page)).toBe(1201);
    } finally {
      await app.close();
    }
  });
});
