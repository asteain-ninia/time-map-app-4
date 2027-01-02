// B415: 名前の入力中、右の欄は取り除かれず非表示になっているだけである。その間に右の欄で「捨てる前に聞く」確認が
// 開く（編集メニューの選択解除）と、非表示の要素の中で開いてボタンを押せない。確認が開いている間だけ右の欄を
// 表示して名前の入力を隠し、回答すれば入力中の内容ごと戻ることを実経路で検証する（単体は SidebarContent.test.tsx の
// B415）。

import { expect, test, type Page } from '@playwright/test';

import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import {
  armAddAreaTool,
  commitSquareFace,
  launchApp,
  placeVertices,
} from './helpers';

async function deselectFromMenu(page: Page): Promise<void> {
  await page.getByTestId('menu-edit').click();
  await page
    .getByTestId('menu-items-edit')
    .locator('[data-command="edit.deselect"]')
    .click();
}

test('B415: 名前の入力中に立った捨てる確認が見える位置に出て、答えれば打ちかけごと戻る', async () => {
  const { app, page } = await launchApp();
  try {
    const layer = (await page.getByTestId('map-input-layer').boundingBox())!;
    const cx = layer.x + layer.width / 2;
    const cy = layer.y + layer.height / 2;
    const original = await commitSquareFace(page, cx - 160, cy, 60, { name: '元の地物' });
    await expect(page.getByTestId('app-active-feature')).toHaveText(original);

    // 次の面を描き、右の欄に打ちかけを残したまま名前の入力へ進む。
    await armAddAreaTool(page);
    const nx = cx + 160;
    await placeVertices(page, [
      [nx - 60, cy - 60],
      [nx + 60, cy - 60],
      [nx + 60, cy + 60],
      [nx - 60, cy + 60],
    ]);
    await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
    const propertyName = page
      .getByTestId('basic-info')
      .getByLabel(PROPERTY_STRINGS.nameLabel);
    await propertyName.fill('右の欄の打ちかけ');
    await page.getByTestId('add-complete').click();

    const addName = page.getByTestId('add-name');
    await expect(addName).toBeVisible();
    await addName.fill('新しい名前');
    // 前提: 名前の入力の間、右の欄は隠れているが打ちかけは残っている。
    await expect(propertyName).toBeHidden();
    await expect(propertyName).toHaveValue('右の欄の打ちかけ');

    // 選択解除で右の欄の確認が立つ。見える位置に出て押せること。
    await deselectFromMenu(page);
    const confirm = page.getByTestId('draft-discard-confirm');
    await expect(confirm).toBeVisible();
    const keep = page.getByTestId('draft-discard-confirm-cancel');
    await expect(keep).toBeVisible();
    const keepBox = (await keep.boundingBox())!;
    const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    expect(keepBox.x).toBeGreaterThanOrEqual(0);
    expect(keepBox.y).toBeGreaterThanOrEqual(0);
    expect(keepBox.x + keepBox.width).toBeLessThanOrEqual(viewport.width);
    expect(keepBox.y + keepBox.height).toBeLessThanOrEqual(viewport.height);
    // 確認ダイアログは画面全体を覆って表示される。右サイドバーは隠れたまま、名前の入力欄も
    // 入力途中の内容もそのまま残る。
    await expect(propertyName).toBeHidden();
    await expect(propertyName).toHaveValue('右の欄の打ちかけ');
    await expect(addName).toHaveValue('新しい名前');

    // ［元の場所に戻る］で名前の入力へ打ちかけごと戻る。選択も動かない。
    await keep.click();
    await expect(confirm).toHaveCount(0);
    await expect(addName).toBeVisible();
    await expect(addName).toHaveValue('新しい名前');
    await expect(propertyName).toBeHidden();
    await expect(page.getByTestId('app-active-feature')).toHaveText(original);

    // もう一度選択解除して捨てると、選択だけが外れて名前の入力は残る。
    await deselectFromMenu(page);
    await expect(confirm).toBeVisible();
    await page.getByTestId('draft-discard-confirm-confirm').click();
    await expect(confirm).toHaveCount(0);
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
    await expect(addName).toBeVisible();
    await expect(addName).toHaveValue('新しい名前');

    // そのまま保存すれば新しい地物が確定して選ばれる。
    await page.getByTestId('add-save').click();
    await expect(page.getByTestId('add-property-form')).toHaveCount(0);
    const active = page.getByTestId('app-active-feature');
    await expect(active).toHaveText(/\S/);
    expect(((await active.textContent()) ?? '').trim()).not.toBe(original);
  } finally {
    await app.close();
  }
});
