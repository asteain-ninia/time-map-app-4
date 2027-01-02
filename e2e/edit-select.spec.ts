// 編集モードで、クリックした頂点と地物が選ばれることを確かめる。画面と世界の座標の変換が正しくても、App が地図の
// 入力へ本物の当たり判定と選択を渡していなければ、クリックは何も選ばない（教訓 5.7）。
//   1. 4 回のクリックで面を 1 つ作る（頂点が画面の決まった位置にある）。
//   2. 編集モードで 1 つの頂点の位置をクリック → その頂点が選ばれる（app-active-vertex）。
//   3. 面の真ん中をクリック → その面が選ばれる（app-active-feature）。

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

  // 経度シフトの操作は上部のバーにあり、地図の上に重ならない。地図の上に重なる部品は、下の面へのクリックを
  // 奪ってしまう（教訓 5.14）。(a) 操作が地図より上にあること、(b) 地図の左下をクリックすると地図に届いて選択が
  // 外れることを確認する。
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
      // BOTTOM-LEFT. The click reaches the empty map and CLEARS the selection.
      const { faceId, cx, cy } = await commitOneFace(page);
      const activeFeature = page.getByTestId('app-active-feature');

      // 編集モード, then re-select the centre face so the selection is non-empty.
      await enterEditMode(page);
      await page.mouse.click(cx, cy);
      await expect(activeFeature).toHaveText(faceId);

      // Click the map's bottom-left. The click reaches the map and clears the selection.
      await page.mouse.click(mBox.x + 40, mBox.y + mBox.height - 40);
      await expect(activeFeature).toHaveText('');
    } finally {
      await app.close();
    }
  });
});
