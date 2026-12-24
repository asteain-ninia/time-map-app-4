// 終わりを外す・延ばす前の確認を、マウスで通す（確定と［キャンセル］、所属の選択）。
//
// 確認が出る条件と文の材料は `src/ui/unend-confirm.test.tsx`、選択ごとの記録は同じ単体が見る。ここで
// 見るのは、確認が前に出てマウスで押せること、［キャンセル］で何も変わらないこと、確定した後の年である。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize, type FeatureHistory } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';

import {
  clickClearOfStickyBars,
  enterEditMode,
  jumpToYear,
  launchApp,
  loadProject,
  openPropertySection,
} from './helpers';

function writeProject(histories: readonly FeatureHistory[]): string {
  const path = test.info().outputPath('unend.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

/** 上位領域 p は 1400 年で終わり、その下の a は 1500 年まで続く。a を延ばした期間に p は存在しない。 */
function parentAbsentWorld(): readonly FeatureHistory[] {
  const a = leafTile('a', -20, -20, 20, 40, 'p');
  const b = leafTile('b', 0, -20, 20, 40, 'p', [a]);
  return [
    history('p', [{ year: 1000, end: 1400, features: [aggregate('p', ['a', 'b'])], vertices: [] }]),
    history('a', [{ year: 1000, end: 1500, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, end: 1400, features: [b.feature], vertices: b.vertices }]),
  ];
}

/** a は 1500 年まで p の下、存在しない期間を挟んで 2000 年から q の下。 */
function laterParentWorld(): readonly FeatureHistory[] {
  const a = leafTile('a', -20, -20, 20, 40, 'p');
  const aLater = leafTile('a', -20, -20, 20, 40, 'q');
  const b = leafTile('b', 0, -20, 20, 40, 'p', [a]);
  const c = leafTile('c', 20, -20, 20, 40, 'q', [b]);
  return [
    history('p', [
      { year: 1000, features: [aggregate('p', ['a', 'b'])], vertices: [] },
      { year: 1500, features: [aggregate('p', ['b'])], vertices: [] },
    ]),
    history('q', [
      { year: 1000, features: [aggregate('q', ['c'])], vertices: [] },
      { year: 2000, features: [aggregate('q', ['a', 'c'])], vertices: [] },
    ]),
    history('a', [
      { year: 1000, end: 1500, features: [a.feature], vertices: a.vertices },
      { year: 2000, features: [aLater.feature], vertices: aLater.vertices },
    ]),
    history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
    history('c', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
  ];
}

/** ファイルを開き、1200 年で a を選んで、1 本目の歴史の錨の存続期間の欄を開く。 */
async function openIntervalOfA(page: Page, histories: readonly FeatureHistory[]): Promise<void> {
  expect(await loadProject(page, writeProject(histories))).toBe('loaded');
  await jumpToYear(page, 1200);
  await enterEditMode(page);
  await page.getByTestId('list-shape-flat').click();
  await page.getByTestId('feature-list-item-a').click();
  await expect(page.getByTestId('app-active-feature')).toHaveText('a');
  await page.getByTestId('sidebar-tab-properties').click();
  await openPropertySection(page, 'anchor-section');
  await clickClearOfStickyBars(page.getByTestId('anchor-interval-summary-anchor-a-0'));
  await expect(page.getByTestId('anchor-interval-end-anchor-a-0-year')).toBeVisible();
}

/** その年に a が居るか（一覧の行で見る）。 */
async function expectListedAt(page: Page, year: number, listed: boolean): Promise<void> {
  await jumpToYear(page, year);
  await page.getByTestId('sidebar-tab-list').click();
  await expect(page.getByTestId('feature-list-item-a')).toHaveCount(listed ? 1 : 0);
}

for (const route of ['clear', 'extend'] as const) {
  const title = route === 'clear' ? '終わりを外す' : '存続期間を延長';
  test(`${title}確認: ［キャンセル］で変わらず、確定で延びる`, async () => {
    const { app, page } = await launchApp();
    try {
      await openIntervalOfA(page, parentAbsentWorld());
      const end = 'anchor-interval-end-anchor-a-0';
      const request = async (): Promise<void> => {
        if (route === 'clear') {
          // 取りやめた後は「継続中」の入力が残っている（B29）。
          const clear = page.getByTestId(`${end}-clear`);
          if (await clear.isEnabled()) await clickClearOfStickyBars(clear);
        } else {
          await page.getByTestId(`${end}-year`).fill('1700');
        }
        await page.getByTestId('save-button').click();
      };
      const dialog = page.getByTestId('anchor-unend-impact');
      const undo = page.getByTestId('app-can-undo');

      await request();
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId('anchor-unend-impact-title')).toHaveText(
        route === 'clear' ? PROPERTY_STRINGS.unendTitleClear : PROPERTY_STRINGS.unendTitleExtend,
      );
      await expect(page.getByTestId('anchor-unend-impact-unend-parent')).toContainText('agg-p');
      const confirm = page.getByTestId('anchor-unend-impact-confirm');
      await expect(confirm).toHaveText(
        route === 'clear' ? PROPERTY_STRINGS.intervalClearEndLabel : PROPERTY_STRINGS.unendConfirmExtend,
      );

      await page.getByTestId('anchor-unend-impact-cancel').click();
      await expect(dialog).toHaveCount(0);
      await expect(undo).toHaveText('0');

      await request();
      await expect(dialog).toBeVisible();
      await confirm.click();
      await expect(dialog).toHaveCount(0);
      await expect(undo).toHaveText('1');
      await expectListedAt(page, 1600, true);
      await expectListedAt(page, 1700, route === 'clear');

      // 取り消し 1 回で、終わりが 1500 年へ戻る。
      await page.keyboard.press('Control+z');
      await expect(undo).toHaveText('0');
      await expectListedAt(page, 1600, false);
    } finally {
      await app.close();
    }
  });
}

for (const choice of ['original', 'later'] as const) {
  test(`終わりを外す確認: 延ばした期間の所属をマウスで選ぶ（${choice}）`, async () => {
    const { app, page } = await launchApp();
    try {
      await openIntervalOfA(page, laterParentWorld());
      await clickClearOfStickyBars(page.getByTestId('anchor-interval-end-anchor-a-0-clear'));
      await page.getByTestId('save-button').click();
      const original = page.getByTestId('anchor-unend-impact-choice-original');
      const later = page.getByTestId('anchor-unend-impact-choice-later');
      await expect(original).toBeChecked();
      await later.click();
      await expect(later).toBeChecked();
      await expect(original).not.toBeChecked();
      if (choice === 'original') {
        await original.click();
        await expect(original).toBeChecked();
      }
      await page.getByTestId('anchor-unend-impact-confirm').click();
      await expect(page.getByTestId('anchor-unend-impact')).toHaveCount(0);
      await expect(page.getByTestId('app-can-undo')).toHaveText('1');

      const parent = page.getByTestId('parent-value');
      await jumpToYear(page, 1200);
      await expect(parent).toHaveText('agg-p');
      await jumpToYear(page, 1700);
      await expect(parent).toHaveText(choice === 'original' ? 'agg-p' : 'agg-q');
      await jumpToYear(page, 2100);
      await expect(parent).toHaveText('agg-q');
    } finally {
      await app.close();
    }
  });
}
