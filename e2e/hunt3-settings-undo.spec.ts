// バグ狩り 2026-11-08-3 の 1-4: プロジェクト名・時間軸の範囲を変えた直後の Ctrl+Z は、設定を戻さず、
// その前の別の編集を黙って戻した（状態行「元に戻しました: その年に錨を作る記録」）。設定の板の
// ［保存］1 回を取り消しの 1 手にした（FR-73。パレットは所有者の裁定で以前から 1 手だった）。
//
// 見ること: 面を描いた後でプロジェクト名を変えて Ctrl+Z → 名前が戻り、面は残る。範囲を変えて
// Ctrl+Z → 範囲が戻る。状態行は「設定の変更」と言う。

import { test, expect, type Page } from '@playwright/test';

import { PROJECT_FIELD_STRINGS } from '../src/ui/settings/strings';

import { commitOneFace, enterEditMode, launchApp, listedFeatureCount } from './helpers';

async function openProjectSettings(page: Page): Promise<void> {
  await page.getByTestId('menu-tools').click();
  await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
  await page.getByTestId('settings-tab-project').click();
}

async function readProjectFields(page: Page, labels: readonly string[]): Promise<string[]> {
  await openProjectSettings(page);
  const out: string[] = [];
  for (const label of labels) out.push(await page.getByLabel(label, { exact: true }).inputValue());
  await page.getByTestId('settings-cancel').click();
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
  return out;
}

async function saveProjectFields(page: Page, values: Readonly<Record<string, string>>): Promise<void> {
  await openProjectSettings(page);
  for (const [label, value] of Object.entries(values)) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
}

/** 打鍵の前に焦点を欄から外す（状態行は押しても何も起きない。開発ガイド §5.54）。 */
async function undo(page: Page): Promise<void> {
  await page.getByTestId('statusbar-result').click();
  await page.keyboard.press('Control+z');
}

test('1-4 設定の変更の直後の Ctrl+Z は設定を戻し、その前の編集は戻さない', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    await commitOneFace(page);
    await enterEditMode(page);
    const faceListed = (): Promise<number> => listedFeatureCount(page);
    const before = await faceListed();
    expect(before).toBe(1);

    // プロジェクト名を変えて Ctrl+Z。
    await saveProjectFields(page, { [PROJECT_FIELD_STRINGS.projectName]: '三回目の名前' });
    await expect(page.getByTestId('statusbar-result')).toContainText('設定の変更');
    await undo(page);
    await expect(page.getByTestId('statusbar-result')).toContainText('元に戻しました: 設定の変更');
    expect(await readProjectFields(page, [PROJECT_FIELD_STRINGS.projectName])).toEqual(['']);
    // その前の編集（面の追加）は戻っていない。
    expect(await faceListed()).toBe(before);

    // 時間軸の範囲を変えて Ctrl+Z。
    await saveProjectFields(page, {
      [PROJECT_FIELD_STRINGS.timelineMinYear]: '1000',
      [PROJECT_FIELD_STRINGS.timelineMaxYear]: '5000',
    });
    expect(
      await readProjectFields(page, [PROJECT_FIELD_STRINGS.timelineMinYear, PROJECT_FIELD_STRINGS.timelineMaxYear]),
    ).toEqual(['1000', '5000']);
    await undo(page);
    await expect(page.getByTestId('statusbar-result')).toContainText('元に戻しました: 設定の変更');
    expect(
      await readProjectFields(page, [PROJECT_FIELD_STRINGS.timelineMinYear, PROJECT_FIELD_STRINGS.timelineMaxYear]),
    ).toEqual(['0', '10000']);
    expect(await faceListed()).toBe(before);

    // もう一度 Ctrl+Z で、やっと面の追加が戻る（1 手ずつ）。
    await undo(page);
    await expect(page.getByTestId('statusbar-result')).not.toContainText('設定の変更');
    await expect.poll(faceListed).toBe(0);
  } finally {
    await app.close();
  }
});
