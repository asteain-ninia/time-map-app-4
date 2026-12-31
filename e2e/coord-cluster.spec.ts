// 画面と世界の座標の変換が、実際の入力から正しくつながっていることを確かめる。変換の式は単体テスト
// （vtransform.test.ts）が見る。ここでは、式が正しくても UI が箱の位置を引いた座標で呼ばなければ壊れる所を見る
// （教訓 5.7 / 5.29）:
//   - HB-6: ホイールの拡大は、カーソルの下の世界の点を動かさない（中心を固定しない）。
//   - HB-7: 追加で打った頂点は、カーソルの位置に置かれる（4 つの角が画面の中心へ潰れない）。
//
// クリックで頂点を選ぶ所（HB-15）は e2e/edit-select.spec.ts が見る。

import { test, expect } from '@playwright/test';

import { commitOneFace, launchApp, liveCamera } from './helpers';

test.describe('HB-6 — ホイールズームの中心がカーソルになる (cursor-anchored)', () => {
  test('the world point under an off-centre cursor stays put across a wheel zoom', async () => {
    const { app, page } = await launchApp();
    try {
      const inputLayer = page.getByTestId('map-input-layer');
      await expect(inputLayer).toBeAttached();
      // The live camera hooks (data-pan-x = centerLon, data-pan-y = centerLat,
      // data-zoom = px/deg) are seeded on mount — wait for the baseline.
      await expect(inputLayer).toHaveAttribute('data-pan-x', /.+/);
      await expect(inputLayer).toHaveAttribute('data-zoom', /.+/);

      const box = await inputLayer.boundingBox();
      expect(box).not.toBeNull();
      const b = box!;

      // Read the live camera, then compute the world point under a deliberately
      // OFF-CENTRE cursor with the SAME equirectangular transform the renderer uses
      // (centerLon + (sx - vpW/2)/zoom ; centerLat - (sy - vpH/2)/zoom). The cursor
      // sits well away from the viewport centre so a "centre-fixed" zoom (the bug)
      // would visibly move this world point.
      const camBefore = await liveCamera(page);
      // Cursor at the upper-left quadrant of the layer (clearly off-centre).
      const cursorX = b.x + b.width * 0.3;
      const cursorY = b.y + b.height * 0.3;
      // Local (layer-relative) screen coords feed the transform; the renderer uses
      // the layer box, so subtract the box origin (the same offset host-ports does).
      const localX = cursorX - b.x;
      const localY = cursorY - b.y;
      const vpW = b.width;
      const vpH = b.height;
      const worldUnderCursor = {
        lon: camBefore.centerLon + (localX - vpW / 2) / camBefore.zoom,
        lat: camBefore.centerLat - (localY - vpH / 2) / camBefore.zoom,
      };

      // Real wheel zoom IN, anchored at the off-centre cursor.
      await page.mouse.move(cursorX, cursorY);
      await page.mouse.wheel(0, -240);
      await expect
        .poll(async () => Number(await inputLayer.getAttribute('data-zoom')))
        .toBeGreaterThan(camBefore.zoom);

      // Recompute where that SAME world point now lands on screen with the NEW
      // camera. Cursor-anchored zoom keeps it under the cursor → its screen position
      // must be ~unchanged (within a couple px of float/rounding slack). A centre-
      // fixed zoom (the HB-6 bug) would push it away from the cursor by many px.
      const camAfter = await liveCamera(page);
      const screenX = vpW / 2 + (worldUnderCursor.lon - camAfter.centerLon) * camAfter.zoom;
      const screenY = vpH / 2 - (worldUnderCursor.lat - camAfter.centerLat) * camAfter.zoom;
      expect(Math.abs(screenX - localX)).toBeLessThanOrEqual(2);
      expect(Math.abs(screenY - localY)).toBeLessThanOrEqual(2);
    } finally {
      await app.close();
    }
  });
});

test.describe('HB-7 — 追加モードのクリック位置が world に正しく写像される', () => {
  test('a face committed by four DISTINCT off-centre clicks lands as a well-formed feature (clicks do not collapse to the viewport centre)', async () => {
    const { app, page } = await launchApp();
    try {
      // commitOneFace places four corners with REAL clicks at four DISTINCT screen
      // offsets (a ~240px square, not the centre). If the screen→world mapping
      // ignored the canvas box offset (the classic HB-7 bug — every vertex appears
      // at the viewport centre instead of under the cursor), the four corner clicks
      // would collapse to one world point and the add could not produce a valid,
      // non-degenerate face. A committed face (app-active-feature non-empty) thus
      // proves click(screen)→world tracked the distinct cursor positions.
      await commitOneFace(page);
      const activeFeature = page.getByTestId('app-active-feature');
      await expect(activeFeature).toHaveText(/\S/);
      const committedId = (await activeFeature.textContent())?.trim() ?? '';
      expect(committedId.length).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });
});
