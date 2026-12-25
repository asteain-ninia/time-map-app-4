// B74: 集約地物の開始年を、下位領域ができた年より前へ動かすと、延ばした期間は下位領域を合わせた形を写した
// 末端地物になる（所有者の答え 2026-12-10）。単体（`src/domain/affiliation/aggregate-leaf-period.test.ts`・
// `src/ui/consistency-binding.b74-leaf-period.test.tsx`）は記録の形を、ここは画面の操作から保存・開き直しまでを見る。
//
// 1000 年に画面で州 2 件を描き、新しい上位領域「ローマ帝国」の下へ入れて（連邦化）、次の順に押す。合成の入れ子
// （`loadSyntheticNested`）は一辺 0.05° の四角で、ズームの上限でも数 px にしかならず、頂点を掴んで動かせないので
// 使わない。
//   1. ローマ帝国の開始年を 900 年へ動かす → 画面の一番下の行がそう言い、900〜1000 年は末端地物として一覧に出る。
//      取り消し 1 回で戻り、やり直せる。
//   2. 900 年で「頂点」の道具で角を内側へ動かして縮める。
//   3. さらに開始年を 800 年へ動かす → 800〜900 年も縮めた形のまま（形を写し直さない）。取り消し 1 回で戻る。
//   4. 保存して開き直す → 保存の前の板も修復の板も出ず、850 年は縮めた形の末端地物、1100 年は州の上位領域のまま。
//
// 終了年の側（問 2 の段 Q2-11b。所有者の答え 2026-12-11「欄は空のまま」）は、同じローマ帝国の州 2 件を 1500 年で
// 終了させる。存続期間の行は「1000年 → 1500年」、終了年の欄は空のまま、時間軸の存在の帯は 1500 年で切れる。存在しない
// 年で終了年に 1800 年を入力すると、1500〜1800 年は末端地物として続く。
//
// 窓は表示しない（`launchApp` の既定）。

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { PROPERTY_STRINGS } from '../src/ui/property/messages';

import {
  addInputLayerBox,
  armAddAreaTool,
  armVertexTool,
  besideSquareX,
  clickClearOfStickyBars,
  committedVertices,
  drawFace,
  enterEditMode,
  jumpToYear,
  launchApp,
  leafReport,
  listedFeatureCount,
  loadProject,
  openPropertySection,
  railMarkPositions,
  railView,
  squareCorners,
  worldToClient,
  type LaunchedApp,
  type LoadProjectOutcome,
} from './helpers';

const PARENT_NAME = 'ローマ帝国';
const CHILD_NAMES = ['ラティウム', 'エトルリア'] as const;
const FACE_HALF = 90;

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

/** その年に地物 `id` が末端地物として居ればその面積（km²）、居なければ（集約地物か居ない）null。 */
async function leafArea(page: Page, id: string, year: number): Promise<number | null> {
  await jumpToYear(page, year);
  const report = await leafReport(page, { ids: [id] });
  return report.entries[0]?.areaKm2 ?? null;
}

/** 面積が同じ（測り方の丸めの差だけ）。 */
function expectSameArea(actual: number | null, expected: number): void {
  expect(actual).not.toBeNull();
  expect(Math.abs(actual! - expected) / expected).toBeLessThan(1e-6);
}

async function parentOf(page: Page, name: string, featureId: string): Promise<string> {
  await selectRow(page, name, featureId);
  await page.getByTestId('sidebar-tab-properties').click();
  return (await page.getByTestId('parent-value').textContent()) ?? '';
}

/**
 * ローマ帝国のいちばん古い歴史の錨の開始年を、素性欄の存続期間の欄で直す。開始年を前へ動かした錨は id を保った
 * まま末端地物になるので、2 回目もいちばん古い錨（同じ錨）を動かす。
 */
