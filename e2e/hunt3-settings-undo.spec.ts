// バグ狩り 2026-11-08-3 の 1-4: プロジェクト名・時間軸の範囲を変えた直後の Ctrl+Z は、設定を戻さず、
// その前の別の編集を黙って戻した（状態行「元に戻しました: その年に錨を作る記録」）。設定の板の
// ［保存］1 回を取り消しの 1 手にした（FR-73。パレットは所有者の裁定で以前から 1 手だった）。
//
// 見ること: 面を描いた後でプロジェクト名を変えて Ctrl+Z → 名前が戻り、面は残る。範囲を変えて
// Ctrl+Z → 範囲が戻る。状態行は「設定の変更」と言う。

import { test, expect, type Page } from '@playwright/test';

import { PROJECT_FIELD_STRINGS } from '../src/ui/settings/strings';

import {
  addInputLayerBox,
  armAddAreaTool,
  commitOneFace,
  enterEditMode,
  jumpToYear,
  launchApp,
  leaveViewMode,
  listedFeatureCount,
  placeVertices,
  squareCorners,
} from './helpers';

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

// 1-4 で、設定の［保存］は年の補正が無くても記録（ルート）を入れ替える操作になった。それによって
// 作成途中の下書きが破棄されたり、ツールの選択が解除されたりしないこと（以前はストアの値だけが
// 変わり、ルートは変わらなかった）。
test('1-4 下書きを持ったままプロジェクト名だけ変えても、下書きは残る', async () => {
  const { app, page } = await launchApp();
  try {
    await armAddAreaTool(page);
    const b = await addInputLayerBox(page);
    await placeVertices(page, squareCorners(b.x + b.width / 2, b.y + b.height / 2, 40));
    await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
    await saveProjectFields(page, { [PROJECT_FIELD_STRINGS.projectName]: '下書きのまま' });
    await page.waitForTimeout(300);
    await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
    await expect(page.locator('[data-testid$="-draft-discard-confirm"]')).toHaveCount(0);
    // 下書きを確定すれば面が 1 つ記録される（道具も外れていない）。
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('add-property-form')).toBeVisible();
  } finally {
    await app.close();
  }
});

// GPT の審査（1-4）: 範囲の設定を取り消して表示年が丸まり、入力途中の下書きを破棄した際、その通知を
// 「元に戻しました: 設定の変更」が上書きしていた（保存時のみ再通知していた）。取り消し・やり直しでも同じ
// 確定で出た補正の通知を再表示する。その後 B405 の裁定で、点を打っている間の編集メニューの「元に戻す」も
// Ctrl+Z と同じく点を戻すようになった。そのため、下書きを残したまま設定を取り消すことはできず、
// 点をすべて戻し切ってからでないと設定は取り消せない（丸まりで下書きを破棄する状況自体がこの経路では
// 起きない）。ここではその順序を確認する。
for (const tool of ['add', 'ring'] as const) {
  test(`1-4 点を打っている間のメニューの「元に戻す」は点を戻し、設定の取り消しは点が無くなってから（${tool}）`, async () => {
    const { app, page } = await launchApp();
    try {
      // 鍵を開けてから設定を開く（読むだけではプロジェクト設定を変えられない＝K-6）。
      await leaveViewMode(page);
      // 面は範囲を広げる前に 0 年で追加する（より新しい年まで続く）。取り消しの先頭が設定の
      // 変更になるようにするため。
      const face = tool === 'ring' ? await commitOneFace(page) : null;
      if (face !== null) await page.getByTestId('tool-edit.select').click();
      await saveProjectFields(page, { [PROJECT_FIELD_STRINGS.timelineMaxYear]: '20000' });
      await jumpToYear(page, 15000);
      if (face === null) {
        await armAddAreaTool(page);
        const b = await addInputLayerBox(page);
        await placeVertices(page, squareCorners(b.x + b.width / 2, b.y + b.height / 2, 40));
        await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
      } else {
        const { cx, cy } = face;
        await page.getByTestId('tool-edit.ring').click();
        await page.mouse.click(cx, cy);
        for (const [dx, dy] of [[-40, -40], [40, -40], [0, 40]] as const) {
          await page.mouse.click(cx + dx, cy + dy);
        }
        await expect(page.getByTestId('ring-edit-vertex-count')).toHaveText('3');
      }
      const count = page.getByTestId(tool === 'add' ? 'add-vertex-count' : 'ring-edit-vertex-count');
      const menuUndo = async (): Promise<void> => {
        await page.getByTestId('menu-edit').click();
        await page.getByTestId('menu-items-edit').locator('[data-command="edit.undo"]').click();
      };
      // 点がある間は、メニューの「元に戻す」で点が 1 つずつ戻るだけ。設定も表示年も動かない。
      for (let left = (tool === 'add' ? 4 : 3) - 1; left >= 0; left -= 1) {
        await menuUndo();
        await expect(count).toHaveText(String(left));
        await expect(page.getByTestId('timeline-current')).toHaveText('15000年');
      }
      // 点が無くなって初めて、設定の変更が取り消され、表示年が範囲へ丸まる。
      await menuUndo();
      await expect(page.getByTestId('timeline-current')).toHaveText('10000年');
      await expect(page.getByTestId('statusbar-result')).toContainText('元に戻しました: 設定の変更');
    } finally {
      await app.close();
    }
  });
}
