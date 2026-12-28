// B162（バグ狩り 2026-11-08 の 2 回目 1-6）: 一覧で地物を 1 つ選んだあと絞り込みを変えると、選んだ地物を
// 見せるために開いた親の下に、絞り込みに当たらない兄弟が全部並んでいた。見せるために開いた親（`revealed`）は、
// 利用者が三角を押して開いた親（`expanded`）と分け、絞り込み中は当たらない子を出さない。
//
// 単体（`ledger.test.ts`・一覧の状態）では固定してあるが、「行を押して選ぶ → 絞り込みを変える」の流れで
// 一覧が親を開く（`FeatureLedger.tsx` の、選んだ地物が行に無いときに先祖を開く処理）ところは画面でしか通らない。
// 合成プロジェクト（`loadSyntheticProject`）は平らなので、集約地物の下に州が並ぶ `loadSyntheticNested` を使う。
//
// 選んでいる地物の行は、絞り込みに当たらなくても残し、当たらないことを添える（所有者の答え 2026-12-11 の問 14）。
//
//   npm run build && npx playwright test e2e/b162-ledger-filter-revealed.spec.ts

import { expect, test, type Page } from '@playwright/test';

import {
  SYNTHETIC_NEST_PARENT_ID,
  SYNTHETIC_NEST_OUTSIDER_ID,
  syntheticNestChildName,
} from '../src/ui/e2e/synthetic-project';

import { enterEditMode, jumpToYear, launchApp, loadSyntheticNested } from './helpers';

const CHILD_COUNT = 5;
const childId = (i: number): string => `syn-nest-child-${String(i)}`;

/**
 * 一覧に表示されている行の地物（`ledger-row-<id>` の id）を並べ替えて返す。最上位の並び順は歴史の錨の
 * 中の順序で決まり、この検査で確認するのは「どの行が出ているか」なので、順序は問わない。
 */
async function listedRowIds(page: Page): Promise<string[]> {
  const ids = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="ledger-row-"]')]
      .map((el) => (el.getAttribute('data-testid') ?? '').slice('ledger-row-'.length))
      .filter((id) => id !== ''),
  );
  return ids.sort();
}

const sorted = (ids: readonly string[]): string[] => [...ids].sort();

/**
 * 行が `expected` になり、そのまま `holdMs` のあいだ変わらないことを確認する。選んだ地物が行から消えたときに
 * 親を開く処理は、行を組み立てた**あと**に実行される。開く前も正しく開いた後も行は同じなので、一度一致した
 * 時点で止めると開く前の行を見て通過してしまう可能性がある。しばらく監視し続け、開いた後に兄弟が並ぶ状態
 * （修正前の挙動）を検出する。
 */
async function expectRowsToSettleOn(page: Page, expected: readonly string[], holdMs = 1000): Promise<void> {
  const want = sorted(expected);
  await expect.poll(() => listedRowIds(page)).toEqual(want);
  const until = Date.now() + holdMs;
  while (Date.now() < until) {
    await page.waitForTimeout(100);
    expect(await listedRowIds(page)).toEqual(want);
  }
}

