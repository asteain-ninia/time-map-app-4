// 結合の結果の上位領域と、属性の引き継ぎ元を選ぶダイアログ（FR-52）が実アプリで開き、選んだ内容で結合できることを
// 確かめる。
//   - 重ならない最上位の面を 2 つ作る。
//   - 結合のツールを選び、2 つの面を対象にする。
//   - ［結合を確定］でダイアログ（merge-options-dialog）が開く。
//   - 「新規プロパティ入力」を選んで名前を入れる。
//   - ［結合を実行］で確定し、地物の数が 2 → 1 に減る。
//   - 開いたダイアログを fr52-merge-options.png に撮る。

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { test, expect } from '@playwright/test';
import { REPARENT_STRINGS } from '../src/ui/reparent/strings';

import { commitSquareFace, enterEditMode, launchApp, returnToViewMode, listedFeatureCount, armToolUnselected } from './helpers';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shotDir = resolve(projectRoot, 'screenshots');
mkdirSync(shotDir, { recursive: true });

test.describe('FR-52 — 結合の上位領域・属性継承元を選ぶダイアログが実機で機能する', () => {
  test('2面を結合対象に取り、確定でオプションダイアログ→新規プロパティ選択→実行で 2→1 地物', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();

      // --- 1. Commit TWO non-overlapping top-level faces left & right of centre. ---
      const mapInput = page.getByTestId('map-input-layer');
      const m0 = (await mapInput.boundingBox())!;
      const cx = m0.x + m0.width / 2;
      const cy = m0.y + m0.height / 2;
      await commitSquareFace(page, cx - 150, cy, 70);
      await commitSquareFace(page, cx + 150, cy, 70);

      await returnToViewMode(page);
      const countBefore = await listedFeatureCount(page);
      expect(countBefore).toBe(2);

      // --- 2. Arm the merge (結合) tool. ---
      await enterEditMode(page);
      const mergeTool = page.getByTestId('tool-edit.merge');
      await expect(mergeTool).toBeEnabled();
      await armToolUnselected(page, 'edit.merge');
      await expect(mergeTool).toHaveAttribute('aria-pressed', 'true');

      // --- 3. Click each face body → both picked as merge targets (count 0→1→2). ---
      const targetCount = page.getByTestId('merge-target-count');
      await page.mouse.click(cx - 150, cy);
      await expect(targetCount).toHaveText('1');
      await page.mouse.click(cx + 150, cy);
      await expect(targetCount).toHaveText('2');
      await expect(page.getByTestId('merge-confirm')).toBeEnabled();

      // --- 4. 結合を確定 → the FR-52 options dialog OPENS (the wiring under test). ---
      await page.getByTestId('merge-confirm').click();
      const dialog = page.getByTestId('merge-options-dialog');
      await expect(dialog).toBeVisible();
      // The parent 3-択 + property 2-択 are present.
      await expect(page.getByTestId('merge-parent-none')).toBeVisible();
      await expect(page.getByTestId('merge-parent-existing')).toBeVisible();
      await expect(page.getByTestId('merge-parent-create')).toBeVisible();
      await expect(page.getByTestId('merge-property-inherit')).toBeVisible();
      await expect(page.getByTestId('merge-property-new')).toBeVisible();

      // Screenshot the open dialog (the whole point of FR-52).
      await page.screenshot({ path: resolve(shotDir, 'fr52-merge-options.png') });

      // B1334: 狭いウィンドウでも所属変更と同じ欄が表示され、結合対象は新規上位領域の
      // 所属先にできない。
      await page.setViewportSize({ width: 800, height: 600 });
      await page.getByTestId('merge-parent-create').click();
      const parentName = page.getByTestId('merge-parent-create-name');
      const parentKind = page.getByTestId('merge-parent-create-kind');
      await expect(parentName).toHaveAccessibleName(REPARENT_STRINGS.parentCreateNameLabel);
      await expect(parentKind).toHaveAccessibleName(REPARENT_STRINGS.parentCreateKindLabel);
      await expect(parentKind).toHaveValue('');
      await expect(page.getByTestId('merge-create-terminal-top')).toBeChecked();
      await parentName.fill('連合');
      await parentKind.fill('州連合');
      await page.getByTestId('merge-create-terminal-under').click();
      const choices = page.getByTestId('merge-create-terminal-pick-scroller').getByRole('option');
      await expect(choices).toHaveCount(2);
      await expect(choices.nth(0)).toBeDisabled();
      await expect(choices.nth(1)).toBeDisabled();
      await expect(page.getByTestId('merge-options-confirm')).toBeDisabled();
      await page.getByTestId('merge-create-terminal-top').click();
      await expect(page.getByTestId('merge-options-confirm')).toBeEnabled();
      // 従来の最上位結合も引き続き確定できる。
      await page.getByTestId('merge-parent-none').click();

      // --- 5. Choose 新規プロパティ入力 + type a name (the propertyNew variant). ---
      await page.getByTestId('merge-property-new').click();
      await page.getByTestId('merge-property-new-name').fill('統合領域');

      // --- 6. 結合を実行 → commit. ---
      await page.getByTestId('merge-options-confirm').click();

      // --- 7. ASSERT the feature count dropped (2 → 1: the two faces folded into one). ---
      await returnToViewMode(page);
      await expect
        .poll(async () => listedFeatureCount(page), { timeout: 15_000 })
        .toBe(1);
    } finally {
      await app.close();
    }
  });
});
