// 地物の存続期間を編集できることを、実アプリで確かめる（HB3-12）。
//   - 面を 1 つ作る（既定の 0 年から存在する）。地物一覧に 0 年で出る。
//   - 編集モードで選び直し、素性欄の歴史の錨ごとの存続期間の欄で、開始年を 5000 にして保存する。
//   - 1000 年（新しい開始より古い）へ移ると、地物は一覧から消える。6000 年へ移ると、また出る。
// 隠れた状態の画像を screenshots/hb3-12-existence-period.png に撮る。

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { test, expect, type Locator, type Page } from '@playwright/test';

import {
  clickClearOfStickyBars,
  commitOneFace,
  enterEditMode,
  launchApp,
  openPropertySection,
  listedFeatureCount,
  endField,
  jumpToYear,
} from './helpers';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shotDir = resolve(projectRoot, 'screenshots');
mkdirSync(shotDir, { recursive: true });

/**
 * Locate a control of the per-anchor 存続期間 開始 editor. The SHARED YearMonthDayInput derives its
 * control ids as `anchor-interval-start-<anchorId>-<suffix>` (year / month / month-toggle / day /
 * day-toggle). The anchor id is derived, so match by prefix + suffix.
 */
function startField(panel: Locator, suffix: string): Locator {
  return panel
    .locator(`[data-testid^="anchor-interval-start-"][data-testid$="-${suffix}"]`)
    .first();
}

/**
 * Open the (collapsed) 存続期間 disclosure so its inputs become visible.
 * その外側の「歴史の錨」の節も初めは折りたたまれているので、先に開く。
 */
async function openIntervalEditor(page: Page, panel: Locator): Promise<void> {
  await openPropertySection(page, 'anchor-section');
  const summary = panel.locator('[data-testid^="anchor-interval-summary-"]').first();
  await expect(summary).toBeVisible();
  await summary.click();
}

/** Enter 編集モード, reselect the first feature, and open its 存続期間 editor. */
async function reselectAndOpenEditor(page: Page, panel: Locator): Promise<void> {
  await page.getByTestId('sidebar-tab-list').click();
  await page.locator('[data-testid^="feature-list-item-"]').first().click();
  await page.getByTestId('sidebar-tab-properties').click();
  await openIntervalEditor(page, panel);
}