async function changeFirstAnchorStart(page: Page, parentId: string, year: number): Promise<void> {
  await selectRow(page, PARENT_NAME, parentId);
  await page.getByTestId('sidebar-tab-properties').click();
  await openPropertySection(page, 'anchor-section');
  await clickClearOfStickyBars(page.locator('[data-testid^="anchor-interval-summary-"]').first());
  await page.locator('[data-testid^="anchor-interval-start-"][data-testid$="-year"]').first().fill(String(year));
  await page.getByTestId('save-button').click();
}

/** 1000 年に州 2 件を描き、印を付けて新しい上位領域「ローマ帝国」の下へ入れる。州の id とローマ帝国の id を返す。 */
async function foundEmpire(page: Page): Promise<{ readonly childIds: readonly string[]; readonly parentId: string }> {
  await jumpToYear(page, 1000);
  await armAddAreaTool(page);
  const b = await addInputLayerBox(page);
  const cx = b.x + b.width / 2 - FACE_HALF - 8;
  const cy = b.y + b.height / 2;
  const first = await drawFace(page, squareCorners(cx, cy, FACE_HALF), { name: CHILD_NAMES[0] });
  const second = await drawFace(page, squareCorners(besideSquareX(cx, FACE_HALF), cy, FACE_HALF), {
    name: CHILD_NAMES[1],
  });
  await enterEditMode(page);
  for (const [i, id] of [first, second].entries()) {
    await revealRow(page, CHILD_NAMES[i]!, id);
    await page.getByTestId(`ledger-mark-${id}`).check();
  }
  await page.getByTestId('tool-edit.reparent').click();
  await page.getByTestId('reparent-confirm').click();
  await expect(page.getByTestId('reparent-options-dialog')).toBeVisible();
  await page.getByTestId('reparent-parent-create').check();
  await page.getByTestId('reparent-parent-create-name').fill(PARENT_NAME);
  await page.getByTestId('reparent-options-confirm').click();
  await expect(page.getByTestId('reparent-options-dialog')).toHaveCount(0);
  await page.getByTestId('tool-edit.select').click();
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId('unified-list-filter').fill(PARENT_NAME);
  const row = page.locator('[data-testid^="feature-list-item-"]').filter({ hasText: PARENT_NAME }).first();
  await expect(row).toBeVisible();
  const parentId = ((await row.getAttribute('data-testid')) ?? '').replace('feature-list-item-', '');
  expect(parentId).not.toBe('');
  return { childIds: [first, second], parentId };
}

/**
 * 時間軸の存在の帯が、`from`〜`to` 年のあいだに描かれているか。帯は canvas に描くので、中央の線の画素を読む。歴史の錨の印と
 * 終端の印は年の前後 5px ほどを塗るので、それらの年から離した範囲を渡す。
 */
