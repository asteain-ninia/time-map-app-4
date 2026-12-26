// B591: 存続期間の欄で、「年」「月」「日」の文字と、その入力欄・ボタンが同じ行に並び、欄の右へはみ出さない。
import { expect, test } from '@playwright/test';

import { enterEditMode, launchApp, loadSyntheticAnchors, openPropertySection, resizeWindow } from './helpers';

for (const size of [
  { width: 800, height: 600 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
]) {
  const label = `${String(size.width)}×${String(size.height)}`;

  test(`B591: ${label} で、年・月・日の文字と入力欄が別の行に分かれない`, async () => {
    const { app, page } = await launchApp();
    try {
      await resizeWindow(app, page, size.width, size.height);
      await loadSyntheticAnchors(page, 3);
      await enterEditMode(page);
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      await page.getByTestId('sidebar-tab-properties').click();
      await openPropertySection(page, 'anchor-section');
      await page.locator('[data-testid^="anchor-interval-summary-"]').first().click();

      const fields = await page.locator('.ymd-input__field').evaluateAll((els) =>
        els.map((el) => {
          const parts = [...el.children].map((c) => c.getBoundingClientRect());
          const middles = parts.map((r) => r.top + r.height / 2);
          const body = el.closest('.property-panel__body')!;
          const input = el.querySelector('input')!;
          return {
            text: el.textContent,
            parts: parts.length,
            spread: Math.max(...middles) - Math.min(...middles),
            over: Math.max(...parts.map((r) => r.right)) - (body.getBoundingClientRect().left + body.clientWidth),
            inputWidth: input.getBoundingClientRect().width,
          };
        }),
      );
      // 開始と終了に、年・月・日が 1 つずつ。
      expect(fields).toHaveLength(6);
      for (const field of fields) {
        expect(field.parts).toBeGreaterThanOrEqual(2);
        expect(field.spread, `${label}: ${field.text} が別の行に分かれている`).toBeLessThanOrEqual(3);
        expect(field.over, `${label}: ${field.text} が欄の右へはみ出している`).toBeLessThanOrEqual(0.5);
        expect(field.inputWidth, `${label}: ${field.text} の入力欄が狭い`).toBeGreaterThanOrEqual(48);
      }
    } finally {
      await app.close();
    }
  });
}
