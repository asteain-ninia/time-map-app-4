// 2 回目のバグ調査（2026-11-08）の 1-2・1-3: 重なり解決ダイアログのフォーカスと、高さの低い
// ウィンドウでの下端のボタン。1-2: 初回表示時に開いている「使い方」を閉じると、フォーカスが
// ダイアログの外（body）に落ちて Esc が効かない。1-3: 800×600 で［適用］［キャンセル］がウィンドウの
// 下にはみ出す（所属変更のダイアログは下端に固定されている）。重なりの作り方は inc8e-conflict.spec.ts
// と同じ（横長と縦長の長方形を十字に重ねる）。

import { test, expect, type Page } from '@playwright/test';

import {
  addInputLayerBox,
  armAddAreaTool,
  drawFace,
  jumpToYear,
  launchApp,
  type ScreenPoint,
} from './helpers';

function rect(cx: number, cy: number, hw: number, hh: number): readonly ScreenPoint[] {
  return [
    [cx - hw, cy - hh],
    [cx + hw, cy - hh],
    [cx + hw, cy + hh],
    [cx - hw, cy + hh],
  ];
}

async function openConflict(page: Page): Promise<void> {
  await jumpToYear(page, 1200);
  await armAddAreaTool(page);
  const b = await addInputLayerBox(page);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  await drawFace(page, rect(cx, cy, 150, 40), { name: 'アルラーク国' });
  await armAddAreaTool(page);
  await drawFace(page, rect(cx, cy, 40, 140), { name: 'バアカ', waitForSelection: false });
  await expect(page.getByTestId('conflict-dialog')).toBeVisible();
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
        await openConflict(page);
        await expect(page.getByTestId('conflict-guide')).toBeVisible();
        for (const id of ['conflict-apply', 'conflict-cancel']) {
          const box = await page.getByTestId(id).boundingBox();
          expect(box, id).not.toBeNull();
          expect(box!.y + box!.height, `${id} の下端`).toBeLessThanOrEqual(size.height);
          expect(box!.y, `${id} の上端`).toBeGreaterThanOrEqual(0);
        }
        // 見えているだけでなく、実際にその位置で押せる。
        const apply = await page.getByTestId('conflict-cancel').boundingBox();
        const hit = await page.evaluate(
          ([x, y]) => (document.elementFromPoint(x!, y!) as HTMLElement | null)?.closest('[data-testid]')?.getAttribute('data-testid') ?? '',
          [apply!.x + apply!.width / 2, apply!.y + apply!.height / 2],
        );
        expect(hit).toBe('conflict-cancel');
      } finally {
        await app.close();
      }
    });
  }
});
