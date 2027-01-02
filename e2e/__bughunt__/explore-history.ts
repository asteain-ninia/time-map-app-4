import { expect, type Page } from '@playwright/test';

import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from '../../src/ui/shell/command-result-strings';
import { STATUS_STRINGS } from '../../src/ui/shell/strings';
import { leafReport, leaveViewMode, type RecordFinding } from '../helpers';

export { COMMAND_LABEL_TEXT };

/** Undo/Redo は読むだけでは拒否される。診断を開く台本の後にも必ず構え直す。 */
async function selectForHistory(page: Page): Promise<void> {
  await leaveViewMode(page);
  const select = page.getByTestId('tool-edit.select');
  if ((await select.getAttribute('aria-pressed')) !== 'true') await select.click();
  await expect(select).toHaveAttribute('aria-pressed', 'true');
}

/** 消去した古い結果ではなく、この打鍵の結果を読む。 */
async function clearResult(page: Page): Promise<void> {
  const dismiss = page.getByTestId('statusbar-result-dismiss');
  if (await dismiss.isVisible()) await dismiss.click();
}

export async function currentUndoFrame(page: Page): Promise<string> {
  const title = (await page.getByTestId('statusbar-undo').getAttribute('title')) ?? '';
  expect(title.startsWith(STATUS_STRINGS.undoAvailablePrefix)).toBe(true);
  expect(title.endsWith(STATUS_STRINGS.undoShortcutSuffix)).toBe(true);
  const label = title.slice(STATUS_STRINGS.undoAvailablePrefix.length, -STATUS_STRINGS.undoShortcutSuffix.length);
  expect(label).not.toBe('');
  return label;
}

/** 戻すべき操作の種類まで照合する。件数だけ同じ別の操作を戻しても通さない。 */
export async function stepExplorationHistory(page: Page, action: 'undo' | 'redo', label: string): Promise<string> {
  await selectForHistory(page);
  await expect(page.getByTestId(action === 'undo' ? 'app-can-undo' : 'app-can-redo')).toHaveText('1');
  const frame = action === 'undo' ? await currentUndoFrame(page) : label;
  expect(frame).toContain(label);
  await clearResult(page);
  await page.keyboard.press(action === 'undo' ? 'Control+z' : 'Control+y');
  const prefix = action === 'undo' ? RESULT_STRINGS.undone('') : RESULT_STRINGS.redone('');
  await expect.poll(async () => {
    const result = (await page.getByTestId('statusbar-result').textContent()) ?? '';
    return action === 'undo' ? result.includes(RESULT_STRINGS.undone(frame)) : result.includes(prefix) && result.includes(frame);
  }, { message: `${action} of ${label} must execute` }).toBe(true);
  return frame;
}

/** 保存ボタンを押しただけでは分割の完了とみなさない。新しい名前の分割片を記録から読み取る。 */
export async function saveExplorationSplit(page: Page, name: string, record: RecordFinding): Promise<boolean> {
  const form = page.getByTestId('add-property-form');
  await expect(form).toBeVisible();
  expect((await leafReport(page, { names: [name] })).entries).toHaveLength(0);
  await page.getByTestId('add-name').fill(name);
  await clearResult(page);
  await page.getByTestId('add-save').click();
  // U13 が終わるまで待つ。操作の拒否時にも入力フォームは無くなりうる。
  const tool = page.getByTestId('knife-tool');
  await expect(tool).toHaveAttribute('data-flow', /^(selecting-target|conflict-paused|rejected)$/, { timeout: 60_000 });
  const phase = await tool.getAttribute('data-flow');
  if (phase === 'conflict-paused') {
    record('knife-conflict-after-split', `split "${name}" paused on conflict modal (not committed)`);
    await page.getByTestId('conflict-cancel').click();
    expect((await leafReport(page, { names: [name] })).entries).toHaveLength(0);
    return false;
  }
  if (phase === 'rejected') {
    record('knife-save-rejected', `split "${name}": ${(await page.getByTestId('knife-rejected').textContent()) ?? ''}`);
    await page.getByTestId('knife-cancel').click();
    expect((await leafReport(page, { names: [name] })).entries).toHaveLength(0);
    return false;
  }
  await expect(form).toHaveCount(0);
  await expect.poll(async () => (await leafReport(page, { names: [name] })).entries.length).toBe(1);
  await expect(page.getByTestId('statusbar-undo')).toHaveAttribute('title', new RegExp(COMMAND_LABEL_TEXT.split));
  return true;
}

/** 選択後の試し計算が終わるまで待つ。古い「出たら即押す、無効なら取り消す」処理は使わない。 */
export async function commitExplorationReparent(page: Page, record: RecordFinding): Promise<boolean> {
  // 背景が操作できる間に古い結果を消す。モーダルを開いてから状態行を押さない。
  await clearResult(page);
  await page.getByTestId('reparent-confirm').click();
  const dialog = page.getByTestId('reparent-options-dialog');
  await expect(dialog).toBeVisible();
  const confirm = page.getByTestId('reparent-options-confirm');
  await expect(confirm).toBeEnabled({ timeout: 30_000 });
  await confirm.click();
  await expect(dialog).toHaveCount(0, { timeout: 60_000 });
  const conflict = page.getByTestId('conflict-modal-root');
  if (await conflict.isVisible()) {
    record('reparent-conflict', 'reparent paused on conflict modal (not committed)');
    await page.getByTestId('conflict-cancel').click();
    return false;
  }
  await expect(page.getByTestId('statusbar-result')).toContainText(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.affiliation), { timeout: 30_000 });
  await expect(page.getByTestId('statusbar-undo')).toHaveAttribute('title', new RegExp(COMMAND_LABEL_TEXT.affiliation));
  return true;
}
