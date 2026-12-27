// B65: ツールの単一キー V・N・L・P・R・K・D・H・J は、地図にフォーカスがあるときだけ効く。対応表は
// tools.ts の TOOL_KEY_COMMANDS が正本で、ここでは表を走査して「登録されたキー操作が実経路で
// ツールを選択するか」だけを確認する（表の中身の正しさは単体テストで確認する）。入力欄・一覧に
// フォーカスがある間は効かず、読み取り専用では理由を表示して拒否する。

import { test, expect, type Page } from '@playwright/test';

import { STATUS_STRINGS } from '../src/ui/shell/strings';
import { TOOL_KEY_COMMANDS } from '../src/ui/shell/tools';

import { enterEditMode, launchApp, loadSyntheticProject } from './helpers';

/** 地図を押して焦点を本文へ移す（単一キーが効く前提）。 */
async function focusMap(page: Page): Promise<void> {
  const box = (await page.getByTestId('map-input-layer').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId('app-focus-owner')).toHaveText('map');
}

const SINGLE_KEYS = TOOL_KEY_COMMANDS.filter((c) => c.mapFocusOnly);

test.describe('B65 — 道具の単一キー', () => {
  test('地図に焦点があれば単一キー全部が順に構わり、同じキーの再押下で外れない', async () => {
    const { app, page } = await launchApp();
    try {
      await enterEditMode(page);
      await focusMap(page);
      for (const c of SINGLE_KEYS) {
        await page.keyboard.press(c.shortcut.key);
        await expect(page.getByTestId('app-active-tool'), `${c.shortcut.key} で構わない`)
          .toHaveText(String(c.tool));
        await expect(page.getByTestId(`tool-${String(c.tool)}`))
          .toHaveAttribute('aria-pressed', 'true');
      }
      // 同じキーをもう一度押しても外れない（ボタンと違う決まり）。
      const last = SINGLE_KEYS[SINGLE_KEYS.length - 1]!;
      await page.keyboard.press(last.shortcut.key);
      await expect(page.getByTestId('app-active-tool')).toHaveText(String(last.tool));
      await page.keyboard.press('v');
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.select');
      await page.keyboard.press('v');
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.select');
    } finally {
      await app.close();
    }
  });

  test('欄・一覧に焦点がある間は効かず、道具のレールに焦点があれば効く', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 10);
      await enterEditMode(page);
      await focusMap(page);
      await page.keyboard.press('n');
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.vertex');

      // 絞り込みの欄: 打鍵は文字として欄へ入る（道具は変わらない）。
      const filter = page.getByTestId('unified-list-filter');
      await filter.click();
      await page.keyboard.press('k');
      await expect(filter).toHaveValue('k');
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.vertex');

      // 一覧の器: 文字の欄ではないが、地図の区画でもないので効かない。
      await filter.fill('');
      await page.getByTestId('ledger-scroller').focus();
      await page.keyboard.press('j');
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.vertex');

      // 道具ボタンを押した直後（レールの中）では効く。
      await page.getByTestId('tool-edit.select').click();
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.select');
      await page.keyboard.press('n');
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.vertex');
    } finally {
      await app.close();
    }
  });

  test('読むだけでは理由を出して断り、鍵を開けると効く', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-mode')).toHaveText('view');
      await focusMap(page);
      await page.keyboard.press('n');
      await expect(page.getByTestId('app-active-tool')).toHaveText('');
      await expect(page.getByTestId('statusbar-result')).toContainText(STATUS_STRINGS.viewOnlyRefusal);

      await enterEditMode(page);
      await focusMap(page);
      await page.keyboard.press('n');
      await expect(page.getByTestId('app-active-tool')).toHaveText('edit.vertex');
    } finally {
      await app.close();
    }
  });
});
