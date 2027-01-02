// 追加の作図中でも、中ボタンでの移動とホイールの拡大が実際の入力で効くことを確かめる。作図中は、追加の入力層が地図の
// 上を覆う（教訓 5.14）。この層がホイールと中ボタンの操作を地図側へ渡さなければ、カメラは動かない。入力層の上で実際に
// ホイールを回し、中ボタンでドラッグして、カメラの観測値（map-input-layer の data-zoom / data-pan-x/y）が変わることを
// 確認する。

import { test, expect } from '@playwright/test';

import { launchApp, enterAddMode } from './helpers';

test.describe('回帰: 追加描画中も中ボタンパン/ホイールズームが効く', () => {
  test('a wheel notch over the add bridge zooms the live camera', async () => {
    const { app, page } = await launchApp();
    try {
      const inputLayer = page.getByTestId('map-input-layer');
      await expect(inputLayer).toHaveAttribute('data-zoom', /.+/);

      // Enter the add drawing phase: the add bridge now covers the map.
      await enterAddMode(page);
      await page.getByTestId('tool-add.line').click();
      const bridge = page.getByTestId('add-input-layer');
      await expect(bridge).toBeVisible();
      const box = await bridge.boundingBox();
      expect(box).not.toBeNull();
      const b = box!;
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;

      const beforeZoom = Number(await inputLayer.getAttribute('data-zoom'));

      // Scroll UP over the BRIDGE (the overlay element) = zoom IN.
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, -240);

      await expect
        .poll(async () => Number(await inputLayer.getAttribute('data-zoom')))
        .toBeGreaterThan(beforeZoom);
    } finally {
      await app.close();
    }
  });

  test('a middle-button drag over the add bridge pans the live camera', async () => {
    const { app, page } = await launchApp();
    try {
      const inputLayer = page.getByTestId('map-input-layer');
      await expect(inputLayer).toHaveAttribute('data-pan-x', /.+/);

      await enterAddMode(page);
      await page.getByTestId('tool-add.line').click();
      const bridge = page.getByTestId('add-input-layer');
      await expect(bridge).toBeVisible();
      const box = await bridge.boundingBox();
      expect(box).not.toBeNull();
      const b = box!;
      const startX = b.x + b.width / 2;
      const startY = b.y + b.height / 2;

      const beforeX = Number(await inputLayer.getAttribute('data-pan-x'));
      const beforeY = Number(await inputLayer.getAttribute('data-pan-y'));

      // A genuine MIDDLE-button drag (button 1) across the bridge — in Add mode the
      // middle button is the pan button (left is vertex placement). Well past the
      // 4px drag threshold so it is a pan, not a click.
      await page.mouse.move(startX, startY);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(startX + 140, startY + 90, { steps: 8 });
      await page.mouse.move(startX + 220, startY + 150, { steps: 8 });
      await page.mouse.up({ button: 'middle' });

      // The live camera centre moved: the pan offset hooks changed.
      await expect
        .poll(async () => Number(await inputLayer.getAttribute('data-pan-x')))
        .not.toBe(beforeX);
      const afterY = Number(await inputLayer.getAttribute('data-pan-y'));
      expect(afterY).not.toBe(beforeY);
    } finally {
      await app.close();
    }
  });
});
