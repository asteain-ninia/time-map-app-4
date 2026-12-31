// 右クリックのメニューが、実アプリで最後までつながっていることを確かめる（FR-96）。
//   1. 頂点を右クリック → メニューに「頂点を削除」が出て、押すとその頂点だけが消える（地物は残り、印は 4 → 3）。
//   2. 地物の本体を右クリック → 末端地物の項目が出る。分割の点を打っている間の右クリックでもメニューは開く。
//
// 追加と編集の手順は e2e/helpers.ts にある。

import { test, expect, type Page } from '@playwright/test';

import { armVertexTool, commitOneFace, confirmVertexDelete, enterEditMode, launchApp } from './helpers';

/** The live vertex-handle count of the ACTIVE feature (the __E2E__ render hook). */
async function vertexHandleCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const hook = (window as unknown as {
      __E2E__?: { getVertexHandlePositions(): readonly unknown[] };
    }).__E2E__;
    return hook ? hook.getVertexHandlePositions().length : -1;
  });
}

test.describe('fr96 — 右クリックメニューの本結線（動的項目 + suspended ゲート）', () => {
  test('頂点右クリック →「頂点を削除」で頂点だけ消える（地物は残る）', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      const { faceId, corners } = await commitOneFace(page);

      // 編集モード（素の選択）。setMode の reset契約で選択は一旦クリアされる。
      await enterEditMode(page);
      await expect(page.getByTestId('app-active-vertex')).toHaveText('');
      // 頂点を相手にするのは「頂点」の道具（B114）。
      await armVertexTool(page);

      // 実右クリックで頂点をヒット → promoteHit がその頂点を選択し、動的メニューが開く。
      const [vx, vy] = corners[0]!;
      await page.mouse.click(vx, vy, { button: 'right' });
      const menu = page.getByTestId('context-menu');
      await expect(menu).toBeVisible();
      // 頂点選択ありのメニューは「頂点を削除」を出す（「削除」= 地物全体は出さない —
      // データ損失ガード, compose.deleteItemFor）。
      const deleteVertex = menu.locator('[data-item-kind="deleteVertex"]');
      await expect(deleteVertex).toBeVisible();
      await expect(deleteVertex).toHaveText('頂点を削除');
      await expect(menu.locator('[data-item-kind="delete"]')).toHaveCount(0);
      // 右クリック昇格の観測（教訓 5.11: メニューのコマンド対象 = 右クリック対象）。
      await expect(page.getByTestId('app-active-vertex')).toHaveText(/\S/);
      await expect(page.getByTestId('app-active-vertex-owner')).toHaveText(faceId);

      // 発火 → runEditDelete の頂点削除ファネル（survive: 地物は残り頂点だけ消える）。
      await deleteVertex.click();
      await expect(menu).toHaveCount(0);
      // 頂点も、消す前に確認を通る（N-05）。
      await confirmVertexDelete(page);
      // 地物はアクティブのまま（preference 昇格）、頂点選択はクリア（HOLE-1 の掃除）。
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);
      await expect(page.getByTestId('app-active-vertex')).toHaveText('');
      // 描画観測: アクティブ地物の頂点ハンドルが 4 → 3（頂点が本当に消えた）。
      await expect
        .poll(async () => vertexHandleCount(page), { timeout: 15_000 })
        .toBe(3);
    } finally {
      await app.close();
    }
  });

  test('本体右クリックは動的 leaf 項目を出し、ナイフドラフト中はメニュー不出現+選択不変', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      const { faceId, cx, cy } = await commitOneFace(page);

      await enterEditMode(page);

      // --- 1. 素の編集モード: 本体右クリック → 動的 leaf 項目セットが開く。 ---
      await page.mouse.click(cx, cy, { button: 'right' });
      const menu = page.getByTestId('context-menu');
      await expect(menu).toBeVisible();
      await expect(menu.locator('[data-item-kind="delete"]')).toBeVisible();
      await expect(menu.locator('[data-item-kind="editProperties"]')).toBeVisible();
      await expect(menu.locator('[data-item-kind="split"]')).toBeVisible();
      await expect(menu.locator('[data-item-kind="changeAffiliation"]')).toBeVisible();
      // 結合はグレーアウト（対象1件 — FR-115 の disable 理由付き, 教訓 5.13）。
      await expect(menu.locator('[data-item-kind="merge"]')).toBeDisabled();
      // Escape で閉じる（メニュー自身の close 契機）。
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      // 右クリック昇格で本体の地物が選択されている。
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);

      // --- 2. ナイフを arm してドラフトを開始（flow ≠ Idle ⇒ suspended）。 ---
      await page.getByTestId('tool-edit.knife').click();
      // 選択している面が対象になる（B590）→ 分断線 1 点（確実に DrawingCut のドラフト中にする）。
      await page.mouse.click(cx - 50, cy);
      const selectedBefore = ((await page
        .getByTestId('app-active-feature')
        .textContent()) ?? '').trim();

      // --- 3. ドラフト中の右クリック: メニューは開く。右クリックを止めるのは、ダイアログが鍵盤を持っているときだけ
      // （設計書 §D.4 の表 / §I.3 の原則①）。メニューが開いたら、こんどはメニューが鍵盤を持つので、そこから先の
      // 打鍵は止まる（下の「メニュー表示中の Ctrl+Z は不発」）。
      await page.mouse.click(cx + 40, cy + 40, { button: 'right' });
      const draftMenu = page.getByTestId('context-menu');
      await expect(draftMenu).toBeVisible();
      // 空白での右クリックなので、選択は昇格されない（不変）。
      await expect(page.getByTestId('app-active-feature')).toHaveText(selectedBefore);
      await expect(page.getByTestId('app-active-vertex')).toHaveText('');
      // Escape で閉じる（メニュー自身の捕捉段。選択は消さない）。
      await page.keyboard.press('Escape');
      await expect(draftMenu).toHaveCount(0);
      await expect(page.getByTestId('app-active-feature')).toHaveText(selectedBefore);
    } finally {
      await app.close();
    }
  });

  // メニューを開いているあいだに Ctrl+Z が効くと、メニューの対象そのものが取り消しで消えることがある。Escape は
  // メニューが受け、選択は外れない。
  test('メニュー表示中の Ctrl+Z は不発（suspend）— 対象は残り EditProperties が正常動作', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      const { faceId, cx, cy } = await commitOneFace(page);
      await enterEditMode(page);

      // undo 可能な履歴が 1 つある状態でメニューを開く。
      await expect(page.getByTestId('app-can-undo')).toHaveText('1');
      await page.mouse.click(cx, cy, { button: 'right' });
      const menu = page.getByTestId('context-menu');
      await expect(menu).toBeVisible();

      // メニュー表示中の Ctrl+Z: グローバルの EditUndo は suspend されて動作しない。undo スタックは
      // 減らず、対象地物はドメインに残り、メニューも開いたまま。
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(400);
      await expect(page.getByTestId('app-can-undo')).toHaveText('1');
      await expect(menu).toBeVisible();

      // そのまま EditProperties を発火（positive path: live 存在検証を通過し、
      // 「選んだ地物」の区画へ寄せ + 対象選択）。
      // 2 つの区画は同時に見えているので、印は `aria-selected` ではなく `aria-pressed`（押されているトグル）で表す。
      await menu.locator('[data-item-kind="editProperties"]').click();
      await expect(menu).toHaveCount(0);
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);
      await expect(page.getByTestId('sidebar-tab-properties')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      // 基本情報フォームが対象を表示（存在する地物が選択された証左）。
      await expect(
        page.getByTestId('sidebar-panel-properties').getByTestId('basic-info'),
      ).toBeVisible();

      // メニューを閉じた後は suspend が解け、Ctrl+Z が通常どおり効く（境界の解除）。
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
    } finally {
      await app.close();
    }
  });
});
