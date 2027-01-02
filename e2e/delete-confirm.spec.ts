// 地物の削除は、3 つの経路（素性欄のボタン・Delete キー・右クリックの「削除」）とも同じ確認を通る。確認は、消す前に
// 影響を見せる（`delete-impact`。一緒に消える歴史の錨と頂点、最上位へ移る下位領域、自動で消える集約地物）。
//
// Delete キーと右クリックは、部品ではなく App の削除の経路を通る。部品のテストでは、その経路が確認を挟んでいることを
// 確かめられないので、実アプリで押す。

import { test, expect, type Page } from '@playwright/test';

import {
  addInputLayerBox,
  armAddAreaTool,
  DEFAULT_FACE_HALF,
  drawFace,
  enterEditMode,
  launchApp,
  openPropertySection,
  squareCorners,
  activeFeature,
} from './helpers';

/** 影響のダイアログ。地物・歴史の錨・輪郭・頂点の削除で同じものを使う。 */
const IMPACT = 'delete-impact';

/** 確認に出る「対象: ◯◯」を確かめられるよう、**名前つき**で面を 1 つ作る。 */
const FACE_NAME = '削除確認テスト領域';

async function commitNamedFace(
  page: Page,
): Promise<{ faceId: string; cx: number; cy: number }> {
  await armAddAreaTool(page);
  const b = await addInputLayerBox(page);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const faceId = await drawFace(page, squareCorners(cx, cy, DEFAULT_FACE_HALF), {
    name: FACE_NAME,
  });
  return { faceId, cx, cy };
}

test.describe('A8 — 地物の削除は 3 経路とも同じ確認を通る', () => {
  test('Delete キー: 確認が出て、やめれば消えず、確定すると状態行に名前が出る', async () => {
    const { app, page } = await launchApp();
    try {
      const { faceId, cx, cy } = await commitNamedFace(page);
      await enterEditMode(page);
      await page.mouse.click(cx, cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);

      // --- 確認なしで消えない ---
      await page.keyboard.press('Delete');
      const dialog = page.getByTestId(IMPACT);
      await expect(dialog).toBeVisible();
      // 何を削除するのか分からない確認は機能しない。対象の名前が見出しに表示されることを確認する。
      await expect(page.getByTestId(`${IMPACT}-title`)).toContainText(FACE_NAME);
      // 何が一緒に消えるかも出る。
      await expect(page.getByTestId(`${IMPACT}-gone`)).toContainText('歴史の錨');
      // 頂点は記録とは別のグループで表示する。この地物だけが使っていた頂点は
      // 表からも消えるので、そのとおりに表示する（B40）。
      await expect(page.getByTestId(`${IMPACT}-vertices`)).toContainText('同時に削除されます');

      // やめたら 1 件も消えない（教訓 5.22 確定までドメインを壊さない）。
      await page.getByTestId(`${IMPACT}-cancel`).click();
      await expect(dialog).toHaveCount(0);
      expect(await activeFeature(page)).toBe(faceId);

      // --- 確定すると消え、状態行に「〈名前〉を削除しました」が出る ----------
      await page.keyboard.press('Delete');
      await expect(dialog).toBeVisible();
      await page.getByTestId(`${IMPACT}-confirm`).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('app-active-feature')).toHaveText('');
      await expect(page.getByTestId('statusbar-result')).toContainText(
        `${FACE_NAME}を削除しました`,
      );
    } finally {
      await app.close();
    }
  });

  test('右クリックの「削除」: 同じ確認を通る', async () => {
    const { app, page } = await launchApp();
    try {
      const { faceId, cx, cy } = await commitNamedFace(page);
      await enterEditMode(page);
      await page.mouse.click(cx, cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);

      await page.mouse.click(cx, cy, { button: 'right' });
      const deleteItem = page
        .getByTestId('context-menu-item')
        // 右クリックの文言は素性欄と同じ。
        .filter({ hasText: /^すべての年から削除$/ })
        .first();
      await expect(deleteItem).toBeVisible();
      await deleteItem.click();

      await expect(page.getByTestId(IMPACT)).toBeVisible();
      await page.getByTestId(`${IMPACT}-confirm`).click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('');
      await expect(page.getByTestId('statusbar-result')).toContainText(
        `${FACE_NAME}を削除しました`,
      );
    } finally {
      await app.close();
    }
  });

  test('素性欄のボタン: 同じ確認（3 経路とも同じ部品・同じ文言）', async () => {
    const { app, page } = await launchApp();
    try {
      const { faceId, cx, cy } = await commitNamedFace(page);
      await enterEditMode(page);
      await page.mouse.click(cx, cy);
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);

      await page.getByTestId('sidebar-tab-properties').click();
      // 「すべての年から削除」は、畳んだ節「取り返しのつかないこと」の中にある。
      await openPropertySection(page, 'danger-zone');
      await page.getByTestId('delete-feature').getByRole('button').click();
      await expect(page.getByTestId(IMPACT)).toBeVisible();
      await expect(page.getByTestId(`${IMPACT}-title`)).toContainText(FACE_NAME);
      await page.getByTestId(`${IMPACT}-confirm`).click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('');
      await expect(page.getByTestId('statusbar-result')).toContainText(
        `${FACE_NAME}を削除しました`,
      );
    } finally {
      await app.close();
    }
  });
});
