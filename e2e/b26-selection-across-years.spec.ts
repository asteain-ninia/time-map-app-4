// B26（2026-11-03 の所有者の裁定）: 年を動かして、選んでいる地物がその年に存在しなくなっても
// **選択を保つ**。その年に存在しないことは素性欄と状態行が言う（「存在しません」。地物に
// 「居る／居ない」を使わない）。存在する年へ戻れば、そのまま選んだ状態で続く。選んだまま
// 存在しない年では、削除と「この年に錨を作る」は理由を言って断る。
//
// 旧版は年を動かすと選択が外れ、存在する年へ戻しても選び直す必要があった。
//
// **画面の言葉は直書きしない**（教訓 5.64）。文言の表から引く。

import { expect, test, type Page } from '@playwright/test';

import { EDIT_PLAN_STRINGS } from '../src/ui/property/edit-plan-strings';
import { APP_STRINGS } from '../src/ui/shell/strings';

import { enterEditMode, jumpToYear, launchApp, loadSyntheticNested } from './helpers';

const OUTSIDER_ID = 'syn-nest-outsider';
const OUTSIDER_NAME = '合成の外の国';
const CHILD_ID = 'syn-nest-child-0';
const CHILD_NAME = '合成州 01';

async function selectRow(page: Page, name: string, featureId: string): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill(name);
  await page.getByTestId(`feature-list-item-${featureId}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(featureId);
  await page.getByTestId('sidebar-tab-properties').click();
}

/** 年の欄から焦点を外す（Delete や Ctrl+K を欄の文字ではなく画面の操作として押す）。 */
async function blurField(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.activeElement;
    if (el instanceof HTMLElement) el.blur();
  });
}

test.describe('B26 — 年を動かしても選択を保つ', () => {
  test('自分の年表を持つ地物: 存在しない年でも選んだまま、そう言い、戻ればそのまま続く', async () => {
    const { app, page } = await launchApp();
    try {
      // 外の国は 1000 年から存在する。
      await loadSyntheticNested(page, 2, [1000, 1200]);
      await enterEditMode(page);
      await jumpToYear(page, 1200);
      await selectRow(page, OUTSIDER_NAME, OUTSIDER_ID);

      await jumpToYear(page, 500);
      await expect(page.getByTestId('app-active-feature')).toHaveText(OUTSIDER_ID);
      await expect(page.getByTestId('property-title-name')).toHaveText(OUTSIDER_NAME);
      await expect(page.getByTestId('property-absent-year')).toContainText('500年');
      await expect(page.getByTestId('end-here-state')).toContainText('1000年');
      await expect(page.getByTestId('property-guidance')).toHaveCount(0);
      // 状態行も、移動の知らせに続けて言う。
      await expect(page.getByTestId('statusbar-result')).toContainText(
        APP_STRINGS.selectionAbsentAtYear(OUTSIDER_NAME, '500年'),
      );

      // 削除は理由を言って断る（板は出ない）。
      await blurField(page);
      await page.keyboard.press('Delete');
      await expect(page.getByTestId('statusbar-result')).toContainText(
        APP_STRINGS.deleteRefusedAbsent(OUTSIDER_NAME, '500年'),
      );
      await expect(page.getByTestId('delete-confirm')).toHaveCount(0);
      // 「この年に錨を作る」も理由を言って断る（旧版は何も言わずに終わっていた）。
      await page.keyboard.press('Control+k');
      await expect(page.getByTestId('statusbar-result')).toContainText(
        EDIT_PLAN_STRINGS.createAnchorHereAbsent('500年'),
      );
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');

      // 存在する年へ戻れば、選び直さずにそのまま続く。
      await jumpToYear(page, 1200);
      await expect(page.getByTestId('app-active-feature')).toHaveText(OUTSIDER_ID);
      await expect(page.getByTestId('property-absent')).toHaveCount(0);
      await expect(page.getByTestId('property-title-name')).toHaveText(OUTSIDER_NAME);
      await expect(page.getByTestId('statusbar-result')).not.toContainText(
        APP_STRINGS.selectionAbsentAtYear(OUTSIDER_NAME, '1200年'),
      );
    } finally {
      await app.close();
    }
  });

  test('自分の年表を持たない集約地物の下位領域: 存在しない年でも「見つかりません」と言わない', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticNested(page, 2, [1000, 1200]);
      await enterEditMode(page);
      await jumpToYear(page, 1200);
      await selectRow(page, CHILD_NAME, CHILD_ID);

      await jumpToYear(page, 500);
      await expect(page.getByTestId('app-active-feature')).toHaveText(CHILD_ID);
      await expect(page.getByTestId('property-title-name')).toHaveText(CHILD_NAME);
      await expect(page.getByTestId('property-absent-year')).toContainText('500年');
      await expect(page.getByTestId('end-here-state')).toContainText('1000年');
      await expect(page.getByTestId('property-guidance')).toHaveCount(0);

      await jumpToYear(page, 1000);
      await expect(page.getByTestId('app-active-feature')).toHaveText(CHILD_ID);
      await expect(page.getByTestId('property-absent')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
});
