// B74: 集約地物の開始年を、下位領域ができた年より前へ動かすと、延ばした期間は下位領域を合わせた形を写した
// 末端地物になる（所有者の答え 2026-12-10）。単体（`src/domain/affiliation/aggregate-leaf-period.test.ts`・
// `src/ui/consistency-binding.b74-leaf-period.test.tsx`）は記録の形を、ここは画面の操作から保存・開き直しまでを見る。
//
// 合成の入れ子（連邦と州 2 件。どれも 1000 年から）で、次の順に押す。
//   1. 連邦の開始年を 900 年へ動かす → 画面の一番下の行がそう言い、900〜1000 年は末端地物として一覧と地図に出る。
//      取り消し 1 回で戻り、やり直せる。
//   2. 900 年で「頂点」の道具で角を内側へ動かして縮める。
//   3. さらに開始年を 800 年へ動かす → 800〜900 年も縮めた形のまま（形を写し直さない）。取り消し 1 回で戻る。
//   4. 保存して開き直す → 保存の前の板も修復の板も出ず、850 年は縮めた形の末端地物、1100 年は州の連邦のまま。
//
// 窓は表示しない（`launchApp` の既定）。

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { PROPERTY_STRINGS } from '../src/ui/property/messages';

import {
  armVertexTool,
  clickClearOfStickyBars,
  committedVertices,
  enterEditMode,
  jumpToYear,
  launchApp,
  leafReport,
  listedFeatureCount,
  loadProject,
  loadSyntheticNested,
  openPropertySection,
  worldToClient,
  type LaunchedApp,
  type LoadProjectOutcome,
} from './helpers';

const PARENT_ID = 'syn-nest-parent';
const PARENT_NAME = '合成の連邦';
/** 連邦の最初の歴史の錨。開始年を前へ動かしても、この錨が id を保ったまま末端地物になる。 */
const FIRST_ANCHOR = 'syn-nest-a-1000';
const childId = (i: number): string => `syn-nest-child-${String(i)}`;
const childName = (i: number): string => `合成州 ${String(i + 1).padStart(2, '0')}`;

async function revealRow(page: Page, name: string, featureId: string): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill(name);
  await expect(page.getByTestId(`feature-list-item-${featureId}`)).toBeVisible();
}

