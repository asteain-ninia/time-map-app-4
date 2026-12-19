import { expect, test } from '@playwright/test';

import { timePointYearMonth } from '../src/domain/time/time-point';
import { PROJECT_FIELD_STRINGS } from '../src/ui/settings/strings';
import { formatTimePoint } from '../src/ui/timeline/time-display';

import { jumpToYear, launchApp, leaveViewMode, loadSyntheticAnchors, railView } from './helpers';

for (const [side, minYear, maxYear] of [['left', 0, 50000], ['center', 0, 4000], ['right', -50000, 1201]] as const) {
  test(`B61: all anchor bundle controls stay reachable (${side})`, async () => {
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize({ width: 800, height: 600 });
      await loadSyntheticAnchors(page, 12, { asAggregateChild: false, withinOneYear: 12 });
      await leaveViewMode(page);
      await page.getByTestId('menu-tools').click();
      await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
      await page.getByTestId('settings-tab-project').click();
      await page.getByLabel(PROJECT_FIELD_STRINGS.timelineMinYear).fill(String(minYear));
      await page.getByLabel(PROJECT_FIELD_STRINGS.timelineMaxYear).fill(String(maxYear));
      await page.getByTestId('settings-save').click();
      await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
      await jumpToYear(page, 1200);
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('feature-list-item-syn-anchor-child').click();

      const lane = (await page.getByTestId('anchor-lane').boundingBox())!;
      const view = await railView(page);
      expect(view.minYear).toBe(minYear);
      expect(view.maxYear).toBe(maxYear);
      const x = lane.x + ((1200 - view.minYear) / (view.maxYear - view.minYear)) * view.pixelLength;
      const y = lane.y + lane.height / 2;
      await page.mouse.click(x, y);
      const bundle = page.getByTestId('anchor-bundle');
      await expect(bundle).toBeVisible();
      const box = (await bundle.boundingBox())!;
      expect.soft(box.x).toBeGreaterThanOrEqual(0);
      expect.soft(box.x + box.width).toBeLessThanOrEqual(800);
      expect(box.y + box.height).toBeLessThan(lane.y);
      if (side === 'center') expect(Math.abs(box.x + box.width / 2 - x)).toBeLessThan(1);

      const date = formatTimePoint(timePointYearMonth(1200, 12));
      const lastRow = bundle.getByRole('button', { name: date, exact: true });
      const last = (await lastRow.boundingBox())!;
      expect.soft(last.x).toBeGreaterThanOrEqual(0);
      await lastRow.focus();
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('anchor-bundle-close')).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(lastRow).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(bundle).toHaveCount(0);
      await page.mouse.click(x, y);
      await lastRow.click();
      await expect(bundle).toHaveCount(0);
      await expect(page.getByTestId('timeline-current')).toHaveText(date);
    } finally {
      await app.close();
    }
  });
}
