// 分割で、3 つ以上の片から引き継ぎ先を選べることを確かめる。開いた分断線が面の境界を 2k 回横切ると、k+1 片になる。
//   - 面を 1 つ作る。
//   - 分割のツールで、面の下の辺を 4 回横切る櫛形の線を描く（3 片になる）。
//   - 確定すると、引き継ぎ先を選ぶ画面に 3 つ以上の選択肢（knife-choose-0 / -1 / -2）が出る。
//   - 引き継ぎ先を選んで保存する。
//   - 地物の数が 1 増える（1 → 2）ことを一覧で確かめ、分けた地物の地図を撮る。
//
// 櫛形は、[0,10]² の正方形に対する世界座標 [-1,5],[5,5],[5,-1],[8,-1],[8,5],[11,5] を、確定した面の画面の矩形へ
// 写したもの。画面と世界の変換は一次式なので、横切り方（3 片になること）は変わらない。

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { test, expect } from '@playwright/test';

import {

  addInputLayerBox,

  armAddAreaTool,

  drawFace,

  enterEditMode,

  launchApp,

  returnToViewMode,

  squareCorners,
  listedFeatureCount,

  armToolUnselected,
} from './helpers';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shotDir = resolve(projectRoot, 'screenshots');
mkdirSync(shotDir, { recursive: true });

test.describe('HB3-5/19 — ナイフの n-way 片チューザ: コーム切断で k+1 片が実機で生成される', () => {
  test('面を1枚作り、4回境界を跨ぐコーム切断 → 継承先モーダルに3片 → 保存で 1→2 地物', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();

      // --- 1. Commit ONE face through the live add導線, capturing its on-screen box. ---
      // commitOneFace ではなく armAddAreaTool + drawFace を使うのは、面が描かれた
      // EXACT な画面矩形 (add-input-layer の rect) を掴んで、ナイフの対象クリックと
      // コーム切断の **両方** に使い回すため — 面の画面位置は横長ウィンドウでは
      // 地図中央より左なので、map-input-layer の中心から切断箱を導くと外れる。
      await armAddAreaTool(page);
      const fb = await addInputLayerBox(page);
      const cx = fb.x + fb.width / 2;
      const cy = fb.y + fb.height / 2;
      const HALF = 120; // the face spans [cx±120, cy±120] = world [0,10]² (24px / world unit).
      const U = (HALF * 2) / 10; // px per world unit.
      await drawFace(page, squareCorners(cx, cy, HALF));

      // The pre-split forest count (should be 1 top-level face).
      await returnToViewMode(page);
      const countBefore = await listedFeatureCount(page);
      expect(countBefore).toBe(1);

      // Map a probe world coord (square [0,10]²; centre = (5,5)) to a screen pixel.
      // Screen Y grows downward, world lat grows upward → flip lat. The comb's teeth
      // dip BELOW the bottom edge (world y < 0 → screen y > cy + HALF).
      const W = (wx: number, wy: number): { x: number; y: number } => ({
        x: cx + (wx - 5) * U,
        y: cy - (wy - 5) * U,
      });

      // The COMB / W cut: enter the LEFT edge mid-height, run in to x=5, dip down
      // THROUGH the bottom edge (tooth 1), run right under the face to x=8, come back
      // UP through the bottom edge (tooth 2), exit the RIGHT edge. FOUR boundary
      // crossings of the bottom edge ⇒ 2 interior chords ⇒ THREE pieces (the same
      // topology the domain __nway-probe locks). Endpoints sit clearly OUTSIDE the
      // face (world x = -1 / 11) so it is an honest outside→through→outside cut.
      const combWorld: ReadonlyArray<readonly [number, number]> = [
        [-1, 5],
        [5, 5],
        [5, -1],
        [8, -1],
        [8, 5],
        [11, 5],
      ];

      // --- 2. Arm the knife (edit mode → knife tool). 選択は外しておく。 ---
      await enterEditMode(page);
      const knifeTool = page.getByTestId('tool-edit.knife');
      await expect(knifeTool).toBeEnabled();
      await armToolUnselected(page, 'edit.knife');
      await expect(knifeTool).toHaveAttribute('aria-pressed', 'true');

      // --- 3. Select the face as the split target (click its body). ---
      const knifeInput = page.getByTestId('knife-input-layer');
      await expect(knifeInput).toBeVisible();
      await page.mouse.click(cx, cy);
      // HB3-6/18: selecting a knife target promotes it into the active selection.
      await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);

      // Diagnostic: the knife input layer rect (should overlap the face box). Logged so
      // a miss (face drawn off the cut box) is visible in the runner output.
      const kb = (await knifeInput.boundingBox())!;
      console.log(
        `KNIFE-NWAY: faceBox=(${fb.x},${fb.y},${fb.width},${fb.height}) ` +
          `knifeBox=(${kb.x},${kb.y},${kb.width},${kb.height}) cx=${cx} cy=${cy}`,
      );

      // --- 4. Draw the comb cut on the knife input layer (screen px). ---
      for (const [wx, wy] of combWorld) {
        const p = W(wx, wy);
        await page.mouse.click(p.x, p.y);
      }
      // Six points placed (no fixed-circle close — all teeth land outside the circle).
      await expect(page.getByTestId('knife-cut-count')).toHaveText(String(combWorld.length));
      await page.screenshot({ path: resolve(shotDir, 'knife-nway-cut.png') });

      // --- 5. Confirm the cut → the n-way inheritor modal. ---
      await page.getByTestId('knife-confirm-cut').click();

      // If the cut was rejected, surface why (fails the test loudly).
      const rejected = page.getByTestId('knife-rejected');
      if ((await rejected.count()) > 0) {
        const msg = ((await rejected.textContent()) ?? '').trim();
        throw new Error(`knife cut was rejected (expected a 3-piece split): ${msg}`);
      }

      const modal = page.getByTestId('knife-inheritor-modal-root');
      await expect(modal).toBeVisible();
      // THE n-way ASSERTION: a THIRD piece choice exists (knife-choose-2).
      await expect(page.getByTestId('knife-choose-0')).toBeVisible();
      await expect(page.getByTestId('knife-choose-1')).toBeVisible();
      await expect(page.getByTestId('knife-choose-2')).toBeVisible();
      await page.screenshot({ path: resolve(shotDir, 'knife-nway-modal.png') });

      // --- 6. Pick an inheritor (piece 0) + confirm + author the shared U23 default. ---
      await page.getByTestId('knife-choose-0').click();
      await expect(page.getByTestId('knife-choose-0')).toHaveAttribute('aria-pressed', 'true');
      await page.getByTestId('knife-confirm-inheritor').click();

      // The non-inherited pieces form one feature with one U23 property default (re-uses AddPropertyForm).
      // 入力は右パネルで受ける。地図の側の `knife-props` は見えない観測用なので、右パネルに出るフォームを待つ。
      await expect(page.getByTestId('add-property-form')).toBeVisible();
      await page.getByTestId('add-save').click();

      // --- 7. ASSERT the feature count grew by 1 (all remaining pieces form one feature). ---
      await returnToViewMode(page);
      await expect
        .poll(async () => listedFeatureCount(page), { timeout: 15_000 })
        .toBe(countBefore + 1);

      // Screenshot the map showing the two resulting features.
      await page.screenshot({ path: resolve(shotDir, 'knife-nway-two-features.png') });
    } finally {
      await app.close();
    }
  });
});