test('一覧で選んだあと絞り込みを変えても、見せるために開いた親は当たらない兄弟を出さない', async () => {
  const { app, page } = await launchApp();
  try {
    await loadSyntheticNested(page, CHILD_COUNT, [1000, 1200]);
    await enterEditMode(page);
    await jumpToYear(page, 1000);
    await page.getByTestId('sidebar-tab-list').click();
    const filter = page.getByTestId('unified-list-filter');

    // 何も選んでいなければ、親は閉じていて州は出ない（このあとの「開いた」が選択のためと分かるように）。
    await expect.poll(() => listedRowIds(page)).toEqual(sorted([SYNTHETIC_NEST_PARENT_ID, SYNTHETIC_NEST_OUTSIDER_ID]));

    // 1 つ目の州を絞り込みで探して、行を押して選ぶ。
    await filter.fill(syntheticNestChildName(0));
    await expect.poll(() => listedRowIds(page)).toEqual(sorted([SYNTHETIC_NEST_PARENT_ID, childId(0)]));
    await page.getByTestId(`feature-list-item-${childId(0)}`).click();
    await expect(page.getByTestId('app-active-feature')).toHaveText(childId(0));

    // 絞り込みを 2 つ目の州へ変える。選んでいる州は当たらないが、行は残る。
    await filter.fill(syntheticNestChildName(1));
    // 当たった州・その親・選んでいる 1 つ目の州だけ。当たらない兄弟（3〜5 つ目の州）は出ない。
    await expectRowsToSettleOn(page, [SYNTHETIC_NEST_PARENT_ID, childId(0), childId(1)]);
    await expect(page.getByTestId(`ledger-outside-filter-${childId(0)}`)).toBeVisible();
    await expect(page.getByTestId(`ledger-outside-filter-${childId(1)}`)).toHaveCount(0);
    await expect(page.getByTestId('unified-list-selection-outside-filter')).toBeVisible();
    await expect(page.getByTestId('app-active-feature')).toHaveText(childId(0));

    // 当たった州は、そのまま押して選べる（バグ狩りでは兄弟に埋もれて押せない場面があった）。
    await page.getByTestId(`feature-list-item-${childId(1)}`).click();
    await expect(page.getByTestId('app-active-feature')).toHaveText(childId(1));
    // 選んだ相手が当たる地物に替わると、残していた 1 つ目の州は消える。
    await expectRowsToSettleOn(page, [SYNTHETIC_NEST_PARENT_ID, childId(1)]);
    await expect(page.getByTestId('unified-list-selection-outside-filter')).toHaveCount(0);

    // どれにも当たらない語でも、選んでいる行は残り、当たるものが無いことも言う。
    await filter.fill('どこにも無い名前');
    await expectRowsToSettleOn(page, [SYNTHETIC_NEST_PARENT_ID, childId(1)]);
    await expect(page.getByTestId('unified-list-no-match')).toBeVisible();

    // 絞り込みを消すと、選択のために開いた親の下の州が全部見える（今の動き）。
    await filter.fill('');
    await expect
      .poll(() => listedRowIds(page))
      .toEqual(
        sorted([
          SYNTHETIC_NEST_PARENT_ID,
          ...Array.from({ length: CHILD_COUNT }, (_, i) => childId(i)),
          SYNTHETIC_NEST_OUTSIDER_ID,
        ]),
      );
  } finally {
    await app.close();
  }
});

test('B1035: 選んだ親は下位領域だけが絞り込みに当たっても「外」の印を出す', async () => {
  const { app, page } = await launchApp();
  try {
    await loadSyntheticNested(page, CHILD_COUNT, [1000, 1200]);
    await enterEditMode(page);
    await jumpToYear(page, 1000);
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId(`feature-list-item-${SYNTHETIC_NEST_PARENT_ID}`).click();
    const filter = page.getByTestId('unified-list-filter');
    await filter.fill(syntheticNestChildName(0));
    await expectRowsToSettleOn(page, [SYNTHETIC_NEST_PARENT_ID, childId(0)]);
    await expect(page.getByTestId(`ledger-outside-filter-${SYNTHETIC_NEST_PARENT_ID}`)).toBeVisible();
    await expect(page.getByTestId('unified-list-selection-outside-filter')).toBeVisible();
    await expect(page.getByTestId('app-active-feature')).toHaveText(SYNTHETIC_NEST_PARENT_ID);
    await page.getByTestId(`feature-list-item-${childId(0)}`).click();
    await expect(page.getByTestId(`ledger-outside-filter-${SYNTHETIC_NEST_PARENT_ID}`)).toHaveCount(0);
    await expect(page.getByTestId('unified-list-selection-outside-filter')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
