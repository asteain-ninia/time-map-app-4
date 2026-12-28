// B475: 入力を破棄する前の確認（「入力中の内容があります」）で、2 つのボタンと長い名前が枠の外へはみ
// 出し、右端が切れていた。どのウィンドウでも枠の中に収まることを実寸で確認する。

import { expect, test } from '@playwright/test';

import { PROPERTY_STRINGS } from '../src/ui/property/messages';

import { addInputLayerBox, armAddAreaTool, drawFace, enterEditMode, launchApp, squareCorners } from './helpers';

const NAMES = {
  '日本語 40 字': '東方辺境諸侯領連合王国及び北部高原自治都市同盟共同統治地域特別行政管区第七番区画',
  '区切りの無い英数字 80 字': 'Abcdefghij'.repeat(8),
} as const;

for (const [label, name] of Object.entries(NAMES)) {
  test(`B475: 入力を捨てる前の確認が枠からはみ出さない（${label}）`, async () => {
    const { app, page } = await launchApp();
    try {
      await armAddAreaTool(page);
      const b = await addInputLayerBox(page);
      await drawFace(page, squareCorners(b.x + b.width / 2, b.y + b.height / 2, 60), { name });
      await enterEditMode(page);
      await page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel).fill(`${name}改`);
      await page.getByTestId('menu-edit').click();
      await page.getByTestId('menu-items-edit').locator('[data-command="edit.deselect"]').click();
      const confirm = page.getByTestId('draft-discard-confirm');
      await expect(confirm).toBeVisible();

      for (const size of [
        { width: 1280, height: 800 },
        { width: 1024, height: 700 },
        { width: 800, height: 600 },
      ]) {
        await page.setViewportSize(size);
        const where = `${String(size.width)}x${String(size.height)}`;
        const fit = await confirm.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return {
            width: Math.round(box.width),
            hidden: el.scrollWidth - el.clientWidth,
            outside: Array.from(el.querySelectorAll('*'))
              .filter((c) => c.getBoundingClientRect().right > box.right)
              .map((c) => c.getAttribute('data-testid') ?? c.className),
          };
        });
        // 幅は分割・結合などの板と同じ（`shell.css` の `--dialog-w` と左右の余白。B503）。
        expect(fit, where).toEqual({ width: 472, hidden: 0, outside: [] });
      }
    } finally {
      await app.close();
    }
  });
}