async function bandPaintedBetween(page: Page, from: number, to: number): Promise<boolean> {
  const view = await railView(page);
  const perYear = view.pixelLength / (view.maxYear - view.minYear);
  const [left, right] = [from, to].map((year) => (year - view.minYear) * perYear) as [number, number];
  return page.getByTestId('anchor-lane').evaluate(
    (el, range) => {
      const canvas = el as HTMLCanvasElement;
      const scale = canvas.width / canvas.getBoundingClientRect().width;
      const x = Math.ceil(range.left * scale);
      const width = Math.floor(range.right * scale) - x;
      if (width < 1) throw new Error('範囲が 1 画素に満たない');
      const { data } = canvas.getContext('2d')!.getImageData(x, Math.floor(canvas.height / 2) - 1, width, 2);
      return data.some((value, i) => i % 4 === 3 && value > 0);
    },
    { left, right },
  );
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
      const { childIds, parentId } = await foundEmpire(page);
      await jumpToYear(page, 1000);
      const wholeArea = (await leafReport(page, { ids: [...childIds] })).totalAreaKm2;
      expect(wholeArea).toBeGreaterThan(0);

      // 1. 開始年を 900 年へ。一番下の行が、末端地物にした期間と形の元の年、直せる年を言う。
      await changeFirstAnchorStart(page, parentId, 900);
      await expect(page.getByTestId('statusbar-result')).toContainText(
        PROPERTY_STRINGS.intervalLeafPeriodFollowing('900年', '1000年'),
      );
      // 950 年は、州 2 件を合わせた形の末端地物として一覧に出る。州はまだ居ない。1100 年は州の上位領域のまま。
      expect(await countListed(page, 950, PARENT_NAME)).toBe(1);
      expect(await countListed(page, 950, CHILD_NAMES[0])).toBe(0);
      const copied = await leafArea(page, parentId, 950);
      expectSameArea(copied, wholeArea);
      expect(await leafArea(page, parentId, 1100)).toBeNull();
      expect(await countListed(page, 1100, PARENT_NAME)).toBe(1);

      // 取り消し 1 回で、ローマ帝国は 950 年から居なくなる。やり直すと戻る。
      await blurToLedger(page);
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-redo')).toHaveText('1');
      expect(await countListed(page, 950, PARENT_NAME)).toBe(0);
      await blurToLedger(page);
      await page.keyboard.press('Control+y');
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
      expect(await countListed(page, 950, PARENT_NAME)).toBe(1);

      // 2. 900 年で、「頂点」の道具で東の州の北東の角を内側へ動かして縮める。
      await jumpToYear(page, 900);
      await selectRow(page, PARENT_NAME, parentId);
      await armVertexTool(page);
      await expect.poll(async () => (await committedVertices(page, parentId)).size).toBeGreaterThanOrEqual(8);
      const points = [...(await committedVertices(page, parentId)).entries()];
      const [cornerId, corner] = points.reduce((a, c) => (c[1].lon + c[1].lat > a[1].lon + a[1].lat ? c : a));
      // 東の州の 4 隅（北東の角の近くの 4 点）の真ん中へ向けて動かす。
      const east = [...points].sort((a, b) => b[1].lon - a[1].lon).slice(0, 4).map(([, p]) => p);
      const centre = {
        lon: east.reduce((t, p) => t + p.lon, 0) / east.length,
        lat: east.reduce((t, p) => t + p.lat, 0) / east.length,
      };
      const from = await worldToClient(page, corner);
      const to = await worldToClient(page, {
        lon: corner.lon + (centre.lon - corner.lon) * 0.5,
        lat: corner.lat + (centre.lat - corner.lat) * 0.5,
      });
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await page.mouse.up();
      await expect.poll(async () => (await committedVertices(page, parentId)).get(cornerId)?.lon).not.toBe(corner.lon);
      const shrunk = await leafArea(page, parentId, 900);
      expect(shrunk).not.toBeNull();
      expect(shrunk!).toBeLessThan(copied! * 0.97);

      // 3. さらに開始年を 800 年へ。動かした歴史の錨は末端地物なので、800〜900 年も縮めた形のまま延びる
      //    （下位領域の形を写し直さない）。
      await changeFirstAnchorStart(page, parentId, 800);
      expectSameArea(await leafArea(page, parentId, 850), shrunk!);
      expectSameArea(await leafArea(page, parentId, 950), shrunk!);
      // 取り消し 1 回で、800〜900 年には居なくなる（900 年からは縮めた形のまま）。やり直すと戻る。
      await blurToLedger(page);
      await page.keyboard.press('Control+z');
      expect(await countListed(page, 850, PARENT_NAME)).toBe(0);
      expectSameArea(await leafArea(page, parentId, 950), shrunk!);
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
      expectSameArea(await leafArea(page, parentId, 850), shrunk!);
      expect(await leafArea(page, parentId, 1100)).toBeNull();
      await jumpToYear(page, 1100);
      for (const [i, id] of childIds.entries()) {
        expect(await parentOf(page, CHILD_NAMES[i]!, id)).toBe(PARENT_NAME);
      }
    });
  });
});

