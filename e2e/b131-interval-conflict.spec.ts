// 存続期間の編集も、ほかの編集と同様により新しい年の重なりでダイアログを出す（`docs/現状.md` の B131 を
// 修正）。1000〜1200 年に存在する面の終了年を外すと、1500 年から同じ場所に現れる面と重なる。
// 修正前はそのまま確定し、保存して開き直すと修復を求められた。単体テストは
// `src/ui/consistency-binding.interval.test.tsx`。

import { join } from 'node:path';

import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  addInputLayerBox,
  armAddAreaTool,
  clickClearOfStickyBars,
  commitSquareFace,
  enterEditMode,
  jumpToYear,
  launchApp,
  leaveViewMode,
  loadProject,
  openPropertySection,
} from './helpers';
import { createScratchDirs } from './scratch-dirs';

const scratch = createScratchDirs('gimoza-b131-');
test.afterEach(scratch.removeAll);

const STATUS = 'statusbar-result';
/** 検査が描く面の名前（画面の文言ではない）。 */
const EXTENDED = '伸ばす面';
const LATER = '後の面';

/** 存続期間の終わりの欄の部品（錨 id は作られるので、前と後ろで合わせる）。 */
function endField(panel: Locator, suffix: string): Locator {
  return panel.locator(`[data-testid^="anchor-interval-end-"][data-testid$="-${suffix}"]`).first();
}

/** 一覧でその年の 1 件目を選び、素性欄の存続期間の欄を開く。 */
async function openIntervalOfFirst(page: Page, panel: Locator): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  const currentMode = page.getByTestId('list-mode-current');
  if (await currentMode.isVisible().catch(() => false)) await currentMode.click();
  await page.locator('[data-testid^="feature-list-item-"]').first().click();
  await page.getByTestId('sidebar-tab-properties').click();
  await openPropertySection(page, 'anchor-section');
  const summary = panel.locator('[data-testid^="anchor-interval-summary-"]').first();
  await expect(summary).toBeVisible();
  const details = panel.locator('details.anchor-interval').first();
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await summary.click();
}

test('終わりを外して後の年の面まで伸ばすと板で止まり、年を言い、解決すれば開き直しても修復を聞かれない', async () => {
  test.setTimeout(120_000);
  const target = join(scratch.make(), 'a.gimoza');
  const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: target } });
  try {
    await leaveViewMode(page);
    await armAddAreaTool(page);
    const box = await addInputLayerBox(page);
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const panel = page.getByTestId('sidebar-panel-properties');

    // 1000 年に面を足し、1200 年で終わらせる。
    await jumpToYear(page, 1000);
    const aId = await commitSquareFace(page, cx, cy, 60, { name: EXTENDED });
    await enterEditMode(page);
    await openIntervalOfFirst(page, panel);
    await expect(page.getByTestId('app-active-feature')).toHaveText(aId);
    await clickClearOfStickyBars(endField(panel, 'specify'));
    await endField(panel, 'year').fill('1200');
    await page.getByTestId('save-button').click();

    // 1500 年に、同じ所へ別の面を足す（伸ばす面はもう存在しないので重ならない）。
    await jumpToYear(page, 1500);
    await armAddAreaTool(page);
    await commitSquareFace(page, cx + 30, cy, 60, { name: LATER });

    // 1000 年に戻って終わりを外す。
    await jumpToYear(page, 1000);
    await enterEditMode(page);
    await openIntervalOfFirst(page, panel);
    await expect(page.getByTestId('app-active-feature')).toHaveText(aId);
    const undo = await page.getByTestId('app-can-undo').textContent();
    await clickClearOfStickyBars(endField(panel, 'clear'));
    await page.getByTestId('save-button').click();

    const dialog = page.getByTestId('conflict-dialog');
    await expect(dialog).toBeVisible();
    if (await page.getByTestId('conflict-guide').isVisible()) {
      await page.getByTestId('conflict-guide-close').click();
    }
    const row = page.getByTestId('conflict-rows').locator('li').first();
    await expect(row).toContainText('1500年');
    await expect(row.getByTestId('conflict-row-features')).toContainText(EXTENDED);
    await expect(row.getByTestId('conflict-row-features')).toContainText(LATER);

    // やめれば何も記録されない（終わりは 1200 年のまま）。
    await page.getByTestId('conflict-cancel').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('app-can-undo')).toHaveText(undo ?? '');

    // 「継続中」の入力は残っているので、もう一度［保存］を押すだけでよい（B29）。
    // 後の面を残す: 伸ばした面は 1500 年から削られる。
    await expect(endField(panel, 'open')).toBeVisible();
    await page.getByTestId('save-button').click();
    await expect(dialog).toBeVisible();
    await page
      .getByTestId('conflict-rows')
      .locator('li')
      .first()
      .getByRole('radio', { name: new RegExp(LATER) })
      .check();
    await page.getByTestId('conflict-apply').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId(STATUS)).toContainText('重なりを解消しました（1500年）');

    await page.keyboard.press('Control+s');
    await expect(page.getByTestId(STATUS)).toContainText('保存しました');
    expect(await loadProject(page, target)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
