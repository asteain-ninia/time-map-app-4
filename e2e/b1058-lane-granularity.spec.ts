import { expect, test, type Page } from '@playwright/test';
import { getCalendar } from '../src/domain/time/calendar';
import { denormalize, normalize, type Normalized } from '../src/domain/time/normalized';
import { timePointYearMonth } from '../src/domain/time/time-point';
import { formatTimePoint } from '../src/ui/timeline/time-display';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';
import { jumpToYear, launchApp, railView } from './helpers';
import { FRESH_LAUNCH } from './shared-launch';

async function zoomUntil(page: Page, unit: string, focusFraction: number): Promise<void> {
  const lane = page.getByTestId('anchor-lane');
  const box = (await lane.boundingBox())!;
  await page.mouse.move(box.x + box.width * focusFraction, box.y + box.height / 2);
  for (let i = 0; i < 60; i += 1) {
    if (await page.getByTestId('timeline-ticks-unit').textContent() === unit) return;
    const before = (await railView(page)).spanDays;
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await railView(page)).spanDays).toBeLessThan(before);
  }
  throw new Error(`目盛りが ${unit} にならない`);
}

test('B1058: 実際に月・日まで拡大して帯を押すと目盛りと同じ粒度で移動し、範囲内に残る', { annotation: FRESH_LAUNCH }, async () => {
  const { app, page } = await launchApp();
  try {
    await jumpToYear(page, 1200);
    const initial = await railView(page);
    const focus = (1200 - initial.minYear) / (initial.maxYear - initial.minYear);
    await zoomUntil(page, RAIL_STRINGS.ticksUnitMonth, focus);
    const monthTicks = page.getByTestId('timeline-tick-label');
    expect(await monthTicks.count()).toBeGreaterThanOrEqual(2);
    const tick = monthTicks.nth(Math.floor((await monthTicks.count()) / 2));
    const monthLabel = (await tick.textContent())!;
    expect(monthLabel).toMatch(/年\d+月$/);
    await expect(tick).toBeVisible();
    const tickX = await tick.evaluate((el) => parseFloat((el.parentElement as HTMLElement).style.left));
    const lane = (await page.getByTestId('anchor-lane').boundingBox())!;
    await page.mouse.click(lane.x + tickX + 0.1, lane.y + lane.height / 2);
    await expect(page.getByTestId('timeline-current')).toHaveText(monthLabel);
    await expect(page.getByTestId('timeline-ticks')).toHaveAttribute('data-playhead-outside', 'false');

    // 左端が月の途中なら、押した月の始めへ移したうえで窓を寄せる。
    const firstMonthTick = monthTicks.first();
    const firstMonthLabel = (await firstMonthTick.textContent())!;
    const parts = /^(\d+)年(\d+)月$/.exec(firstMonthLabel)!;
    expect(parts).not.toBeNull();
    const calendar = getCalendar('gregorian');
    const firstMonth = timePointYearMonth(Number(parts[1]), Number(parts[2]));
    const firstMonthX = await firstMonthTick.evaluate((el) => parseFloat((el.parentElement as HTMLElement).style.left));
    const monthView = await railView(page);
    const leftDay = Math.round((normalize(firstMonth, calendar) as number) - firstMonthX / monthView.pixelLength * monthView.spanDays);
    const left = denormalize(leftDay as Normalized, calendar);
    await page.mouse.click(lane.x + .1, lane.y + lane.height / 2);
    await expect(page.getByTestId('timeline-current')).toHaveText(formatTimePoint(timePointYearMonth(left.year, left.month)));
    await expect(page.getByTestId('timeline-ticks')).toHaveAttribute('data-playhead-outside', 'false');
    expect((await railView(page)).spanDays).toBe(monthView.spanDays);

    await zoomUntil(page, RAIL_STRINGS.ticksUnitDay, .5);
    const dayTicks = page.getByTestId('timeline-tick-label');
    await expect(dayTicks).toHaveCount(2);
    const first = (await dayTicks.first().textContent())!;
    const last = (await dayTicks.last().textContent())!;
    expect(first).toMatch(/年\d+月\d+日$/);
    expect(last).toMatch(/年\d+月\d+日$/);
    // 端の 1 px 内側も同じ日を指すほど細かい縮尺。
    const days = await railView(page);
    const box = (await page.getByTestId('anchor-lane').boundingBox())!;
    expect(days.spanDays / box.width).toBeLessThan(0.5);
    await page.mouse.click(box.x + 1, box.y + box.height / 2);
    await expect(page.getByTestId('timeline-current')).toHaveText(first);
    await expect(page.getByTestId('timeline-ticks')).toHaveAttribute('data-playhead-outside', 'false');
    await page.mouse.click(box.x + box.width - 1, box.y + box.height / 2);
    await expect(page.getByTestId('timeline-current')).toHaveText(last);
    await expect(page.getByTestId('timeline-ticks')).toHaveAttribute('data-playhead-outside', 'false');
  } finally {
    await app.close();
  }
});