async function selectRow(page: Page, name: string, featureId: string): Promise<void> {
  await revealRow(page, name, featureId);
  await page.getByTestId(`feature-list-item-${featureId}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(featureId);
}

/** その年の一覧に、名前で絞って何件出るか。 */
async function countListed(page: Page, year: number, name: string): Promise<number> {
  await jumpToYear(page, year);
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill(name);
  return listedFeatureCount(page);
}

/** その年に連邦が末端地物として居ればその面積（km²）、居なければ（集約地物か居ない）null。 */
async function parentLeafArea(page: Page, year: number): Promise<number | null> {
  await jumpToYear(page, year);
  const report = await leafReport(page, { ids: [PARENT_ID] });
  return report.entries[0]?.areaKm2 ?? null;
}

async function parentOf(page: Page, name: string, featureId: string): Promise<string> {
  await selectRow(page, name, featureId);
  await page.getByTestId('sidebar-tab-properties').click();
  return (await page.getByTestId('parent-value').textContent()) ?? '';
}

/** 選んでいる連邦の最初の歴史の錨の開始年を、素性欄の存続期間の欄で直す。 */
async function changeFirstAnchorStart(page: Page, year: number): Promise<void> {
  await selectRow(page, PARENT_NAME, PARENT_ID);
  await page.getByTestId('sidebar-tab-properties').click();
  await openPropertySection(page, 'anchor-section');
  await clickClearOfStickyBars(page.getByTestId(`anchor-interval-summary-${FIRST_ANCHOR}`));
  await page.getByTestId(`anchor-interval-start-${FIRST_ANCHOR}-year`).fill(String(year));
  await clickClearOfStickyBars(page.getByTestId(`anchor-interval-start-${FIRST_ANCHOR}-confirm`));
}

async function blurToLedger(page: Page): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill('');
  await page.getByTestId('ledger-scroller').click({ position: { x: 5, y: 5 } });
}

/** 開き直す。修復の板・未保存の確認が出たら失敗にする（出ると読み込みが返らない）。 */
async function reopenWithoutBoards(page: Page, path: string): Promise<LoadProjectOutcome> {
  const loading = loadProject(page, path);
  const boardShown = page
    .locator('[data-testid="repair-dialog"],[data-testid="unsaved-dialog"]')
    .first()
    .waitFor({ state: 'visible', timeout: 20_000 })
    .then(() => 'board' as const)
    .catch(() => 'none' as const);
  const first = await Promise.race([loading, boardShown]);
  if (first === 'board') {
    const text = await page
      .locator('[data-testid="repair-dialog"],[data-testid="unsaved-dialog"]')
      .first()
      .textContent();
    throw new Error(`開き直しで板が出た: ${text ?? ''}`);
  }
  return first === 'none' ? loading : first;
}

async function withSavePath(run: (launched: LaunchedApp, savePath: string) => Promise<void>): Promise<void> {
  const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-b74-'));
  const savePath = join(workDir, 'b74.gimoza');
  let launched: LaunchedApp | null = null;
  try {
    launched = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: savePath } });
    await run(launched, savePath);
  } finally {
    await launched?.app.close();
    rmSync(workDir, { recursive: true, force: true });
  }
}

test.describe('B74 — 集約地物の開始年を前へ動かすと、延ばした期間は下位領域を合わせた形の末端地物になる', () => {
  test('延ばす → 末端地物が出る → 頂点の道具で縮める → さらに延ばす → 取り消し 1 回で戻る → 保存して開き直しても板が出ない', async () => {
    test.setTimeout(180_000);
    await withSavePath(async ({ page }, savePath) => {
      await loadSyntheticNested(page, 2, [1000]);
      await enterEditMode(page);
      await jumpToYear(page, 1000);
      const wholeArea = (await leafReport(page, { ids: [childId(0), childId(1)] })).totalAreaKm2;
      expect(wholeArea).toBeGreaterThan(0);

      // 1. 開始年を 900 年へ。一番下の行が、末端地物にした期間と形の元の年、直せる年を言う。
      await changeFirstAnchorStart(page, 900);
      await expect(page.getByTestId('statusbar-result')).toContainText(
        PROPERTY_STRINGS.intervalLeafPeriodFollowing('900年', '1000年'),
      );
      // 950 年は、州 2 件を合わせた形の末端地物として一覧に出る。州はまだ居ない。1100 年は州の連邦のまま。
      expect(await countListed(page, 950, PARENT_NAME)).toBe(1);
      expect(await countListed(page, 950, '合成州')).toBe(0);
      const copied = await parentLeafArea(page, 950);
      expect(copied).not.toBeNull();
      expect(copied!).toBeCloseTo(wholeArea, 3);
      expect(await parentLeafArea(page, 1100)).toBeNull();
      expect(await countListed(page, 1100, PARENT_NAME)).toBe(1);

      // 取り消し 1 回で、連邦は 950 年から居なくなる。やり直すと戻る。
      await blurToLedger(page);
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-redo')).toHaveText('1');
      expect(await countListed(page, 950, PARENT_NAME)).toBe(0);
      await blurToLedger(page);
      await page.keyboard.press('Control+y');
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
      expect(await countListed(page, 950, PARENT_NAME)).toBe(1);

      // 2. 900 年で、「頂点」の道具で右上の角を内側へ動かして縮める。
      await jumpToYear(page, 900);
      await selectRow(page, PARENT_NAME, PARENT_ID);
      await page.getByTestId('map-fit-all').click();
      await armVertexTool(page);
      const before = await committedVertices(page, PARENT_ID);
      const points = [...before.entries()];
      expect(points.length).toBeGreaterThanOrEqual(4);
      const [cornerId, corner] = points.reduce((a, c) => (c[1].lon + c[1].lat > a[1].lon + a[1].lat ? c : a));
      const centre = {
        lon: points.reduce((s, [, p]) => s + p.lon, 0) / points.length,
        lat: points.reduce((s, [, p]) => s + p.lat, 0) / points.length,
      };
      const from = await worldToClient(page, corner);
      const to = await worldToClient(page, {
        lon: corner.lon + (centre.lon - corner.lon) * 0.4,
        lat: corner.lat + (centre.lat - corner.lat) * 0.4,
      });
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await page.mouse.up();
      await expect.poll(async () => (await committedVertices(page, PARENT_ID)).get(cornerId)?.lon).not.toBe(corner.lon);
      const shrunk = await parentLeafArea(page, 900);
      expect(shrunk).not.toBeNull();
      expect(shrunk!).toBeLessThan(copied! * 0.99);

      // 3. さらに開始年を 800 年へ。動かした歴史の錨は末端地物なので、800〜900 年も縮めた形のまま延びる
      //    （下位領域の形を写し直さない）。
      await changeFirstAnchorStart(page, 800);
      expect((await parentLeafArea(page, 850))!).toBeCloseTo(shrunk!, 3);
      expect((await parentLeafArea(page, 950))!).toBeCloseTo(shrunk!, 3);
      // 取り消し 1 回で、800〜900 年には居なくなる（900 年からは縮めた形のまま）。やり直すと戻る。
      await blurToLedger(page);
      await page.keyboard.press('Control+z');
      expect(await countListed(page, 850, PARENT_NAME)).toBe(0);
      expect((await parentLeafArea(page, 950))!).toBeCloseTo(shrunk!, 3);
      await blurToLedger(page);
      await page.keyboard.press('Control+y');
      expect(await countListed(page, 850, PARENT_NAME)).toBe(1);

      // 4. 保存 → 保存の前の板は出ない → 開き直しても修復の板は出ない。
      await blurToLedger(page);
      await page.keyboard.press('Control+s');
      await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
      await expect(page.getByTestId('pre-save-dialog')).toHaveCount(0);
      expect(await reopenWithoutBoards(page, savePath)).toBe('loaded');
      await enterEditMode(page);
      expect((await parentLeafArea(page, 850))!).toBeCloseTo(shrunk!, 3);
      expect(await parentLeafArea(page, 1100)).toBeNull();
      await jumpToYear(page, 1100);
      expect(await parentOf(page, childName(0), childId(0))).toBe(PARENT_NAME);
      expect(await parentOf(page, childName(1), childId(1))).toBe(PARENT_NAME);
    });
  });
});
