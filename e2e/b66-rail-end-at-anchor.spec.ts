// 画面下の時間軸の錨の右クリック［○年で終了する］。歴史の錨の始まる時点では、終了年の欄と同じく終了できない（その歴史の錨は
// 終了しても残る）ので、理由つきで灰色にする。項目を残すかは `docs/現状.md` の B971。
//
// **画面の言葉は直書きしない**（教訓 5.64）。文言の表から引く。

import { expect, test, type Page } from '@playwright/test';

import { CONTEXT_MENU_ITEM_MESSAGES } from '../src/domain/context-menu/item-messages';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';

import {
  enterEditMode,
  jumpToYear,
  launchApp,
  loadSyntheticNested,
  railMarkPositions,
} from './helpers';

const PARENT_ID = 'syn-nest-parent';
const PARENT_NAME = '合成の連邦';
const OUTSIDER_ID = 'syn-nest-outsider';
const OUTSIDER_NAME = '合成の外の国';

async function selectRow(page: Page, name: string, featureId: string): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill(name);
  await page.getByTestId(`feature-list-item-${featureId}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(featureId);
}

/** レーンの `index` 番目の印を右クリックして、終わらせる項目を返す。 */
async function endItemOnMark(page: Page, index: number, count: number) {
  await expect.poll(async () => (await railMarkPositions(page)).length).toBe(count);
  const marks = await railMarkPositions(page);
  const box = (await page.getByTestId('anchor-lane').boundingBox())!;
  await page.mouse.click(box.x + (marks[index] ?? 0), box.y + box.height / 2, { button: 'right' });
  const menu = page.getByTestId('context-menu');
  await expect(menu).toHaveAttribute('data-rail-target', 'anchor');
  return menu.locator('[data-rail-item="endAtAnchor"]');
}

test.describe('時間軸の錨の右クリックの［○年で終了する］', () => {
  test('どの錨でも、押す前に理由つきで灰色にする', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticNested(page, 2, [1000, 1200]);
      await enterEditMode(page);
      await jumpToYear(page, 1500);

      // ① 錨の年に現れたばかりの錨（最初の錨）: そこで終わらせると何も残らない。
      await selectRow(page, PARENT_NAME, PARENT_ID);
      let item = await endItemOnMark(page, 0, 2);
      await expect(item).toBeDisabled();
      await expect(item).toHaveAttribute('title', RAIL_STRINGS.menuReasonEndAtRunStart);
      await page.keyboard.press('Escape');

      // ② より新しい錨: 終了してもその錨は残る。項目名は錨の年（いま見ている 1500 年ではない）を言う。
      item = await endItemOnMark(page, 1, 2);
      await expect(item).toHaveText(PROPERTY_STRINGS.endHereLabel('1200年'));
      await expect(item).toBeDisabled();
      await expect(item).toHaveAttribute('title', CONTEXT_MENU_ITEM_MESSAGES.disabledEndHereAtLaterAnchor);
      await page.keyboard.press('Escape');

      // ③ 錨が 1 本だけの地物も同じ。
      await selectRow(page, OUTSIDER_NAME, OUTSIDER_ID);
      item = await endItemOnMark(page, 0, 1);
      await expect(item).toBeDisabled();
      await expect(item).toHaveAttribute('title', RAIL_STRINGS.menuReasonEndAtRunStart);
      await page.keyboard.press('Escape');

      // ④ 読むだけのあいだは直せない。
      await selectRow(page, PARENT_NAME, PARENT_ID);
      await page.getByTestId('mode-view').click();
      await expect(page.getByTestId('mode-view')).toHaveAttribute('aria-pressed', 'true');
      item = await endItemOnMark(page, 1, 2);
      await expect(item).toBeDisabled();
      await expect(item).toHaveAttribute('title', RAIL_STRINGS.menuReasonViewOnly);
    } finally {
      await app.close();
    }
  });
});
