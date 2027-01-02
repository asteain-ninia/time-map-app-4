// B592: 所属変更の確認画面で、何が起きるかの説明が確定ボタンのすぐ上から動かないことを実際のサイズで確かめる。
// 上位領域の一覧が出ていても、1366×768 と 800×600 のウィンドウではスクロールせずに説明を読み、
// 確定ボタンと一覧の行を押せる。jsdom は寸法を測れないので、CSS の宣言の検査（`src/ui/reparent/reparent-layout.test.tsx`）
// とは別に実際のウィンドウで測る。

import { expect, test, type Locator, type Page } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';

import {
  enterEditMode,
  jumpToYear,
  launchApp,
  loadProject,
  resizeWindow,
  boxOf,
  frontAtCenter,
  type EdgeBox,
} from './helpers';
import { writeProjectFile } from './fixtures/project-file';

/** 上位領域の一覧が 8 行の窓いっぱいになる数の地物。 */
const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'] as const;

function writeProject(): string {
  const histories = IDS.map((id, index) => {
    const face = leafTile(id, -150 + index * 24, -10, 20, 20);
    const feature = { ...face.feature, attributes: { ...face.feature.attributes, name: `国${id}` } };
    return history(id, [{ year: 1000, features: [feature], vertices: face.vertices }]);
  });
  return writeProjectFile('reparent-preview.gimoza', { histories });
}

/** 巻き取る器の中で、要素の全体が見えている範囲にあるか。 */
const wholeInside = (inner: EdgeBox, outer: EdgeBox): boolean =>
  inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5 &&
  inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5;

/** 説明欄自体にスクロールがなく、全行と確定ボタンの四辺が画面内にあることを確認する。 */
async function checkSummary(page: Page, dialog: Locator, preview: Locator): Promise<EdgeBox> {
  const confirm = dialog.getByTestId('reparent-options-confirm');
  // 試行処理が終わり、説明が揃ってから寸法を取得する（短い計算中の説明だけで通さない）。
  await expect(confirm).not.toHaveAttribute('aria-busy', 'true');
  await expect(confirm).toBeEnabled();
  const viewport = await page.evaluate(() => ({ top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth }));
  const frame = await boxOf(dialog);
  expect(wholeInside(frame, viewport)).toBe(true);
  for (const el of [dialog, preview]) {
    const scroll = await el.evaluate((node) => ({
      x: node.scrollLeft, y: node.scrollTop,
      overflowX: node.scrollWidth - node.clientWidth, overflowY: node.scrollHeight - node.clientHeight,
    }));
    expect(scroll.x).toBe(0);
    expect(scroll.y).toBe(0);
    expect(scroll.overflowX).toBeLessThanOrEqual(1);
    expect(scroll.overflowY).toBeLessThanOrEqual(1);
  }
  const summary = await boxOf(preview);
  expect(wholeInside(summary, frame)).toBe(true);
  const lines = preview.locator('li');
  expect(await lines.count()).toBeGreaterThan(0);
  for (const line of await lines.all()) {
    expect(wholeInside(await boxOf(line), summary)).toBe(true);
    expect(await frontAtCenter(line)).toBe(true);
  }
  const button = await boxOf(confirm);
  expect(wholeInside(button, frame)).toBe(true);
  expect(summary.bottom).toBeLessThanOrEqual(button.top + 0.5);
  expect(await frontAtCenter(confirm)).toBe(true);
  return summary;
}

async function openDialogWithList(page: Page): Promise<void> {
  await page.getByTestId('feature-list-item-a').click();
  await page.getByTestId('sidebar-tab-properties').click();
  await page.getByTestId('parent-pick').click();
  await expect(page.getByTestId('reparent-options-dialog')).toBeVisible();
  await page.getByTestId('reparent-parent-existing').click();
  await page.getByTestId('reparent-parent-existing-pick-item-c').click();
  await expect(page.getByTestId('reparent-options-confirm')).toBeEnabled();
}

