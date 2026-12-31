// 全体のショートカットは、ほかがキーボードを受けているあいだは止まる。止まらないと、ダイアログ越しに編集が
// 取り消され、作図中はツール自身の Ctrl+Z と二重に働く。

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { test, expect } from '@playwright/test';

import {
  addInputLayerBox,
  armAddAreaTool,
  besideSquareX,
  commitOneFace,
  launchApp,
  placeVertices,
  returnToViewMode,
  DEFAULT_FACE_HALF,
  listedFeatureCount,
} from './helpers';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shotDir = resolve(projectRoot, 'screenshots');
mkdirSync(shotDir, { recursive: true });

test.describe('bughunt3 — グローバルショートカットはモーダル表示中・ツール描画中に suspend される', () => {
  test('H2: 追加描画中の Ctrl+Z は頂点のみ取消し、確定済み地物は残る（二重undo解消）', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();

      // --- 1. Commit ONE face so the undo history is non-empty. ---
      await commitOneFace(page);
      await returnToViewMode(page);
      const countBefore = await listedFeatureCount(page);
      expect(countBefore).toBe(1);

      // --- 2. Re-enter 追加モード, place 2 vertices of a NEW (uncommitted) face. ---
      //
      // **1 つ目の面の外側に置く**（増分 3 / FR-29）。`commitOneFace` は地図セルの中心に
      // 半径 120px の正方形を置くので、その内側に頂点を打とうとすると「ここは〈名前〉の
      // 内側です」で断られ、頂点が 1 つも増えない（＝この spec の主題である Ctrl+Z の
      // 検査が始まらない）。
      await armAddAreaTool(page);
      const b = await addInputLayerBox(page);
      const cy = b.y + b.height / 2;
      const cx = besideSquareX(b.x + b.width / 2, DEFAULT_FACE_HALF, 60);
      await placeVertices(page, [
        [cx - 60, cy - 60],
        [cx + 60, cy - 60],
      ]);
      await expect(page.getByTestId('add-vertex-count')).toHaveText('2');

      // --- 3. Ctrl+Z while drawing: ONLY the last vertex is removed (2 → 1). The
      // global EditUndo is suspended, so the previously committed face is NOT rolled
      // back. (Before the fix this single Ctrl+Z removed a vertex AND undid the commit.)
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('1');
      await page.screenshot({ path: resolve(shotDir, 'bughunt3-h2-add-undo.png') });

      // --- 4. The committed face survived: cancel the draft, return to View, count is
      // still 1 (the commit was never undone through the tool's Ctrl+Z). ---
      await page.getByTestId('add-cancel').click();
      await returnToViewMode(page);
      await expect.poll(async () => listedFeatureCount(page), { timeout: 15_000 }).toBe(countBefore);
    } finally {
      await app.close();
    }
  });

  test('B141: 作図中に道具が受けない打鍵（U）を押すと、黙らずに断りの文を出す', async () => {
    // 分割の線を引いている最中に U を押しても、計測ツールに入らず、ステータスバーも変わらなかった。
    // 無効化したキー入力の理由を表示する仕組みは、ダイアログとパネルのときにしか
    // 渡されていなかった。どのツールでも同じ仕組みを通るので、ここでは追加ツールで確認する（単体
    // テストは focus-owner.test.ts）。
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await armAddAreaTool(page);
      const b = await addInputLayerBox(page);
      const cy = b.y + b.height / 2;
      const cx = b.x + b.width / 2;
      await placeVertices(page, [
        [cx - 60, cy - 60],
        [cx + 60, cy - 60],
      ]);
      await expect(page.getByTestId('add-vertex-count')).toHaveText('2');

      await page.keyboard.press('u');
      // 測る道具には入らず、下書きも残る。状態行は「測る」が使えない理由と次の一手を言う。
      await expect(page.getByTestId('survey-toggle')).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('2');
      await expect(page.getByTestId('statusbar-result')).toContainText('「測量」は現在使用できません');
      await expect(page.getByTestId('statusbar-result')).toContainText('Esc');

      // 道具が自分で受ける Ctrl+Z には断りを出さない（実際に点が 1 つ戻る）。
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('1');
      await expect(page.getByTestId('statusbar-result')).not.toContainText('「元に戻す」は現在使用できません');
    } finally {
      await app.close();
    }
  });

  test('H1: 設定モーダル表示中の Ctrl+Z は確定済み地物を undo しない（モーダル貫通解消）', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();

      // --- 1. Commit ONE face so an undo WOULD have something to roll back. ---
      await commitOneFace(page);
      await returnToViewMode(page);
      const countBefore = await listedFeatureCount(page);
      expect(countBefore).toBe(1);

      // --- 2. Open the 設定 dialog through the ツール menu (the live導線). ---
      await page.getByTestId('menu-tools').click();
      const settingsItem = page
        .getByTestId('menu-items-tools')
        .locator('[data-command="tools.settings"]');
      await expect(settingsItem).toBeEnabled();
      await settingsItem.click();
      await expect(page.getByTestId('settings-dialog')).toBeVisible();

      // --- 3. Ctrl+Z while the modal is open MUST NOT reach the global EditUndo: the
      // committed face must NOT be undone THROUGH the dialog. ---
      await page.keyboard.press('Control+z');
      await page.screenshot({ path: resolve(shotDir, 'bughunt3-h1-modal-undo.png') });

      // The dialog absorbs / ignores the key; the committed feature still exists.
      await page.getByTestId('settings-cancel').click();
      await expect(page.getByTestId('settings-dialog')).not.toBeVisible();
      await returnToViewMode(page);
      await expect.poll(async () => listedFeatureCount(page), { timeout: 15_000 }).toBe(countBefore);
    } finally {
      await app.close();
    }
  });
});