test.describe('Q2-11b — 下位領域が全部終わった上位領域は、右サイドバーと時間軸が読み取った年を示し、終了年の欄は空のまま', () => {
  test('州 2 件を終了 → 行と帯は 1500 年まで・欄は空 → 存在しない年で終了年に 1800 年 → 末端地物が 1800 年まで続く → 元に戻す', async () => {
    test.setTimeout(180_000);
    await withSavePath(async ({ page }) => {
      const { childIds, parentId } = await foundEmpire(page);
      await jumpToYear(page, 1000);
      const wholeArea = (await leafReport(page, { ids: [...childIds] })).totalAreaKm2;

      // 1. 1500 年で州を順に終了する。後の 1 件は、ローマ帝国も終了することを確認の画面が言う。
      await jumpToYear(page, 1500);
      const undoCount = page.getByTestId('app-can-undo');
      const undoBefore = Number(await undoCount.textContent());
      for (const [i, id] of childIds.entries()) {
        await selectRow(page, CHILD_NAMES[i]!, id);
        await page.getByTestId('sidebar-tab-properties').click();
        await clickClearOfStickyBars(page.getByTestId('end-here'));
        if (i === childIds.length - 1) {
          await expect(page.getByTestId('end-here-impact-cascaded')).toContainText(PARENT_NAME);
          await page.getByTestId('end-here-impact-confirm').click();
          await expect(page.getByTestId('end-here-impact')).toHaveCount(0);
        }
        await expect(undoCount).toHaveText(String(undoBefore + i + 1));
      }

      // 2. 存在する年: 存続期間の行は読み取った年。終了年の欄は空のまま。
      await jumpToYear(page, 1400);
      await selectRow(page, PARENT_NAME, parentId);
      await page.getByTestId('sidebar-tab-properties').click();
      await expect(page.getByTestId('existence-value')).toHaveText('1000年 → 1500年');
      const endField = (part: string) =>
        page.locator(`[data-testid^="anchor-interval-end-"][data-testid$="-${part}"]`).first();
      await expect(endField('year')).toHaveValue('');
      await expect(endField('open')).toHaveText(PROPERTY_STRINGS.openEndLabel);
      // 時間軸: 存在の帯は 1500 年で切れる。歴史の錨の印は残る。
      await expect.poll(() => bandPaintedBetween(page, 1100, 1400)).toBe(true);
      await expect.poll(() => bandPaintedBetween(page, 1600, 1750)).toBe(false);
      await expect.poll(() => bandPaintedBetween(page, 2000, 9000)).toBe(false);
      expect((await railMarkPositions(page)).length).toBeGreaterThanOrEqual(1);

      // 3. 選んだまま存在しない年へ移り、終了年に 1800 年を入力して保存する。
      await jumpToYear(page, 1600);
      await expect(page.getByTestId('app-active-feature')).toHaveText(parentId);
      await expect(page.getByTestId('property-absent')).toBeVisible();
      await openPropertySection(page, 'anchor-section');
      await expect(endField('year')).toHaveValue('');
      await clickClearOfStickyBars(page.locator('[data-testid^="anchor-interval-summary-"]').first());
      await clickClearOfStickyBars(endField('specify'));
      await endField('year').fill('1800');
      await page.getByTestId('save-button').click();
      await expect(page.getByTestId('statusbar-result')).toContainText(
        PROPERTY_STRINGS.intervalLeafPeriodPreceding('1500年', '1800年'),
      );
      await expect(page.getByTestId('existence-value')).toHaveText('1000年 → 1800年');
      await expect.poll(() => bandPaintedBetween(page, 1600, 1750)).toBe(true);
      await expect.poll(() => bandPaintedBetween(page, 2000, 9000)).toBe(false);
      expectSameArea(await leafArea(page, parentId, 1600), wholeArea);
      expect(await countListed(page, 1900, PARENT_NAME)).toBe(0);

      // 4. 取り消し 1 回で、1500 年から存在しない形に戻る。
      await blurToLedger(page);
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-redo')).toHaveText('1');
      expect(await countListed(page, 1600, PARENT_NAME)).toBe(0);
      expect(await countListed(page, 1400, PARENT_NAME)).toBe(1);
    });
  });
});
