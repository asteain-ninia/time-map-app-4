// 拡大しても、画面の中の地物が消えないことを確かめる（HB-14）。描く対象を絞る判定（画面の外を落とす・経度の周回）が
// 間違うと、地物が画面の真ん中にあるのに候補から落ちて、地図が空になる。
//
// 面を 1 つ追加し、面の中心でホイールを上へ何度も回して、毎回次を見る:
//   1. カメラが実際に拡大している（data-zoom が増える）
//   2. 追加した地物が描く対象に残っている（`data-visible-feature-count` が 0 にならない）
// この値は、そのコマで描く対象を選んだ結果そのもの（selectVisibleFeatures）なので、描画とずれない。

import { test, expect } from '@playwright/test';

import { launchApp, commitOneFace } from './helpers';

test.describe('HB-14: 拡大しても画面内の地物が消えない', () => {
  test('zooming in step by step keeps the committed feature in the clip set', async () => {
    const { app, page } = await launchApp();
    try {
      // Commit one real face through the live add flow (it renders on the canvas).
      await commitOneFace(page);

      // Return to View mode so the map input layer receives the wheel (the same
      // proven path as the HB-1 pan/zoom spec); wheel zoom works in every mode but
      // View keeps the add overlay out of the way.
      const viewToggle = page.getByTestId('mode-view');
      if ((await viewToggle.getAttribute('aria-pressed')) !== 'true') {
        await viewToggle.click();
      }
      await expect(viewToggle).toHaveAttribute('aria-pressed', 'true');

      const inputLayer = page.getByTestId('map-input-layer');
      await expect(inputLayer).toBeAttached();
      // The HB-14 observation hook is published on every composite; wait for it.
      await expect(inputLayer).toHaveAttribute('data-visible-feature-count', /.+/);
      await expect(inputLayer).toHaveAttribute('data-zoom', /.+/);

      const box = await inputLayer.boundingBox();
      expect(box).not.toBeNull();
      const b = box!;
      // The committed face is centred in the layer (commitOneFace draws it there);
      // anchor the wheel zoom at the centre so the feature stays on screen as we
      // zoom IN (cursor-anchored zoom keeps the centred world point under the cursor).
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      await page.mouse.move(cx, cy);

      const visibleCount = async (): Promise<number> => Number(await inputLayer.getAttribute('data-visible-feature-count'));

      // Baseline: the feature is on screen, so at least one feature survives the clip.
      expect(await visibleCount()).toBeGreaterThanOrEqual(1);

      const initialZoom = Number(await inputLayer.getAttribute('data-zoom'));
      expect(Number.isFinite(initialZoom) && initialZoom > 0).toBe(true);
      let prevZoom = initialZoom;

      // Zoom IN in several discrete steps; at EACH step assert the camera magnified
      // AND the feature is still in the clip set (count never wrongly drops to 0).
      for (let step = 0; step < 8; step += 1) {
        await page.mouse.wheel(0, -240); // negative deltaY = zoom IN
        // The live magnification strictly increased this step (real zoom, not a no-op).
        await expect
          .poll(async () => Number(await inputLayer.getAttribute('data-zoom')))
          .toBeGreaterThan(prevZoom);
        const zoomNow = Number(await inputLayer.getAttribute('data-zoom'));

        // The committed feature, still dead-centre under the cursor, MUST remain in
        // the candidate/clip set: the count never falls to 0 (HB-14 の核心アサート).
        expect(
          await visibleCount(),
          `visible feature count must not drop to 0 at zoom ${zoomNow} (step ${step})`,
        ).toBeGreaterThanOrEqual(1);

        prevZoom = zoomNow;
      }

      // After all the zoom-in steps the feature is still visible — the classic
      // "拡大すると地物が消える" did NOT happen — and the camera ended deeply zoomed in.
      expect(await visibleCount()).toBeGreaterThanOrEqual(1);
      const finalZoom = Number(await inputLayer.getAttribute('data-zoom'));
      // 240px × 8 回は初期倍率の約 6 倍に相当する。実装の細かな倍率は固定せず、少なくとも 2 倍に
      // 届かないようなごく小さな拡大では、深く拡大した対照にならない。
      expect(Number.isFinite(finalZoom)).toBe(true);
      expect(finalZoom).toBeGreaterThan(initialZoom * 2);
      expect(finalZoom).toBeGreaterThanOrEqual(prevZoom);
    } finally {
      await app.close();
    }
  });
});
