// 一覧で行を探す・選ぶ・数える手順と、合成の入れ子（`loadSyntheticNested`）の名前。

import { expect, type Page } from '@playwright/test';

import { enterEditMode, jumpToYear, listedFeatureCount, loadSyntheticNested } from './helpers';

export {
  SYNTHETIC_NEST_OUTSIDER_ID as OUTSIDER_ID,
  SYNTHETIC_NEST_OUTSIDER_NAME as OUTSIDER_NAME,
  SYNTHETIC_NEST_PARENT_ID as PARENT_ID,
  SYNTHETIC_NEST_PARENT_NAME as PARENT_NAME,
  syntheticNestChildName as childName,
} from '../src/ui/e2e/synthetic-project';

/** 合成の入れ子の、`index` 番目の下位領域の id。 */
export function childId(index: number): string {
  return `syn-nest-child-${String(index)}`;
}

/** 合成の入れ子を載せて編集できる状態にし、`year` へ動かす。 */
export async function nested(page: Page, children: number, years: readonly number[], year: number): Promise<void> {
  await loadSyntheticNested(page, children, years);
  await enterEditMode(page);
  await jumpToYear(page, year);
}

async function filterLedger(page: Page, text: string): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill(text);
}

/**
 * 一覧に 1 行を **表示する**。ツリー表示では集約地物の下位領域は折りたたまれていて DOM に
 * 存在しないため、名前で絞り込んで上位の項目を自動的に展開させる。
 */
export async function revealRow(page: Page, name: string, featureId: string): Promise<void> {
  await filterLedger(page, name);
  await expect(page.getByTestId(`feature-list-item-${featureId}`)).toBeVisible();
}

/** 一覧で 1 行選ぶ（素性欄がその地物に切り替わる）。 */
export async function selectRow(page: Page, name: string, featureId: string): Promise<void> {
  await revealRow(page, name, featureId);
  await page.getByTestId(`feature-list-item-${featureId}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(featureId);
}

/**
 * ツリーを先に探す。絞り込んでも表示範囲に行が無ければフラット一覧に切り替える（実データと開始年の
 * 検査で使う）。集約地物はフラット一覧に無いため、最初からフラットにはしない。
 */
export async function revealRowTreeThenFlat(page: Page, name: string, featureId: string): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('list-shape-tree').click();
  await page.getByTestId('unified-list-filter').fill(name);
  const item = page.getByTestId(`feature-list-item-${featureId}`);
  if (!(await item.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true).catch(() => false))) {
    await page.getByTestId('list-shape-flat').click();
  }
  await expect(item).toBeVisible();
}

export async function selectRowTreeThenFlat(page: Page, name: string, featureId: string): Promise<void> {
  await revealRowTreeThenFlat(page, name, featureId);
  await page.getByTestId(`feature-list-item-${featureId}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(featureId);
}

/** 名前で絞って最初の行を選ぶ（作った連邦のように id を知らない地物）。 */
export async function selectByName(page: Page, name: string): Promise<void> {
  await filterLedger(page, name);
  const row = page.locator('[data-testid^="feature-list-item-"]').filter({ hasText: name }).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);
}

/** 一覧の行に「対象にする」印を入れる。 */
export async function markRow(page: Page, name: string, featureId: string): Promise<void> {
  await revealRow(page, name, featureId);
  await page.getByTestId(`ledger-mark-${featureId}`).check();
}

/** 地物を選び、属性欄の［○年で終了する］を押す。影響の確認が出るかは呼び出し側で確認する。 */
export async function pressEndHere(page: Page, name: string, featureId: string): Promise<void> {
  await selectRow(page, name, featureId);
  await page.getByTestId('sidebar-tab-properties').click();
  await page.getByTestId('end-here').click();
}

/** その名前の地物が一覧に何件あるかを返す。`year` を渡すと、その年へ移動してから数える。 */
export async function countListed(page: Page, name: string, year?: number): Promise<number> {
  if (year !== undefined) await jumpToYear(page, year);
  await filterLedger(page, name);
  return listedFeatureCount(page);
}

/** 素性欄に出る上位領域の名前。 */
export async function parentOf(page: Page, name: string, featureId: string): Promise<string> {
  await selectRow(page, name, featureId);
  await page.getByTestId('sidebar-tab-properties').click();
  return (await page.getByTestId('parent-value').textContent()) ?? '';
}

/** 打鍵の持ち主が地図側になるよう、一覧の余白を押して焦点を外す。 */
export async function blurToLedger(page: Page): Promise<void> {
  await filterLedger(page, '');
  await page.getByTestId('ledger-scroller').click({ position: { x: 5, y: 5 } });
}
