// 重なりの解決のダイアログを使う検査の手順。

import { expect, type Locator, type Page } from '@playwright/test';

import { armAddAreaTool, drawFace, enterEditMode, type ScreenPoint } from './helpers';

/** 面を 1 つ描いて、その id を返す。 */
export async function face(page: Page, corners: readonly ScreenPoint[], name: string): Promise<string> {
  await armAddAreaTool(page);
  return drawFace(page, corners, { name });
}

/** 初回のガイドが出ていれば閉じる。 */
export async function closeGuideIfShown(page: Page): Promise<void> {
  const guide = page.getByTestId('conflict-guide');
  if (await guide.isVisible()) await page.getByTestId('conflict-guide-close').click();
  await expect(guide).toHaveCount(0);
}

/** 重なりの行で、残す面を名前で選ぶ（名前はテストで作成した面のデータであり、画面の文言ではない）。 */
export async function keepFace(row: Locator, name: string): Promise<void> {
  await row.getByRole('radio', { name: new RegExp(name) }).check();
}

/** 輪郭の道具を構え、(tx, ty) の面を対象にする。 */
export async function armRingOn(page: Page, tx: number, ty: number): Promise<void> {
  await enterEditMode(page);
  await page.getByTestId('tool-edit.ring').click();
  await expect(page.getByTestId('ring-edit-tool')).toBeVisible();
  await page.mouse.click(tx, ty);
  await expect(page.getByTestId('ring-edit-tool')).toHaveAttribute('data-flow', 'drafting');
}

/** 対象を選んだ輪郭の道具で、頂点を打って確定する。 */
export async function drawRingAndConfirm(page: Page, corners: readonly ScreenPoint[]): Promise<void> {
  for (const [x, y] of corners) await page.mouse.click(x, y);
  await expect(page.getByTestId('ring-edit-vertex-count')).toHaveText(String(corners.length));
  await page.getByTestId('ring-edit-confirm').click();
}
