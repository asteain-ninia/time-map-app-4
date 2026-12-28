// B29: 右サイドバーの存続期間は、名前などと一緒に［保存］で確定する。入力しただけでは記録は変わらず、破棄する前に
// 確認を求める。

import { test, expect } from '@playwright/test';

import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import {
  clickClearOfStickyBars,
  commitOneFace,
  enterEditMode,
  jumpToYear,
  launchApp,
  openPropertySection,
} from './helpers';

test('名前と存続期間を両方変えて［保存］→ 元に戻す 1 回で両方戻る。保存の前は、離れるときに聞く', async () => {
  const { app, page } = await launchApp();
  try {
    await jumpToYear(page, 1000);
    const { faceId } = await commitOneFace(page);
    await enterEditMode(page);
    await page.getByTestId('sidebar-tab-list').click();
    const row = page.getByTestId(`feature-list-item-${faceId}`);
    await row.click();
    await page.getByTestId('sidebar-tab-properties').click();
    await openPropertySection(page, 'anchor-section');
    const panel = page.getByTestId('sidebar-panel-properties');
    await clickClearOfStickyBars(panel.locator('[data-testid^="anchor-interval-summary-"]').first());
    const end = (part: string) =>
      panel.locator(`[data-testid^="anchor-interval-end-"][data-testid$="-${part}"]`).first();
    const name = page.getByLabel(PROPERTY_STRINGS.nameLabel, { exact: true });
    const before = await name.inputValue();
    const exists = page.getByTestId('existence-value');

    await name.fill('改名した面');
    await clickClearOfStickyBars(end('specify'));
    await end('year').fill('1300');
    // 打っただけでは記録は変わらない。保存の列が、どう変わるかを言う。
    await expect(exists).not.toContainText('1300年');
    await expect(page.getByTestId('save-effect-interval')).toContainText('1300年');

    // 読むだけにしようとすると聞かれ、戻れば両方の入力が残る。
    await page.getByTestId('mode-view').click();
    await expect(page.getByTestId('draft-discard-confirm')).toBeVisible();
    await page.getByTestId('draft-discard-confirm-cancel').click();
    await expect(name).toHaveValue('改名した面');
    await expect(end('year')).toHaveValue('1300');

    await page.getByTestId('save-button').click();
    await expect(exists).toContainText('1300年');
    await expect(page.getByTestId('save-effect-interval')).toHaveCount(0);
    await jumpToYear(page, 1300);
    await page.getByTestId('sidebar-tab-list').click();
    await expect(row).toHaveCount(0);
    await jumpToYear(page, 1100);
    await expect(row).toContainText('改名した面');

    await page.getByTestId('statusbar-result').click();
    await page.keyboard.press('Control+z');
    await expect(row).not.toContainText('改名した面');
    await jumpToYear(page, 1300);
    await expect(row).toHaveCount(1);
    await row.click();
    await page.getByTestId('sidebar-tab-properties').click();
    await expect(name).toHaveValue(before);
  } finally {
    await app.close();
  }
});
