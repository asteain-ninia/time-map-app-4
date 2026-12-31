// 右サイドバーで編集した作業メモが、詳細パネルに入力したまま（書式を解釈せずに）表示され、取り消しとやり直しが
// 1 手で効くことを確かめる。

import { test, expect } from '@playwright/test';

import { PROPERTY_STRINGS } from '../src/ui/property/messages';

import { commitOneFace, launchApp, openPropertySection } from './helpers';

test.describe('fr98 — 作業メモの編集（サイドバー編集面 + フローティング閲覧面）', () => {
  test('編集→保存→詳細パネルに反映→undo で戻る→redo で再適用', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();

      // Commit ONE face; the property panel resolves it (edit mode via add commit).
      await commitOneFace(page);
      const faceId = ((await page.getByTestId('app-active-feature').textContent()) ?? '').trim();
      expect(faceId.length).toBeGreaterThan(0);

      // --- 編集→保存 (sidebar 編集面). ---
      const section = page.getByTestId('detail-document-section');
      await expect(section).toBeVisible();
      // 節は初期は折りたたみ（増分 2 の手直し D2 / 設計書 §C.6）。開いてから中を見る。
      await openPropertySection(page, 'detail-document-section');
      // 編集できるときは、初めから入力欄が出る（プレーンテキスト）。
      const textarea = section.getByTestId('detail-doc-textarea');
      await expect(textarea).toBeVisible();
      await textarea.fill('**重要**な城の記録');
      // 参照名（外の資料を指す名前 1 件）も同じ保存列で一緒に確定する（FR-98）。
      await page
        .getByTestId('basic-info')
        .getByLabel(PROPERTY_STRINGS.referenceNameLabel)
        .fill('出界百科: 城');
      // セクションに専用の保存ボタンは無く、下端の保存列へ案内する（N-46）。
      await expect(section.getByTestId('detail-doc-save')).toHaveCount(0);
      await expect(section.getByTestId('detail-doc-save-hint')).toBeVisible();
      await page.getByTestId('save-button').click();
      // Honest-failure discipline: a save error would surface a message; none here.
      await expect(page.getByTestId('save-message')).toHaveCount(0);

      // --- The floating 詳細パネル (view-only) shows the LIVE committed memo as typed. ---
      await page.getByTestId('open-detail-button').click();
      const panel = page.getByTestId(`detail-panel-${faceId}`);
      await expect(panel).toBeVisible();
      const panelMemo = panel.getByTestId('detail-panel-memo');
      await expect(panelMemo).toHaveText('**重要**な城の記録');
      await expect(panelMemo.locator('strong')).toHaveCount(0);
      const panelRef = panel.getByTestId('detail-panel-reference-name');
      await expect(panelRef).toHaveText('出界百科: 城');

      // 追加のツールを選んだままだと全体のショートカットが止まり、Ctrl+Z が届かないので、「選択」へ戻す。詳細パネルは
      // 選択に依らないので残る。
      await page.getByTestId('tool-edit.select').click();

      // --- Ctrl+Z: ONE undo unit — the committed memo reverts to absent. ---
      await page.keyboard.press('Control+z');
      await expect(panelMemo).toHaveCount(0);
      await expect(panel.getByTestId('detail-panel-memo-empty')).toBeVisible();
      await expect(panelRef).toHaveText(PROPERTY_STRINGS.referenceNameNone);

      // --- Ctrl+Y: redo replays the SAME memo (教訓 5.23 対称). ---
      await page.keyboard.press('Control+y');
      await expect(panelMemo).toHaveText('**重要**な城の記録');
      await expect(panelRef).toHaveText('出界百科: 城');
    } finally {
      await app.close();
    }
  });
});
