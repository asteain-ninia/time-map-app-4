// 取り消し（Ctrl+Z）でドメインが戻ったら、素性欄も戻る。
//
// 素性欄の部品（`BasicInfoForm`）が正しくても、1 つ上の `PropertyPanel` がドメインの差し替えに気づかなければ、部品には
// 編集前の姿が渡り続ける。部品のテストは緑のままなので、実アプリで押す（開発ガイド §5.49）。
//
// 症状: 名前を変えて保存 → Ctrl+Z → 一覧の行は元の名前に戻るのに、素性欄の名前欄は変更後のまま残り、そこで「保存」を
// 押すと、取り消したはずの名前が復活する。

import { test, expect } from '@playwright/test';

import { commitOneFace, enterEditMode, launchApp, openPropertySection } from './helpers';

const ORIGINAL = '同期テスト国';
const RENAMED = '同期テスト国ZZZ';

test.describe('A9 — 取り消しで素性欄がドメインへ追従する', () => {
  test('改名→保存→Ctrl+Z で名前欄が戻り、もう一度保存しても取り消した名前は復活しない', async () => {
    const { app, page } = await launchApp();
    try {
      const { faceId, cx, cy } = await commitOneFace(page);
      const activeFeature = page.getByTestId('app-active-feature');

      await enterEditMode(page);
      await page.mouse.click(cx, cy);
      await expect(activeFeature).toHaveText(faceId);

      // 属性の編集は歴史の錨に対して行う（FR-59）ので、歴史の錨を 1 つ選択しておく。このセクションは初期状態で
      // 折りたたまれているので、開いてから操作する。
      await openPropertySection(page, 'anchor-section');
      await page.locator('[data-testid^="anchor-row-"]').first().click();

      const nameInput = page.getByTestId('basic-info').getByLabel('名前');
      await expect(nameInput).toBeEnabled();

      // --- 1 回目: 元の名前を入れて確定（これが取り消しの戻り先になる） --------
      await nameInput.fill(ORIGINAL);
      await page.getByTestId('save-button').click();
      await expect(page.getByTestId('save-message')).toHaveCount(0);
      await expect(nameInput).toHaveValue(ORIGINAL);

      // --- 2 回目: 改名して確定 ---------------------------------------------
      await nameInput.fill(RENAMED);
      await page.getByTestId('save-button').click();
      await expect(page.getByTestId('save-message')).toHaveCount(0);
      await expect(nameInput).toHaveValue(RENAMED);

      // --- 取り消し ----------------------------------------------------------
      // 名前欄にフォーカスが残っていると Ctrl+Z が入力欄の取り消しに食われるので、
      // 地図側へフォーカスを移してから押す（実利用でも同じ）。
      await page.mouse.click(cx, cy);
      await expect(activeFeature).toHaveText(faceId);
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('statusbar-result')).toContainText('元に戻しました');

      // 台帳（一覧）は戻っている。
      await page.getByTestId('sidebar-tab-list').click();
      await expect(page.getByTestId(`feature-list-item-${faceId}`)).toContainText(ORIGINAL);

      // 素性欄も戻っている。
      await page.getByTestId('sidebar-tab-properties').click();
      const nameAfterUndo = page.getByTestId('basic-info').getByLabel('名前');
      await expect(nameAfterUndo).toHaveValue(ORIGINAL);

      // 取り消した名前は復活しない。下書きが戻っているので値は変わっておらず、保存は押せない。
      await expect(page.getByTestId('save-button')).toBeDisabled();
      await expect(page.getByTestId('save-no-change-note')).toContainText('値が変更されていません');
      await expect(page.getByTestId('save-message')).toHaveCount(0);
      await expect(nameAfterUndo).toHaveValue(ORIGINAL);

      await page.getByTestId('sidebar-tab-list').click();
      await expect(page.getByTestId(`feature-list-item-${faceId}`)).toContainText(ORIGINAL);
      await expect(page.getByTestId(`feature-list-item-${faceId}`)).not.toContainText(RENAMED);
    } finally {
      await app.close();
    }
  });
});

test.describe('D1 — 状態行の操作名は確定経路ごとに違う', () => {
  test('面を追加した手順を取り消すと「地物の追加」が操作名として出る', async () => {
    // 操作の種類が全部 'edit' になると、追加も分割も穴あけも結合も所属変更も、全部「素性の変更」と表示される。
    //
    // 面を 1 つ描く手順は複数のコマンドを積む（面の確定と、フォームに入れた素性）ので、
    // 最後の 1 件だけを見ても経路の違いは分からない。**取り消しながら操作名を集めて**、
    // その中に「地物の追加」が現れることを見る。ここが 'edit' に戻ると集合に現れない。
    const { app, page } = await launchApp();
    try {
      await commitOneFace(page);
      await enterEditMode(page);

      const result = page.getByTestId('statusbar-result');
      const seen: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        if ((await page.getByTestId('app-can-undo').textContent()) === '0') break;
        await page.keyboard.press('Control+z');
        await expect(result).toContainText('元に戻しました');
        seen.push(((await result.textContent()) ?? '').trim());
      }

      expect(seen.join(' / ')).toContain('地物の追加');
    } finally {
      await app.close();
    }
  });
});
