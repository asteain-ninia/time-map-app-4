import { expect, test, type Page } from '@playwright/test';

import { timePointYear, timePointYearMonthDay } from '../src/domain/time/time-point';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';
import { STEP_UNIT } from '../src/ui/timeline/step';
import { formatTimePoint } from '../src/ui/timeline/time-display';
import { jumpControls, jumpToYear, launchApp } from './helpers';

/**
 * 読み上げの名前と役割を確かめ、読み上げ値を返す。値は属性で確認する。アクセシビリティツリーの `valuetext` は、
 * Chromium のバージョンによって属性の値を反映しない。
 */
async function sliderValueText(page: Page): Promise<string | null> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const active = await cdp.send('Runtime.evaluate', { expression: 'document.activeElement' });
    const tree = await cdp.send('Accessibility.getPartialAXTree', {
      objectId: active.result.objectId!,
      fetchRelatives: false,
    });
    const node = tree.nodes[0];
    expect(node?.role?.value).toBe('slider');
    expect(node?.name?.value).toBe(RAIL_STRINGS.sliderLabel);
    return await page.evaluate(() => document.activeElement?.getAttribute('aria-valuetext') ?? null);
  } finally {
    await cdp.detach();
  }
}

test('時間軸スライダーの読み上げ値は、いまの年と月日を示す', async () => {
  const { app, page } = await launchApp();
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    const rail = page.getByRole('slider', { name: RAIL_STRINGS.sliderLabel });
    const readout = page.getByTestId('timeline-current');
    const checkTime = async (time: Parameters<typeof formatTimePoint>[0]): Promise<void> => {
      const expected = formatTimePoint(time);
      await expect(readout).toHaveText(expected);
      await expect(rail).toBeFocused();
      expect.soft(await sliderValueText(page)).toBe(expected);
    };

    await jumpToYear(page, 1200);
    await rail.focus();
    await expect(rail).toHaveAttribute('min', '0');
    await expect(rail).toHaveAttribute('max', '1');
    await checkTime(timePointYear(1200));
    await page.keyboard.press('ArrowRight');
    await checkTime(timePointYear(1201));

    await page.getByTestId('rail-ymd-button').click();
    const pane = page.getByTestId('rail-ymd-panel');
    const title = RAIL_STRINGS.jumpFieldTitle;
    await pane.getByRole('button', { name: RAIL_STRINGS.jumpFieldMonthUnsetLabel(title) }).click();
    await pane.getByRole('spinbutton', { name: RAIL_STRINGS.jumpFieldMonthLabel(title) }).fill('6');
    await pane.getByRole('button', { name: RAIL_STRINGS.jumpFieldDayUnsetLabel(title) }).click();
    await pane.getByRole('spinbutton', { name: RAIL_STRINGS.jumpFieldDayLabel(title) }).fill('15');
    await page.keyboard.press('Escape');
    await jumpControls(page).go.click();
    await page.getByTestId('rail-unit').getByRole('combobox').selectOption(STEP_UNIT.Day);
    await rail.focus();
    await checkTime(timePointYearMonthDay(1201, 6, 15));
    await page.keyboard.press('ArrowUp');
    await checkTime(timePointYearMonthDay(1201, 6, 16));
  } finally {
    await app.close();
  }
});
