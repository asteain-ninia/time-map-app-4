import { expect, test, type Page } from '@playwright/test';

import { COMMAND_ID } from '../src/ui/shell/commands';
import { SHELL_TEXT, TOOLTIPS } from '../src/ui/shell/strings';
import { TOOL_ID } from '../src/ui/shell/tools';
import { enterEditMode, launchApp } from './helpers';

async function focusedDescription(page: Page): Promise<unknown> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const active = await cdp.send('Runtime.evaluate', { expression: 'document.activeElement' });
    const tree = await cdp.send('Accessibility.getPartialAXTree', {
      objectId: active.result.objectId!,
      fetchRelatives: false,
    });
    return tree.nodes[0]?.description?.value;
  } finally {
    await cdp.detach();
  }
}

test('道具の説明がフォーカスされたボタンの読み上げに届く', async () => {
  const { app, page } = await launchApp();
  try {
    await page.setViewportSize({ width: 800, height: 600 });
    await enterEditMode(page);
    const previous = page.getByTestId(`tool-${TOOL_ID.AddLine}`);
    const point = page.getByTestId(`tool-${TOOL_ID.AddPoint}`);
    // 道具の吹き出しには単一キーが併記される（B65。点は P）。
    const tip = SHELL_TEXT.toolKeyHint(TOOLTIPS[TOOL_ID.AddPoint]!, 'P');
    const bubble = page.getByTestId('tooltip-bubble').filter({ hasText: tip });
    await previous.focus();
    await page.keyboard.press('Tab');
    await expect(point).toBeFocused();
    await expect(bubble).toBeVisible();
    await expect.poll(() => focusedDescription(page)).toBe(tip);
    await page.keyboard.press('Space');
    await expect(point).toHaveAttribute('aria-pressed', 'true');

    await previous.focus();
    await expect(bubble).toBeHidden();
    await point.hover();
    await expect(bubble).toBeVisible();

    const lock = page.getByTestId('mode-view');
    await lock.click();
    await expect(point).toBeDisabled();
    await expect(bubble).toBeHidden();
    expect(await focusedDescription(page)).toBeUndefined();
  } finally {
    await app.close();
  }
});

test('メニュー項目の説明が矢印で移したフォーカスに届く', async () => {
  const { app, page } = await launchApp();
  try {
    const trigger = page.getByTestId('menu-file');
    await trigger.focus();
    await page.keyboard.press('ArrowDown');
    const open = page.getByTestId(`menu-accel-${COMMAND_ID.FileOpen}`).locator('..');
    await page.keyboard.press('ArrowDown');
    await expect(open).toBeFocused();
    const tip = TOOLTIPS[COMMAND_ID.FileOpen]!;
    const bubble = page.getByTestId('tooltip-bubble').filter({ hasText: tip });
    await expect(bubble).toBeVisible();
    await expect.poll(() => focusedDescription(page)).toBe(tip);

    await page.keyboard.press('Escape');
    await expect(bubble).toBeHidden();
    await expect(trigger).toBeFocused();
  } finally {
    await app.close();
  }
});
