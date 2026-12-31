import { expect, test } from '@playwright/test';

import { timePointYearMonthDay } from '../src/domain/time/time-point';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';
import { formatTimePoint } from '../src/ui/timeline/time-display';
import { clickClearOfStickyBars, commitOneFace, enterEditMode, jumpControls, jumpToYear, launchApp, openPropertySection } from './helpers';

test('B1297: 全角数字と桁区切りを、存続期間の保存と時間軸の移動に使える',async()=>{
  const {app,page}=await launchApp();
  try {
    await jumpToYear(page,1000);
    const {faceId}=await commitOneFace(page);
    await enterEditMode(page);
    await page.getByTestId('sidebar-tab-list').click();
    const row=page.getByTestId(`feature-list-item-${faceId}`);
    await row.click();
    await page.getByTestId('sidebar-tab-properties').click();
    await openPropertySection(page,'anchor-section');
    const panel=page.getByTestId('sidebar-panel-properties');
    await clickClearOfStickyBars(panel.locator('[data-testid^="anchor-interval-summary-"]').first());
    const end=(part:string)=>panel.locator(`[data-testid^="anchor-interval-end-"][data-testid$="-${part}"]`).first();
    await clickClearOfStickyBars(end('specify'));
    await end('year').fill('１，３００');
    await expect(end('year')).toHaveValue('１，３００');
    await expect(page.getByTestId('save-effect-interval')).toContainText('1300年');
    await page.getByTestId('save-button').click();
    await expect(page.getByTestId('existence-value')).toContainText('1300年');

    const jump=jumpControls(page);
    await jump.year.fill('１，２００');
    await page.getByTestId('rail-ymd-button').click();
    const pane=page.getByTestId('rail-ymd-panel');
    const title=RAIL_STRINGS.jumpFieldTitle;
    await pane.getByRole('button',{name:RAIL_STRINGS.jumpFieldMonthUnsetLabel(title)}).click();
    await pane.getByRole('textbox',{name:RAIL_STRINGS.jumpFieldMonthLabel(title)}).fill('２');
    await pane.getByRole('button',{name:RAIL_STRINGS.jumpFieldDayUnsetLabel(title)}).click();
    await pane.getByRole('textbox',{name:RAIL_STRINGS.jumpFieldDayLabel(title)}).fill('２９');
    await page.keyboard.press('Escape');
    await jump.go.click();
    await expect(page.getByTestId('timeline-current')).toHaveText(formatTimePoint(timePointYearMonthDay(1200,2,29)));
    await jumpToYear(page,1300);
    await page.getByTestId('sidebar-tab-list').click();
    await expect(row).toHaveCount(0);
  } finally {
    await app.close();
  }
});