test.describe('HB3-12 — 地物の存続期間編集: 開始年を未来へ動かすと、その前では地物が消える', () => {
  test('面を1枚作り、開始年を5000へ→1000年で非表示・6000年で再表示', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();

      // --- 1. Commit ONE face (anchored at the default time = year 0). ---
      await commitOneFace(page);

      // The default current time is year 0; the face is present, so the 地物一覧 shows 1.
      await jumpToYear(page, 0);
      expect(await listedFeatureCount(page)).toBe(1);

      // --- 2. Enter 編集モード, then RESELECT the feature. ---
      await enterEditMode(page);
      await page.getByTestId('sidebar-tab-list').click();
      const featureItem = page.locator('[data-testid^="feature-list-item-"]').first();
      await expect(featureItem).toBeVisible();
      await featureItem.click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);

      // --- 3. Open the per-anchor存続期間 editor in the property panel + move 開始年→5000. ---
      await page.getByTestId('sidebar-tab-properties').click();
      const propertiesPanel = page.getByTestId('sidebar-panel-properties');
      await openIntervalEditor(page, propertiesPanel);
      const startInput = startField(propertiesPanel, 'year');
      await expect(startInput).toBeVisible();
      await startInput.fill('5000');
      await page.getByTestId('save-button').click();

      // --- 4. THE PROOF: at year 1000 (before the new start) the feature is HIDDEN. ---
      await jumpToYear(page, 1000);
      await expect.poll(async () => listedFeatureCount(page), { timeout: 15_000 }).toBe(0);
      await page.screenshot({ path: resolve(shotDir, 'hb3-12-existence-period.png') });

      // --- 5. At year 6000 (after the new start) the feature is SHOWN again. ---
      await jumpToYear(page, 6000);
      await expect.poll(async () => listedFeatureCount(page), { timeout: 15_000 }).toBe(1);
    } finally {
      await app.close();
    }
  });

  test('FR-70: 開始に月日(300年6月15日)を入れて保存→錨ラベル・タイムバーに月日反映→再選択で往復', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();

      // Commit ONE face (anchored at year 0) and confirm it is present at year 0.
      await commitOneFace(page);
      await jumpToYear(page, 0);
      expect(await listedFeatureCount(page)).toBe(1);

      // Enter 編集モード and reselect the feature.
      await enterEditMode(page);
      await page.getByTestId('sidebar-tab-list').click();
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);

      // Open the 存続期間 editor and set 開始 = 300年6月15日 (year + month + day).
      await page.getByTestId('sidebar-tab-properties').click();
      const panel = page.getByTestId('sidebar-panel-properties');
      await openIntervalEditor(page, panel);
      await startField(panel, 'year').fill('300');
      await startField(panel, 'month-toggle').click(); // 未指定 → 指定
      await startField(panel, 'month').fill('6');
      await startField(panel, 'day-toggle').click(); // 未指定 → 指定
      await startField(panel, 'day').fill('15');
      await page.getByTestId('save-button').click();

      // Jump INSIDE the new interval (year 400) — the feature is present again and its
      // anchor row now carries the month/day (round-trip through the REAL store swap).
      await jumpToYear(page, 400);
      await expect.poll(async () => listedFeatureCount(page), { timeout: 15_000 }).toBe(1);
      await page.getByTestId('sidebar-tab-list').click();
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      await page.getByTestId('sidebar-tab-properties').click();

      // 錨ラベル (list view) reflects the stored 年月日.
      await expect(panel.getByText('300年6月15日').first()).toBeVisible();

      // 月日が同じ 1 つの写像（formatTimePoint）から出ていることは錨表の行で見る。
      await expect(panel.locator('[data-testid^="anchor-row-"]').first()).toContainText(
        '300年6月15日',
      );
    } finally {
      await app.close();
    }
  });

  // 終わりの無い歴史の錨に、作り物の終わりの日付を見せない。触っていない欄が期間を閉じることもない。
  test('F2: 開放端(継続中)は偽の日付を出さず、明示「終了を指定」でのみ閉じ、継続中にするで開き直せる', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();

      // Commit ONE face (anchored at year 0, OPEN-ENDED end=null) and confirm present at 0.
      await commitOneFace(page);
      await jumpToYear(page, 0);
      expect(await listedFeatureCount(page)).toBe(1);

      await enterEditMode(page);
      const panel = page.getByTestId('sidebar-panel-properties');
      await reselectAndOpenEditor(page, panel);
      await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);

      // The 終了 field of an open-ended anchor shows「継続中」(NO fabricated date), there
      // is nothing to save, and「終了を指定」is offered (F2).
      await expect(endField(panel, 'open')).toHaveText('継続中');
      await expect(page.getByTestId('save-button')).toBeDisabled();
      await expect(endField(panel, 'specify')).toBeVisible();

      // Give it a concrete end = 3000 ONLY after the explicit「終了を指定」step.
      await clickClearOfStickyBars(endField(panel, 'specify'));
      await expect(endField(panel, 'year')).toBeEnabled();
      await endField(panel, 'year').fill('3000');
      await page.getByTestId('save-button').click();

      // AFTER 3000 the feature is gone (the explicit end applied); at 1000 it still exists.
      await jumpToYear(page, 4000);
      await expect.poll(async () => listedFeatureCount(page), { timeout: 15_000 }).toBe(0);
      await jumpToYear(page, 1000);
      await expect.poll(async () => listedFeatureCount(page), { timeout: 15_000 }).toBe(1);

      // Round-trip: reselect, the end is now concrete (3000);「継続中にする」reopens it, so
      // AFTER 3000 the feature exists again (open-ended round-trip, no data loss).
      await reselectAndOpenEditor(page, panel);
      await clickClearOfStickyBars(endField(panel, 'clear'));
      await page.getByTestId('save-button').click();
      await jumpToYear(page, 4000);
      await expect.poll(async () => listedFeatureCount(page), { timeout: 15_000 }).toBe(1);
    } finally {
      await app.close();
    }
  });
});
