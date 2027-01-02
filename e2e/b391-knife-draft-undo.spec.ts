import { expect, test } from '@playwright/test';

import { STATUS_STRINGS } from '../src/ui/shell/strings';

import { besideSquareX, commitOneFace, commitSquareFace, DEFAULT_FACE_HALF, launchApp, armToolUnselected } from './helpers';
import { undoWhenTextAppears } from './draft-undo-steps';

test('分割: 点が画面に出た直後の Ctrl+Z でも、地物の履歴は戻さない（B391）', async () => {
  const { page, app } = await launchApp();
  try {
    const first = await commitOneFace(page);
    await commitSquareFace(page, besideSquareX(first.cx, DEFAULT_FACE_HALF, 60), first.cy, 60);
    await page.getByTestId('tool-edit.select').click();
    const redo = page.getByTestId('app-can-redo');
    const owner = page.getByTestId('app-focus-owner');
    const tool = page.getByTestId('knife-tool');
    const count = page.getByTestId('knife-point-count');

    await expect(redo).toHaveText('0');
    await armToolUnselected(page, 'edit.knife');
    await page.mouse.click(first.cx, first.cy);
    const held = (await tool.getAttribute('data-flow')) ?? '';
    await expect(owner).toHaveText('tool-drawing');
    await expect(page.getByTestId('statusbar-undo')).toContainText(STATUS_STRINGS.undoAvailablePrefix);
    await expect(count).toHaveText('0');

    // 点が反映された DOM 更新を確認した直後に押す。描画後にホストへ通知すると全体にも届く。
    await undoWhenTextAppears(count, '1');
    await page.mouse.click(first.cx - 20, first.cy - 20);
    await expect(count).toHaveAttribute('data-accepted-point', '1');
    await expect(count).toHaveText('0');
    expect(await redo.textContent()).toBe('0');
    await expect(tool).toHaveAttribute('data-flow', held);
    await expect(owner).toHaveText('tool-drawing');

    // 点が無いときは対象を保ったまま全体へ届く。ツールを離れた後も全体へ届く。
    await page.keyboard.press('Control+z');
    await expect(redo).toHaveText('1');
    await expect(tool).toHaveAttribute('data-flow', held);
    await page.keyboard.press('Control+y');
    await expect(redo).toHaveText('0');
    await page.getByTestId('tool-edit.select').click();
    await page.keyboard.press('Control+z');
    await expect(redo).toHaveText('1');
  } finally {
    await app.close();
  }
});
