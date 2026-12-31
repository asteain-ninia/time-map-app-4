// HB-15 回帰ロック — 編集モードのクリック選択 behavioural E2E.
//
// ROOT (教訓 5.7 合成ルートの結線漏れ): the screen→world math (HB-7) and the live
// domain-lookup (live-lookup.ts) were correct, but App.tsx drove the map pointer
// dispatcher with an always-empty hit tester / a no-op selection port, so an edit-mode click on a
// vertex / feature resolved to nothing and could never select. HB-15 wires the LIVE
// hit-test (box-corrected screen↔world + featuresAt/verticesAt/leafAtPoint, 頂点優先)
// and the LIVE SelectionPort (vertex → replaceVertexSelection, body → setActiveFeature)
// into the dispatcher.
//
// This spec LOCKS the挙動 end to end through the REAL built composite:
//   1. commit one 面 (face) with four DISTINCT screen clicks (the HB-7 path), so its
//      vertices live at known SCREEN positions under the live camera;
//   2. enter 編集モード (no tool — plain selection), real-click ONE known vertex's
//      screen position → assert app-active-vertex is non-empty (THAT vertex selected);
//   3. real-click the face BODY centre → assert app-active-feature is the face.
// A re-regression of the wiring (back to NOOP) reddens here even though the math
// stays green (the classic 教訓 5.7 失敗: logic exists but the UI never calls it).

import { test, expect } from '@playwright/test';

import {
  armVertexTool,
  addInputLayerBox,
  armAddAreaTool,
  commitOneFace,
  drawFace,
  enterEditMode,
  launchApp,
  squareCorners,
  DEFAULT_FACE_HALF,
} from './helpers';

test.describe('HB-15 — 編集モードで頂点/地物を実クリックして選択できる', () => {
  test('クリックした既知頂点が選択され、地物本体クリックで地物が選択される', async () => {
    const { app, page } = await launchApp();
    try {
      // The add + map input layers share the SAME client box (both inset:0 over the
      // map cell), so the corner SCREEN positions computed now stay valid after we
      // switch to 編集モード and click them on the map input layer (camera unchanged).
      // 入力層の box は「空白クリック」の座標にも使うので、面ツールを構えてから採る。
      await armAddAreaTool(page);
      const a = await addInputLayerBox(page);
      const cx = a.x + a.width / 2;
      const cy = a.y + a.height / 2;
      // Four DISTINCT corners of a ~240px square (the HB-7 path). The first corner is
      // the vertex we will later click in 編集モード.
      const corners = squareCorners(cx, cy, DEFAULT_FACE_HALF);
      // The add committed and selection re-resolved to the new face (教訓 5.11).
      const faceId = await drawFace(page, corners);
      expect(faceId.length).toBeGreaterThan(0);

      const activeFeature = page.getByTestId('app-active-feature');

      // 編集モード (plain selection). Click EMPTY space first to clear the post-commit
      // selection, so the subsequent vertex click is an unambiguous fresh selection.
      await enterEditMode(page);
      await page.mouse.click(a.x + 8, a.y + 8); // top-left empty corner of the map cell
      await expect(page.getByTestId('app-active-vertex')).toHaveText('');
      await armVertexTool(page); // 頂点を相手にするのは「頂点」の道具（B114）。

      // 1) Real-click the FIRST committed vertex's screen position. The live hit-test
      //    (頂点優先, screen-px grab radius) must resolve it → app-active-vertex non-empty.
      const [vx, vy] = corners[0]!;
      await page.mouse.click(vx, vy);
      await expect(page.getByTestId('app-active-vertex')).toHaveText(/\S/);
      // Its owner is the committed face (the vertex belongs to that leaf).
      await expect(page.getByTestId('app-active-vertex-owner')).toHaveText(faceId);

      // 2) Real-click the face BODY centre (away from any vertex). The leaf body
      //    hit-test must select the face as the active feature (FR-79).
      await page.mouse.click(cx, cy);
      await expect(activeFeature).toHaveText(faceId);
      // A body click selects the feature, not a vertex → vertex marker cleared.
      await expect(page.getByTestId('app-active-vertex')).toHaveText('');
    } finally {
      await app.close();
    }
  });

  // A2 / HB-15 回帰: the 経度シフト control was RELOCATED out of the map overlay to the
  // 上部バー (menu-bar row, ユーザー要望「経度シフトを上部表示に。現状の表示は邪魔」). The
  // original HB-15 bug — the bottom-left panel over the map (a `.map-area__overlay` child)
  // swallowed body clicks so 編集モードで地物本体をクリックしても選択できなかった — is now
  // IMPOSSIBLE BY CONSTRUCTION: the control no longer sits over the map input layer, so it
  // cannot intercept map clicks (教訓 5.14 重なる UI は入力層も設計する — here the overlap is
  // removed outright). This locks (a) the control is geometrically ABOVE the map area, and
  // (b) a click at the map's FORMER panel spot (bottom-left) reaches the map and clears the
  // selection — proving nothing intercepts there anymore.
  test('経度シフトは地図オーバーレイから撤去され地図クリックを奪わない (A2 / HB-15 回帰)', async () => {
    const { app, page } = await launchApp();
    try {
      // (a) The control lives in the 上部バー, NOT over the map: its box is at/above the
      // map area's top edge (no vertical overlap ⇒ it cannot cover any map click target).
      const control = page.getByTestId('longitude-shift');
      await expect(control).toBeVisible();
      const mapLayer = page.getByTestId('map-input-layer');
      const cBox = (await control.boundingBox())!;
      const mBox = (await mapLayer.boundingBox())!;
      expect(cBox.y + cBox.height).toBeLessThanOrEqual(mBox.y + 1);

      // (b) Behavioural: commit one face at the CENTRE, select it, then click the map's
      // BOTTOM-LEFT (where the old panel sat). With no overlay there, the click reaches the
      // empty map and CLEARS the selection (the HB-15 symptom would have blocked it).
      const { faceId, cx, cy } = await commitOneFace(page);
      const activeFeature = page.getByTestId('app-active-feature');

      // 編集モード, then re-select the centre face so the selection is non-empty.
      await enterEditMode(page);
      await page.mouse.click(cx, cy);
      await expect(activeFeature).toHaveText(faceId);

      // Click the map's bottom-left (the old 経度シフト panel location; empty now). The
      // click reaches the map and clears the selection — nothing intercepts there anymore.
      await page.mouse.click(mBox.x + 40, mBox.y + mBox.height - 40);
      await expect(activeFeature).toHaveText('');
    } finally {
      await app.close();
    }
  });
});
