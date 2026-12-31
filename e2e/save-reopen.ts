// 保存と開き直しの手順。

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';

import { launchApp, loadProject, type LaunchedApp, type LoadProjectOutcome } from './helpers';
import { blurToLedger } from './ledger-steps';

/** 名前を付けて保存の行き先を一時フォルダの `<name>.gimoza` にして起動し、終わったら消す。 */
export async function withSavePath(
  name: string,
  run: (launched: LaunchedApp, savePath: string) => Promise<void>,
): Promise<void> {
  const workDir = mkdtempSync(join(tmpdir(), `tmap-e2e-${name}-`));
  const savePath = join(workDir, `${name}.gimoza`);
  let launched: LaunchedApp | null = null;
  try {
    launched = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: savePath } });
    await run(launched, savePath);
  } finally {
    await launched?.app.close();
    rmSync(workDir, { recursive: true, force: true });
  }
}

/** 一覧の余白へ焦点を移してから Ctrl+S で保存する。 */
export async function saveWithCtrlS(page: Page): Promise<void> {
  await blurToLedger(page);
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
}

/**
 * 開いたコピーへ上書き保存する。読み込んだ先への初回の上書きでは確認ダイアログが出る（V12）。書き込む
 * 内容がファイルと同じなら、書き込まずに「変更はありません」と表示する（バグ狩り 2026-11-08-3 の 1-5）。
 * そのため、開き直しただけの状態から実行するときは `expectUnchanged` でその文を待つ。
 */
export async function saveOverCopy(page: Page, options: { expectUnchanged?: boolean } = {}): Promise<void> {
  // 入力欄の外へ焦点を移してから押す（教訓 5.54）。
  await page.getByTestId('statusbar').click();
  await page.keyboard.press('Control+s');
  if (options.expectUnchanged === true) {
    await expect(page.getByTestId('statusbar-result')).toContainText('変更はありません');
    return;
  }
  const overwrite = page.getByTestId('overwrite-dialog');
  const asked = await overwrite
    .waitFor({ state: 'visible', timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  if (asked) await page.getByTestId('overwrite-confirm').click();
  await expect(page.getByTestId('statusbar-result')).toContainText('保存しました', {
    timeout: 60_000,
  });
}

/**
 * 保存して同じファイルを開き直し、修復の板が出ないことを確かめる。`overwrites` は、開いたファイルへの
 * 初回の上書き（確認の板が必ず出る）のときに付ける。
 */
export async function saveAndReopen(
  page: Page,
  file: string,
  options: { readonly overwrites?: boolean } = {},
): Promise<void> {
  await page.getByTestId('statusbar').click();
  await page.keyboard.press('Control+s');
  if (options.overwrites === true) await page.getByTestId('overwrite-confirm').click();
  await expect(page.getByTestId('statusbar-result')).toContainText('保存しました', { timeout: 30_000 });
  expect(await loadProject(page, file)).toBe('loaded');
  await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
}

/**
 * 開き直す。**修復ダイアログや未保存の確認が出たら失敗にする**（出ると読み込みが完了しない）。
 * 表示されているダイアログの文を理由として出す。見張るのは `boardTimeout` まで。
 */
export async function reopenWithoutBoards(
  page: Page,
  path: string,
  boardTimeout = 20_000,
): Promise<LoadProjectOutcome> {
  const loading = loadProject(page, path);
  const boards = page.locator('[data-testid="repair-dialog"],[data-testid="unsaved-dialog"]').first();
  const shown = boards
    .waitFor({ state: 'visible', timeout: boardTimeout })
    .then(() => 'board' as const)
    .catch(() => 'none' as const);
  const first = await Promise.race([loading, shown]);
  if (first === 'board') throw new Error(`開き直しで板が出た: ${(await boards.textContent()) ?? ''}`);
  return first === 'none' ? loading : first;
}

/** 開き直し、修復ダイアログが出たら各行の先頭（既定）の方法を選んで適用する（出なければそのまま）。 */
export async function reopenWithDefaultRepairs(page: Page, path: string): Promise<LoadProjectOutcome> {
  const loading = loadProject(page, path);
  const shown = await page
    .getByTestId('repair-dialog')
    .waitFor({ state: 'visible', timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  if (shown) {
    const rows = page.locator('[data-testid^="repair-row-"]');
    const count = await rows.count();
    for (let i = 0; i < count; i += 1) {
      await rows.nth(i).locator('[data-testid^="repair-option-"]').first().check();
    }
    await page.getByTestId('repair-apply').click();
  }
  return loading;
}
