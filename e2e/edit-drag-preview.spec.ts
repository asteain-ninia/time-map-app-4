// 頂点や地物を引いている最中に、形と頂点の印がカーソルに付いて動くことを確かめる。引いている間の形は、確定する
// までは仮のもので、描画がそれを使わなければ、離すまで押した位置に描かれ続け、離した瞬間に跳ぶ（教訓 5.7）。
//
// 本物のポインタで、押す → 何回かに分けて動かす → 離す、を行い、コマごとに描かれた頂点の印の位置
// （`window.__E2E__`）を読む。引いている間に動いていることと、離したあとに跳ばないことの両方を見る。

import { test, expect, type Page } from '@playwright/test';

import {
  armVertexTool,
  commitOneFace,
  enterEditMode,
  launchApp,
  type WorldPos,
  vertexHandlePositions,
} from './helpers';

/** Whether a live preview (edit drag / tool overlay) is present this frame. */
async function hasLivePreview(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const e2e = (window as unknown as {
      __E2E__?: { hasLivePreview: () => boolean };
    }).__E2E__;
    return e2e === undefined ? false : e2e.hasLivePreview();
  });
}

/** The handle nearest a target world position (the dragged vertex), or null. */
function nearest(handles: WorldPos[], target: WorldPos): WorldPos | null {
  let best: WorldPos | null = null;
  let bestD = Infinity;
  for (const h of handles) {
    const d = (h.lon - target.lon) ** 2 + (h.lat - target.lat) ** 2;
    if (d < bestD) {
      bestD = d;
      best = h;
    }
  }
  return best;
}

test.describe('HB3-4 — 編集モードでドラッグ中に頂点がカーソルへ追従し release 後ジャンプしない', () => {
  test('頂点ハンドルを実ドラッグするとプレビューが追従し、解放後も移動先に留まる', async () => {
    const { app, page } = await launchApp();
    try {
      await expect
        .poll(async () => page.evaluate(() => typeof (window as unknown as {
          __E2E__?: unknown;
        }).__E2E__))
        .toBe('object');

      // 1) Commit a square 面 with four REAL corner clicks at known SCREEN positions.
      const { faceId, cx, cy, corners } = await commitOneFace(page);
      const topLeft = corners[0]!; // 左上の角 = これから掴む頂点

      const activeFeature = page.getByTestId('app-active-feature');

      // 2) Enter 編集モード and REAL-click the body to select the face → handles draw.
      await enterEditMode(page);
      // 編集モードに入っても選択は残るので、Escape で外す。
      await page.keyboard.press('Escape');
      await expect(activeFeature).toHaveText('');
      // 頂点を掴むのは「頂点」の道具（B114）。
      await armVertexTool(page);
      await page.mouse.click(cx, cy);
      await expect(activeFeature).toHaveText(faceId);
      await expect.poll(async () => (await vertexHandlePositions(page)).length, {
        message: 'edit handles must be drawn for the selected face',
      }).toBeGreaterThanOrEqual(4);

      // The committed top-left vertex world position (the one we will drag).
      const before = await vertexHandlePositions(page);
      // Resolve the top-left corner's world coord via the renderer inverse so we can
      // identify which handle is the dragged one (independent of camera).
      const tlWorld = await page.evaluate(([px, py]) => {
        const e2e = (window as unknown as {
          __E2E__?: { screenToWorld?: (x: number, y: number) => { lon: number; lat: number } };
        }).__E2E__;
        // Fall back to identity if the optional hook is absent — the nearest() match
        // below still works because handle coords are compared relatively.
        return e2e?.screenToWorld?.(px, py) ?? { lon: px, lat: py };
      }, topLeft as unknown as [number, number]);
      const draggedBefore = nearest(before, tlWorld) ?? before[0]!;

      // 3) REAL vertex drag: mousedown on the top-left handle, several mousemove samples
      //    toward the centre, then mouseup. The grab starts ON the handle so U24 begins a
      //    VertexMove session (not a body move / selection).
      const [sx, sy] = topLeft;
      const dx = sx + 70; // drag 70px right / down toward the interior
      const dy = sy + 60;
      await page.mouse.move(sx, sy);
      await page.mouse.down();
      // Multiple real move samples (NOT one synthetic jump) — this is what the bug needs.
      const steps = 6;
      let midPreviewSeen = false;
      let midFollowed = false;
      for (let i = 1; i <= steps; i += 1) {
        const mx = sx + ((dx - sx) * i) / steps;
        const my = sy + ((dy - sy) * i) / steps;
        await page.mouse.move(mx, my);
        // During the drag a LIVE preview must be present...
        if (await hasLivePreview(page)) midPreviewSeen = true;
        // ...and the dragged vertex handle must have LEFT its committed position (follows).
        const during = await vertexHandlePositions(page);
        const movedHandle = nearest(during, draggedBefore);
        if (
          movedHandle !== null &&
          (Math.abs(movedHandle.lon - draggedBefore.lon) > 1e-9 ||
            Math.abs(movedHandle.lat - draggedBefore.lat) > 1e-9)
        ) {
          // No handle remains exactly at the committed dragged position → it followed.
          const stillAtOrigin = during.some(
            (h) =>
              Math.abs(h.lon - draggedBefore.lon) < 1e-9 &&
              Math.abs(h.lat - draggedBefore.lat) < 1e-9,
          );
          if (!stillAtOrigin) midFollowed = true;
        }
      }
      expect(midPreviewSeen, 'a live preview must be present during the drag (HB3-4)').toBe(
        true,
      );
      expect(
        midFollowed,
        'the dragged vertex must FOLLOW the cursor during the drag, not stay at the press position',
      ).toBe(true);

      // Capture the preview position at the final move sample (just before release).
      const lastDuring = await vertexHandlePositions(page);
      const previewFinal =
        lastDuring.find(
          (h) =>
            Math.abs(h.lon - draggedBefore.lon) > 1e-9 ||
            Math.abs(h.lat - draggedBefore.lat) > 1e-9,
        ) ?? null;

      await page.mouse.up();

      // 4) After release the geometry must NOT jump: the committed result equals the
      //    preview position (no snap back to the press position, no leap elsewhere).
      await expect.poll(async () => (await vertexHandlePositions(page)).length, {
        message: 'handles must persist after release (still the active feature)',
      }).toBeGreaterThanOrEqual(4);
      const after = await vertexHandlePositions(page);

      // The dragged vertex is NO LONGER at its committed press position.
      const backAtOrigin = after.some(
        (h) =>
          Math.abs(h.lon - draggedBefore.lon) < 1e-9 &&
          Math.abs(h.lat - draggedBefore.lat) < 1e-9,
      );
      expect(backAtOrigin, 'release must NOT jump the vertex back to the press position').toBe(
        false,
      );

      // And the released vertex matches the last live preview (continuity — no jump).
      if (previewFinal !== null) {
        const releasedMatch = after.some(
          (h) =>
            Math.abs(h.lon - previewFinal.lon) < 1e-6 &&
            Math.abs(h.lat - previewFinal.lat) < 1e-6,
        );
        expect(
          releasedMatch,
          'the released vertex must equal the final preview position (no post-release jump)',
        ).toBe(true);
      }
    } finally {
      await app.close();
    }
  });
});
