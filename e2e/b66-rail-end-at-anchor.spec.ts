// B66（2026-11-03 の所有者の裁定）: 画面下の時間軸の錨の右クリックの「この錨から後を切る」は
// **その錨の年で地物を終わらせる**。素性欄のボタンと同じ「この年に終わったことにする」の経路
// （影響の板・確定・取り消し 1 回）を通し、既存の経路が断る形では押す前に理由つきで灰色にする。
//
// **画面の言葉は直書きしない**（教訓 5.64）。文言の表から引く。

import { expect, test, type Page } from '@playwright/test';

import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';

import {
  enterEditMode,
  jumpToYear,
  launchApp,
  listedFeatureCount,
  loadSyntheticNested,
  projectStats,
  railMarkPositions,
} from './helpers';

const PARENT_ID = 'syn-nest-parent';
const PARENT_NAME = '合成の連邦';
const OUTSIDER_ID = 'syn-nest-outsider';
const OUTSIDER_NAME = '合成の外の国';
const CHILD_ID = 'syn-nest-child-0';
const CHILD_NAME = '合成州 01';

async function selectRow(page: Page, name: string, featureId: string): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill(name);
  await page.getByTestId(`feature-list-item-${featureId}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(featureId);
}

/** その名前の地物が、いま見ている年の一覧に何件あるか。 */
async function countListed(page: Page, name: string): Promise<number> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill(name);
  return listedFeatureCount(page);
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

/** 打鍵の持ち主が地図側になるよう、一覧の余白を押して焦点を外す。 */
async function blurToLedger(page: Page): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill('');
  await page.getByTestId('ledger-scroller').click({ position: { x: 5, y: 5 } });
}

test.describe('B66 — 時間軸の錨の右クリックで、その錨の年に終わったことにする', () => {
  test('集約地物: 同じ影響の板が出て、やめれば何も起きず、確定するとその錨の年で終わり、Ctrl+Z 1 回で戻る', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticNested(page, 2, [1000, 1200]);
      await enterEditMode(page);
      await jumpToYear(page, 1500);
      await selectRow(page, PARENT_NAME, PARENT_ID);
      const before = await projectStats(page);

      // 項目名は素性欄のボタンと同じ言い方で、錨の年（いま見ている 1500 年ではない）を言う。
      let item = await endItemOnMark(page, 1, 2);
      await expect(item).toHaveText(PROPERTY_STRINGS.endHereLabel('1200年'));
      await expect(item).toBeEnabled();
      await item.click();
      const board = page.getByTestId('end-here-impact');
      await expect(board).toBeVisible();
      await expect(board).toContainText(PROPERTY_STRINGS.endHereImpactTitle(PARENT_NAME, '1200年'));
      // 下位領域は最上位になる（素性欄から押したときと同じ板）。
      await expect(page.getByTestId('end-here-impact-promoted')).toContainText('2 件');

      // やめれば何も起きない。
      await page.getByTestId('end-here-impact-cancel').click();
      await expect(board).toHaveCount(0);
      expect(await projectStats(page)).toEqual(before);

      // 確定する。
      item = await endItemOnMark(page, 1, 2);
      await item.click();
      await page.getByTestId('end-here-impact-confirm').click();
      await expect(board).toHaveCount(0);
      await expect(page.getByTestId('statusbar-result')).toContainText(
        PROPERTY_STRINGS.endHereDone(PARENT_NAME, '1200年'),
      );
      // 選択は保つ（終端がレーンで読める）。
      await expect(page.getByTestId('app-active-feature')).toHaveText(PARENT_ID);

      // 1199 年には居て、1200 年からは居ない。
      await jumpToYear(page, 1199);
      expect(await countListed(page, PARENT_NAME)).toBe(1);
      await jumpToYear(page, 1200);
      expect(await countListed(page, PARENT_NAME)).toBe(0);

      // 取り消しは 1 回。
      await blurToLedger(page);
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-redo')).toHaveText('1');
      expect(await countListed(page, PARENT_NAME)).toBe(1);
    } finally {
      await app.close();
    }
  });

  test('末端地物: 下位領域が無ければ板を出さずに確定し、後ろの錨は切られる', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticNested(page, 1, [1000]);
      await enterEditMode(page);
      // 1500 年に錨を作って、1000 年・1500 年の 2 本にする。
      await jumpToYear(page, 1500);
      await selectRow(page, OUTSIDER_NAME, OUTSIDER_ID);
      await page.getByTestId('sidebar-tab-properties').click();
      await page.getByTestId('create-anchor-here').click();
      await expect.poll(async () => (await railMarkPositions(page)).length).toBe(2);
      // 1800 年から見る（終わらせる年と見ている年が違う）。
      await jumpToYear(page, 1800);

      const item = await endItemOnMark(page, 1, 2);
      await expect(item).toHaveText(PROPERTY_STRINGS.endHereLabel('1500年'));
      await item.click();
      await expect(page.getByTestId('end-here-impact')).toHaveCount(0);
      await expect(page.getByTestId('statusbar-result')).toContainText(
        PROPERTY_STRINGS.endHereDone(OUTSIDER_NAME, '1500年'),
      );
      // 1500 年の錨は切られて、印は 1000 年の 1 本だけになる。
      await expect.poll(async () => (await railMarkPositions(page)).length).toBe(1);
      expect(await countListed(page, OUTSIDER_NAME)).toBe(0);
      await jumpToYear(page, 1499);
      expect(await countListed(page, OUTSIDER_NAME)).toBe(1);

      await blurToLedger(page);
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-redo')).toHaveText('1');
      await jumpToYear(page, 1800);
      expect(await countListed(page, OUTSIDER_NAME)).toBe(1);
    } finally {
      await app.close();
    }
  });

  test('既存の「終わったことにする」が断る形では、押す前に理由つきで灰色にする', async () => {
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

      // ② 錨が 1 本だけの地物も同じ。
      await selectRow(page, OUTSIDER_NAME, OUTSIDER_ID);
      item = await endItemOnMark(page, 0, 1);
      await expect(item).toBeDisabled();
      await expect(item).toHaveAttribute('title', RAIL_STRINGS.menuReasonEndAtRunStart);
      await page.keyboard.press('Escape');

      // ③ 集約地物の下位領域: 印は上位領域の錨なので、上位領域を選ぶよう言う。
      await selectRow(page, CHILD_NAME, CHILD_ID);
      item = await endItemOnMark(page, 1, 2);
      await expect(item).toBeDisabled();
      await expect(item).toHaveAttribute('title', RAIL_STRINGS.menuReasonInherited(PARENT_NAME));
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