test('B592: 1366×768 で上位領域の一覧が出ていても、説明は巻き取らずに読め、確定の列のすぐ上から動かない', async () => {
  const path = writeProject();
  const { app, page } = await launchApp();
  try {
    await resizeWindow(app, page, 1366, 768);
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1200);
    await enterEditMode(page);
    await openDialogWithList(page);

    const dialog = page.getByTestId('reparent-options-dialog');
    const body = page.getByTestId('reparent-options-body');
    const preview = page.getByTestId('reparent-preview');
    const footer = dialog.locator('.reparent-options-dialog__footer');

    // 説明の全行と確定ボタンは、画面全体・説明欄のどちらもスクロールせずに見えている。
    await expect(preview).toContainText('国c');
    const before = await checkSummary(page, dialog, preview);

    // 説明は確定の列のすぐ上にあり、重ならない。
    const foot = await boxOf(footer);
    expect(before.bottom).toBeLessThanOrEqual(foot.top + 0.5);
    expect(foot.top - before.bottom).toBeLessThanOrEqual(24);

    // 選ぶ部分が収まらない構成（新しい上位領域を別の上位領域の下に作成する）にして、選ぶ部分だけが
    // スクロールすることを確かめる。収まっていると、下の「巻き取っても動かない」は何も確かめない。
    await page.getByTestId('reparent-parent-create').click();
    await page.getByTestId('reparent-parent-create-name').fill('新しい国');
    await page.getByTestId('reparent-create-terminal-under').click();
    await expect(page.getByTestId('reparent-create-terminal-pick-item-c')).toBeVisible();
    expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    expect(await dialog.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    await expect(dialog.getByTestId('reparent-options-confirm')).not.toHaveAttribute('aria-busy', 'true');
    const fixedPreview = await boxOf(preview);
    const fixedFooter = await boxOf(footer);
    expect(wholeInside(fixedPreview, await boxOf(dialog))).toBe(true);
    expect(fixedPreview.bottom).toBeLessThanOrEqual(fixedFooter.top + 0.5);
    expect(await frontAtCenter(preview.locator('li').first())).toBe(true);

    // 選択部分をいちばん下までスクロールしても、説明と確定ボタンの領域は動かない。
    await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect(await boxOf(preview)).toEqual(fixedPreview);
    expect(await boxOf(footer)).toEqual(fixedFooter);
    expect(await frontAtCenter(preview.locator('li').first())).toBe(true);
  } finally {
    await app.close();
  }
});

test('B592: 800×600 でも、説明を巻き取らずに読め、確定と上位領域の一覧の行を押せる', async () => {
  const path = writeProject();
  const { app, page } = await launchApp();
  try {
    await resizeWindow(app, page, 800, 600);
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1200);
    await enterEditMode(page);
    await openDialogWithList(page);

    const dialog = page.getByTestId('reparent-options-dialog');
    const body = page.getByTestId('reparent-options-body');
    const preview = page.getByTestId('reparent-preview');

    // 説明の最初の行だけでなく、全行と確定ボタンの全体が見えている。
    await expect(preview).toContainText('国c');
    const before = await checkSummary(page, dialog, preview);
    const confirm = dialog.getByTestId('reparent-options-confirm');
    const buttonBefore = await boxOf(confirm);

    // この大きさでは選択部分が収まりきらず、選択部分だけがスクロール可能になっている。
    expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    // 選ぶ部分には、一覧の行を押せる高さが残っている。
    const bodyBox = await boxOf(body);
    expect(bodyBox.bottom - bodyBox.top).toBeGreaterThanOrEqual(84);
    const row = page.getByTestId('reparent-parent-existing-pick-item-d');
    await row.scrollIntoViewIfNeeded();
    expect(await frontAtCenter(row)).toBe(true);
    expect(await checkSummary(page, dialog, preview)).toEqual(before);
    expect(await boxOf(confirm)).toEqual(buttonBefore);
    await row.click();
    await expect(preview).toContainText('国d');
    await checkSummary(page, dialog, preview);

    await page.getByTestId('reparent-options-cancel').click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await app.close();
  }
});
