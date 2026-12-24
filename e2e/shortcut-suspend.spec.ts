// bughunt3 回帰ロック — behavioural + screenshot E2E: the GLOBAL keyboard-shortcut
// dispatcher must STAND DOWN when something else owns the keyboard.
//
// THE POINT (H1 / H2): the shell's window-level keydown listener (Ctrl+Z=EditUndo,
// Delete=EditDelete, Ctrl+Y=EditRedo) used to fire UNCONDITIONALLY — so it (H1) undid
// a domain op THROUGH an open modal and (H2) double-fired alongside an Add/Knife tool's
// own Ctrl+Z while drawing. The fix threads a single `suspended = modalOpen ||
// toolDrawing` flag into useShortcuts. This spec proves the WHOLE flow end-to-end in
// the REAL built Electron app — driving real键盘 input and observing live behaviour:
//
//   H2 — In 追加モード with history non-empty (one committed face), place 2 vertices,
//        press Ctrl+Z → ONLY the last vertex is removed (count 2 → 1) AND the previously
//        committed face REMAINS (the global EditUndo never fired). Screenshot.
//   H1 — Open the 設定 dialog (ツール menu), press Ctrl+Z → the committed face is STILL
//        present (no undo THROUGH the modal). Screenshot.
//
// The add導線 / feature-list helpers mirror knife-nway.spec.ts (single真実源 of the
// E2E pattern). The committed-feature survival is read off the same sidebar
// feature-list the regression suite uses.

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { test, expect, type Page } from '@playwright/test';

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

async function showFeaturesTab(page: Page): Promise<void> {
  // HB6: 地物一覧 / 錨一覧 are unified into the「一覧」tab; 現在時刻 mode = 旧地物一覧.
  const tab = page.getByTestId('sidebar-tab-list');
  if (await tab.isVisible().catch(() => false)) {
    await tab.click().catch(() => undefined);
  }
  const currentMode = page.getByTestId('list-mode-current');
  if (await currentMode.isVisible().catch(() => false)) {
    await currentMode.click().catch(() => undefined);
  }
}

async function featureListCount(page: Page): Promise<number> {
  await showFeaturesTab(page);
  // 増分 4: 台帳は仮想スクロールなので **行の DOM 数 != 件数**。件数の真実源は
  // `unified-list-count` の表示で、共通ヘルパ 1 本に寄せてある（helpers.listedFeatureCount）。
  return listedFeatureCount(page);
}

test.describe('bughunt3 — グローバルショートカットはモーダル表示中・ツール描画中に suspend される', () => {
  test('H2: 追加描画中の Ctrl+Z は頂点のみ取消し、確定済み地物は残る（二重undo解消）', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();

      // --- 1. Commit ONE face so the undo history is non-empty. ---
      await commitOneFace(page);
      await returnToViewMode(page);
      const countBefore = await featureListCount(page);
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
      await expect.poll(async () => featureListCount(page), { timeout: 15_000 }).toBe(countBefore);
    } finally {
      await app.close();
    }
  });

  test('B141: 作図中に道具が受けない打鍵（U）を押すと、黙らずに断りの文を出す', async () => {
    // 分けるの線を引いている最中に U を押しても、測る道具に入らず、状態行も変わらなかった。
    // 止めた打鍵の理由を言う仕組みは、ダイアログと板のときにしか渡されていなかった。どの道具でも
    // 同じ仕組みを通るので、ここでは追加の道具で確かめる（単体は focus-owner.test.ts）。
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
      const countBefore = await featureListCount(page);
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
      await expect.poll(async () => featureListCount(page), { timeout: 15_000 }).toBe(countBefore);
    } finally {
      await app.close();
    }
  });
});
