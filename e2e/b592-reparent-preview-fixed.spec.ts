// B592: 所属変更の確認画面で、何が起きるかの説明が確定ボタンのすぐ上から動かないことを実際のサイズで確かめる。
// 上位領域の一覧が出ていても、1366×768 のウィンドウではスクロールせずに説明を読める。800×600 でも確定ボタンと
// 一覧の行を押せる。jsdom は寸法を測れないので、CSS の宣言の検査（`src/ui/reparent/reparent-layout.test.tsx`）
// とは別に実際のウィンドウで測る。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';

import { enterEditMode, jumpToYear, launchApp, loadProject } from './helpers';

/** 上位領域の一覧が 8 行の窓いっぱいになる数の地物。 */
const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'] as const;

function writeProject(): string {
  const path = test.info().outputPath('reparent-preview.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  const histories = IDS.map((id, index) => {
    const face = leafTile(id, -150 + index * 24, -10, 20, 20);
    const feature = { ...face.feature, attributes: { ...face.feature.attributes, name: `国${id}` } };
    return history(id, [{ year: 1000, features: [feature], vertices: face.vertices }]);
  });
  writeFileSync(
    path,
    buildTmap({
      manifest: serialize({ ...buildEmptyProject(), histories }),
      baseMapImage: new Uint8Array(),
    }),
  );
  return path;
}

async function resizeTo(app: ElectronApplication, page: Page, width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await expect
    .poll(() =>
      page.evaluate(
        // 画面の倍率によっては、丸めで 1px ずれる（1366 を頼んで 1367 になる）。
        (size) => Math.max(Math.abs(window.innerWidth - size.width), Math.abs(window.innerHeight - size.height)),
        { width, height },
      ),
    )
    .toBeLessThanOrEqual(1);
  await page.waitForTimeout(250);
}

interface Box {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

const boxOf = (locator: Locator): Promise<Box> =>
  locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  });

/** 要素の中央で、いちばん手前にあるのがその要素（かその中身）か。 */
const frontAtCenter = (locator: Locator): Promise<boolean> =>
  locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && (hit === el || el.contains(hit));
  });

/** 巻き取る器の中で、要素の全体が見えている範囲にあるか。 */
const wholeInside = (inner: Box, outer: Box): boolean =>
  inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;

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
    await resizeTo(app, page, 1366, 768);
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1200);
    await enterEditMode(page);
    await openDialogWithList(page);

    const dialog = page.getByTestId('reparent-options-dialog');
    const body = page.getByTestId('reparent-options-body');
    const preview = page.getByTestId('reparent-preview');
    const footer = dialog.locator('.reparent-options-dialog__footer');

    // 画面の全体も、説明の中も、巻き取りになっていない。
    expect(await dialog.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    expect(await preview.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    expect(await dialog.evaluate((el) => el.scrollTop)).toBe(0);

    // 説明は窓と画面の中にあり、最初の行も最後の行も手前に見えている。
    const before = await boxOf(preview);
    expect(wholeInside(before, await boxOf(dialog))).toBe(true);
    expect(before.bottom).toBeLessThanOrEqual(768);
    await expect(preview).toContainText('国c');
    expect(await frontAtCenter(preview.locator('li').first())).toBe(true);
    expect(await frontAtCenter(preview.locator('li').last())).toBe(true);

    // 説明は確定の列のすぐ上にあり、重ならない。
    const foot = await boxOf(footer);
    expect(before.bottom).toBeLessThanOrEqual(foot.top + 0.5);
    expect(foot.top - before.bottom).toBeLessThanOrEqual(24);
    expect(await frontAtCenter(page.getByTestId('reparent-options-confirm'))).toBe(true);

    // 選ぶ部分が収まらない構成（新しい上位領域を別の上位領域の下に作成する）にして、選ぶ部分だけが
    // スクロールすることを確かめる。収まっていると、下の「巻き取っても動かない」は何も確かめない。
    await page.getByTestId('reparent-parent-create').click();
    await page.getByTestId('reparent-parent-create-name').fill('新しい国');
    await page.getByTestId('reparent-create-terminal-under').click();
    await expect(page.getByTestId('reparent-create-terminal-pick-item-c')).toBeVisible();
    expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    expect(await dialog.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    const fixedPreview = await boxOf(preview);
    const fixedFooter = await boxOf(footer);
    expect(wholeInside(fixedPreview, await boxOf(dialog))).toBe(true);
    expect(fixedPreview.bottom).toBeLessThanOrEqual(fixedFooter.top + 0.5);
    expect(await frontAtCenter(preview.locator('li').first())).toBe(true);

    // 選ぶ部分をいちばん下まで巻き取っても、説明と確定の列は動かない。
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

test('B592: 800×600 でも、説明の最初の行が見え、確定と上位領域の一覧の行を押せる', async () => {
  const path = writeProject();
  const { app, page } = await launchApp();
  try {
    await resizeTo(app, page, 800, 600);
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1200);
    await enterEditMode(page);
    await openDialogWithList(page);

    const dialog = page.getByTestId('reparent-options-dialog');
    const body = page.getByTestId('reparent-options-body');
    const preview = page.getByTestId('reparent-preview');

    // 画面は窓の中に収まり、説明と確定は巻き取らずに見えている。
    const frame = await boxOf(dialog);
    expect(frame.top).toBeGreaterThanOrEqual(0);
    expect(frame.bottom).toBeLessThanOrEqual(600);
    expect(await dialog.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    expect(wholeInside(await boxOf(preview), frame)).toBe(true);
    expect(await frontAtCenter(preview.locator('li').first())).toBe(true);
    expect(await frontAtCenter(page.getByTestId('reparent-options-confirm'))).toBe(true);

    // この大きさでは選ぶ部分が入り切らず、選ぶ部分だけが巻き取りになっている。
    expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    // 選ぶ部分には、一覧の行を押せる高さが残っている。
    const bodyBox = await boxOf(body);
    expect(bodyBox.bottom - bodyBox.top).toBeGreaterThanOrEqual(84);
    const row = page.getByTestId('reparent-parent-existing-pick-item-d');
    await row.scrollIntoViewIfNeeded();
    expect(await frontAtCenter(row)).toBe(true);
    await row.click();
    await expect(preview).toContainText('国d');
    await expect(page.getByTestId('reparent-options-confirm')).toBeEnabled();
    expect(await frontAtCenter(page.getByTestId('reparent-options-confirm'))).toBe(true);

    await page.getByTestId('reparent-options-cancel').click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await app.close();
  }
});
