// B401・B405: 点を打っている局面で、関係の無い欄（一覧の絞り込み）に焦点が
// あるときの打鍵の行き先を実経路で固定する。
// - B401: 欄の中の Escape は道具が受けない（描きかけが残り、確認も出ない）。
// - B405: 道具が戻す点を持っている間、編集メニューの「元に戻す」もその点を戻す。
//   打ちかけの無い欄でも Ctrl+Z・Ctrl+Y は
//   大域の取り消し・やり直しへ通らない（点も欄の取り消しも動かない）。
//   戻す点が無い間は Ctrl+Z が大域へ譲る（B64）。
// 判定そのものは単体（AddToolController.test / useShortcuts.test）で閉じており、
// ここでは焦点の実移動と配線を通して同じ結果になるかだけを見る。

import { expect, test, type Page } from '@playwright/test';

import { armAddAreaTool, commitOneFace, launchApp, placeVertices } from './helpers';

/** 面を 1 つ確定（大域の取り消しの相手）し、追加の道具で 2 点打った状態にする。 */
async function drawingTwoVertices(page: Page): Promise<void> {
  const first = await commitOneFace(page);
  await armAddAreaTool(page);
  await placeVertices(page, [
    [first.cx - 20, first.cy - 20],
    [first.cx + 20, first.cy - 20],
  ]);
  await expect(page.getByTestId('add-vertex-count')).toHaveText('2');
  await expect(page.getByTestId('app-can-undo')).toHaveText('1');
  await expect(page.getByTestId('app-can-redo')).toHaveText('0');
}

test.describe('B401・B405 — 欄に焦点がある間の道具の打鍵', () => {
  test('B401: 絞り込みの欄の中の Escape で描きかけが消えず、確認も出ない', async () => {
    const { app, page } = await launchApp();
    try {
      await drawingTwoVertices(page);
      const filter = page.getByTestId('unified-list-filter');
      await filter.click();
      await expect(filter).toBeFocused();

      // 打ちかけの無い欄での Escape。
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('2');
      await expect(page.getByTestId('draft-discard-confirm')).toHaveCount(0);

      // 打ちかけのある欄でも同じ（欄の Escape であって、捨てる打鍵ではない）。
      await filter.click();
      await page.keyboard.type('x');
      await expect(filter).toHaveValue('x');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('2');
      await expect(page.getByTestId('draft-discard-confirm')).toHaveCount(0);
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
    } finally {
      await app.close();
    }
  });

  test('B405: 点がある間、打ちかけの無い欄の Ctrl+Z・Ctrl+Y は大域へ通らない', async () => {
    const { app, page } = await launchApp();
    try {
      await drawingTwoVertices(page);
      // 年の欄は未確定の入力が無いと data-pristine が付き、通常は Ctrl+Z をグローバルへ通す緩和の
      // 対象になる。ここで止まることが B405 の本題。
      const filter = page.getByTestId('rail-year').locator('input');
      await filter.click();
      await expect(filter).toBeFocused();
      await expect(filter).toHaveAttribute('data-pristine', 'true');

      await page.keyboard.press('Control+z');
      // 大域の取り消しは起きず、点も欄の取り消しでは戻らない。
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('2');

      await page.keyboard.press('Control+y');
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('2');

      // 欄から焦点を外せば、Ctrl+Z は道具の点を 1 つ戻す（大域ではない）。
      await filter.blur();
      await expect(page.getByTestId('app-focus-owner')).toHaveText('tool-drawing');
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('1');
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
    } finally {
      await app.close();
    }
  });

  test('B405/B64: 戻す点が無い間は、欄の中の Ctrl+Z が大域へ譲る', async () => {
    const { app, page } = await launchApp();
    try {
      // 追加ツールは点が無くても止める側（useKeyboardOwnership の注記）なので、グローバルへ譲る
      // ケースは分割ツールが対象だけを選択している状態で確認する。
      await commitOneFace(page);
      await page.getByTestId('tool-edit.knife').click();
      await expect(page.getByTestId('knife-tool')).toHaveAttribute('data-flow', 'drawing-cut');
      await expect(page.getByTestId('knife-point-count')).toHaveText('0');
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');

      const filter = page.getByTestId('rail-year').locator('input');
      await filter.click();
      await expect(filter).toBeFocused();
      await expect(filter).toHaveAttribute('data-pristine', 'true');

      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('app-can-redo')).toHaveText('1');
    } finally {
      await app.close();
    }
  });
  test('B405: 点を打っている間の編集メニューの「元に戻す」は、点だけを戻す', async () => {
    const { app, page } = await launchApp();
    try {
      await drawingTwoVertices(page);
      await page.getByTestId('menu-edit').click();
      await page.getByTestId('menu-items-edit').locator('[data-command="edit.undo"]').click();
      await expect(page.getByTestId('add-vertex-count')).toHaveText('1');
      // 確定済みの面は取り消されていない。
      await expect(page.getByTestId('app-can-undo')).toHaveText('1');
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
    } finally {
      await app.close();
    }
  });

  test('B403: 「表示 ▾」の板を開いている間の Ctrl+Z・Enter は道具に届かない', async () => {
    const { app, page } = await launchApp();
    try {
      await drawingTwoVertices(page);
      await page.getByTestId('option-display-button').click();
      await expect(page.getByTestId('option-display-button')).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('2');
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
      // Escape は板だけを閉じ、描きかけは残る。次の Ctrl+Z で点が戻る。
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('option-display-button')).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      await expect(page.getByTestId('add-vertex-count')).toHaveText('2');
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('add-vertex-count')).toHaveText('1');
    } finally {
      await app.close();
    }
  });

});
