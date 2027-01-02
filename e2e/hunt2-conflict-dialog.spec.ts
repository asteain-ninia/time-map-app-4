// 重なり解決ダイアログのフォーカスと、高さの低いウィンドウでの下端のボタン。1-2: 初回表示時に
// 開いている「使い方」を閉じると、フォーカスがダイアログの外（body）に落ちて Esc が効かない。1-3: 800
// ×600 で［適用］［キャンセル］がウィンドウの下にはみ出す（所属変更のダイアログは下端に
// 固定されている）。重なりの作り方は inc8e-conflict.spec.ts と同じ（横長と縦長の長方形を十字に
// 重ねる）。

import { test, expect, type Page } from '@playwright/test';

import { keepFace } from './conflict-steps';
import { addInputLayerBox, armAddAreaTool, drawFace, jumpToYear, launchApp, rectCorners } from './helpers';

const KEEP_NAME = 'アルラーク国';

async function openConflict(page: Page): Promise<string> {
  await jumpToYear(page, 1200);
  await armAddAreaTool(page);
  const b = await addInputLayerBox(page);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const keptId = await drawFace(page, rectCorners(cx, cy, 150, 40), { name: KEEP_NAME });
  await armAddAreaTool(page);
  await drawFace(page, rectCorners(cx, cy, 40, 140), { name: 'バアカ', waitForSelection: false });
  await expect(page.getByTestId('conflict-dialog')).toBeVisible();
  return keptId;
}

/**
 * フォーカスは、押したボタンが消えた後に少し遅れて戻る（`useKeepFocusInModal`）。1 回だけ確認するのではなく、戻るのを
 * 待って確かめる。
 */
async function focusIsInDialog(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="conflict-dialog"]');
    return dlg !== null && dlg.contains(document.activeElement);
  });
}

test.describe('重なりの板（バグ狩り 2026-11-08 の 2 回目 1-2・1-3）', () => {
  test('使い方を閉じても焦点は板の中に残り、Esc で板が閉じる（1-2）', async () => {
    const { app, page } = await launchApp();
    try {
      await openConflict(page);
      await expect(page.getByTestId('conflict-guide')).toBeVisible();
      await page.getByTestId('conflict-guide-close').click();
      await expect(page.getByTestId('conflict-guide')).toHaveCount(0);
      await expect.poll(() => focusIsInDialog(page)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test('「使い方を表示」で開き直しても、焦点は板の中に残る（1-2）', async () => {
    const { app, page } = await launchApp();
    try {
      await openConflict(page);
      await page.getByTestId('conflict-guide-close').click();
      await page.getByTestId('conflict-guide-reshow').click();
      await expect(page.getByTestId('conflict-guide')).toBeVisible();
      await expect.poll(() => focusIsInDialog(page)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  for (const size of [
    { width: 800, height: 600 },
    { width: 1280, height: 800 },
  ]) {
    test(`${size.width}×${size.height} で［適用］［キャンセル］は窓の中に見える（使い方が開いていても）（1-3）`, async () => {
      const { app, page } = await launchApp();
      try {
        await page.setViewportSize(size);
        const keptId = await openConflict(page);
        await expect(page.getByTestId('conflict-guide')).toBeVisible();
        const dialog = page.getByTestId('conflict-dialog');
        const apply = dialog.getByTestId('conflict-apply');
        const checkBounds = async (id: string): Promise<{ x: number; y: number; width: number; height: number }> => {
          const button = dialog.getByTestId(id);
          await expect(button).toBeVisible();
          const box = await button.boundingBox();
          expect(box, id).not.toBeNull();
          expect(box!.y + box!.height, `${id} の下端`).toBeLessThanOrEqual(size.height);
          expect(box!.y, `${id} の上端`).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width, `${id} の右端`).toBeLessThanOrEqual(size.width);
          expect(box!.x, `${id} の左端`).toBeGreaterThanOrEqual(0);
          return box!;
        };
        const checkHit = async (id: string): Promise<void> => {
          await expect(dialog.getByTestId(id)).toBeEnabled();
          const box = await checkBounds(id);
          const hit = await page.evaluate(
            ([x, y]) => (document.elementFromPoint(x!, y!) as HTMLElement | null)?.closest('[data-testid]')?.getAttribute('data-testid') ?? '',
            [box.x + box.width / 2, box.y + box.height / 2],
          );
          expect(hit, id).toBe(id);
        };
        await checkBounds('conflict-apply');
        await expect(apply).toBeDisabled();
        await checkHit('conflict-cancel');

        // 残す側を決めれば適用も押せる。両方の中心で、実際にボタンまで押下が届くかを見る。
        const rows = dialog.getByTestId('conflict-rows');
        await keepFace(rows, KEEP_NAME);
        await expect(rows.getByTestId(new RegExp('^policy-.*-' + keptId + '$'))).toBeChecked();
        await expect(page.getByTestId('conflict-guide')).toBeVisible();
        await checkHit('conflict-apply');
        await checkHit('conflict-cancel');
      } finally {
        await app.close();
      }
    });
  }
});
