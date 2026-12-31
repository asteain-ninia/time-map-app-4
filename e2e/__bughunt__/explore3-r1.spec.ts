// 不具合を探す探索。深さと規模を見る。6 段の入れ子、同じ面を 2 回続けて分割してからの結合、長い再生、多数の小さい
// 面を描いたままの移動と拡大（かかった時間も記録する）を通す。異常は失敗にせず、記録して続ける（explore-probes.ts）。


import { test, expect } from '@playwright/test';

import { launchApp, returnToViewMode, listedFeatureCount, textOf, tryCommitSquareFace } from '../helpers';
import { placeSquareScene, fitHalf, placeSquareGrid, readSceneBox } from './scene-layout';
import { createExploration, showSidebarTab } from './explore-probes';

import { commitExplorationFace } from './explore-add-flow';
import { saveExplorationSplit } from './explore-history';

const {
  anomalies,
  record,
  activeFeature,
  attachListeners,
  checkCamera,
  checkAnchorOrdering,
  armEditTool,
  diagFeatureCount,
  diagUnsaved,
  shot,
  checkFileMenu,
  checkParity,
  knifeSplitVertical,
  tryMerge,
  probePlayback,
  timeCamera,
} = createExploration('r3-1');

test.describe('BUGHUNT R3 — deep nesting / split×2→merge / long playback / large-count pan-zoom perf', () => {
  test('explore3-r1: deep forest, consecutive split then merge, timeline playback monotone, mass-feature perf', async () => {
    test.setTimeout(420_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await shot(page, 'boot');
      await checkCamera(page, 'boot');

      const inputLayer = page.getByTestId('map-input-layer');
      const unsaved0 = await diagUnsaved(page);
      if (unsaved0 !== 'なし') record('boot-dirty', `boot unsaved=${unsaved0} (expected なし)`);

      // =====================================================================
      // A. DEEP NESTING — chain of strictly-nested faces (forest depth).
      // =====================================================================
      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const countBeforeNest = await listedFeatureCount(page);
      const b = await readSceneBox(inputLayer);

      // Root face (large, centred), then shrinking children each inside the prior.
      // 入れ子は、地図の大きさから置き場を決める（中心に half=220 で置くと、下の角が下の道具の帯に乗ってクリックが
      // 落ちる）。half=150 でも 6 段の全部が入り（いちばん内側の half は約 29px）、角は区別できる。
      const DEPTH = 6;
      // 大きさは、地図に収まる最大まで縮める（下限を割ったら fitHalf が失敗する）。
      const nestHalf = fitHalf(b, 150, {
        avoidTopChrome: false,
        min: 100,
        name: 'r1-nest',
      });
      const nest = placeSquareScene(b, {
        fx: 0.5,
        fy: 0.42,
        half: nestHalf,
        avoidTopChrome: false, // pure-add phase — no tool guide mounts
        name: 'r1-nest',
      });
      let half = nestHalf;
      let level = 0;
      let previousNestId = '';
      for (; level < DEPTH; level += 1) {
        const res = await commitExplorationFace(page, record, nest.cx, nest.cy, half, {
          parentId: previousNestId,
          name: `nest-L${level}`,
        });
        if (res === 'conflict') {
          // A strictly-nested face should NOT conflict; record and dismiss.
          record('nest-conflict', `level ${level} paused on conflict modal (nested face should not conflict)`);
          await page.getByTestId('conflict-cancel').click().catch(() => undefined);
          break;
        }
        if (res === 'rejected') {
          record('nest-rejected', `level ${level} (half=${half}) rejected — nesting chain stopped`);
          break;
        }
        previousNestId = await activeFeature(page);
        await checkCamera(page, `nest-L${level}`);
        // Single-truth-source parity after EACH level.
        await returnToViewMode(page);
        await showSidebarTab(page, 'features');
        const list = await listedFeatureCount(page);
        const diag = await diagFeatureCount(page);
        if (Number.isFinite(diag) && diag !== list) {
          record('view-count-mismatch-nest', `level ${level}: feature-list=${list} diagnostics=${diag}`);
        }
        expect(list, 'nest-count including direct domains').toBe(countBeforeNest + 2 * level + 1);
        half = Math.round(half * 0.72); // each child strictly smaller → contained
      }
      await shot(page, 'deep-nest');
      const reachedDepth = level;
      expect(reachedDepth, 'r1 nesting must commit every level').toBe(DEPTH);
      record('nest-depth-reached', `committed a nesting chain of depth ${reachedDepth}`);

      // Anchor ordering on the deepest selected feature.
      await returnToViewMode(page);
      await showSidebarTab(page, 'properties');
      await checkAnchorOrdering(page, 'after-deep-nest');


      // =====================================================================
      // B. CONSECUTIVE KNIFE SPLITS → MERGE (合体).
      // =====================================================================
      // Fresh isolated face for the cuts/merge to operate on a clean target.
      // 分割する面のクリックが道具やサイドバーに落ちると、面が確定せず、あとの分割と結合が対象なしで素通りする。面と
      // 縦の切り口が地図に収まるように、大きさを地図に収まる最大まで縮める（下限を割ったら fitHalf が落ちる）。
      const sHalf = fitHalf(b, 80, { avoidTopChrome: true, pierceExtra: 40, min: 50, name: 'r1-split' });
      // A pierce only needs to clear the face's edges; keep the reach modest so the
      // cut endpoints stay inside the layer.
      const sReach = sHalf + 40;
      // RIGHT lane via the shared scene solver — clear of the centred nest
      // (x ≤ nest.cx+150+…) AND fully outside the bottom-centre tool-controls strip,
      // so the base's corners and the vertical pierce endpoints all land on canvas.
      const splitScene = placeSquareScene(b, {
        fx: 0.9,
        fy: 0.5,
        half: sHalf,
        pierce: sReach,
        avoidTopChrome: true, // knife guide mounts over this scene
        name: 'r1-split-base',
      });
      const sx = splitScene.cx;
      const sy = splitScene.cy;
      const baseRes = await tryCommitSquareFace(page, record, sx, sy, sHalf, { name: 'split-base' });
      if (baseRes === 'conflict') await page.getByTestId('conflict-cancel').click().catch(() => undefined);
      // 分割する面が確定しなければ、あとの分割と結合は対象なしで素通りする。素通りを合格と見誤らないように、ここで
      // 確かめる。
      if (baseRes !== 'committed') {
        record('split-base-not-committed', `split-base outcome=${baseRes} — knife/merge phase cannot run`);
      }
      expect(baseRes, 'split-base must commit so the knife-split×2→merge path is exercised').toBe('committed');
      await shot(page, 'split-base');

      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const countBeforeSplit = await listedFeatureCount(page);

      let splitsDone = 0;
      if (await armEditTool(page, 'knife')) {
        await page.getByTestId('knife-tool').waitFor({ state: 'attached', timeout: 4000 }).catch(() => {
          record('knife-chrome-missing', 'knife-tool chrome did not mount');
        });
        const kLayer = page.getByTestId('knife-input-layer');
        const kbox = await kLayer.boundingBox();
        if (kbox) {
          // Map (sx,sy) — they are screen coords already (same coordinate space).
          // First vertical cut down the middle.
          const r1 = await knifeSplitVertical(page, sx, sy, sReach, 'split-half-1');
          await shot(page, 'split-1');
          if (r1 === 'split') splitsDone += 1;
          else record('knife-split-1', `first split outcome=${r1}`);
          await checkCamera(page, 'after-split-1');

          await returnToViewMode(page);
          await showSidebarTab(page, 'features');
          const afterSplit1 = await listedFeatureCount(page);
          if (r1 === 'split') expect(afterSplit1, 'knife-split-1-count').toBe(countBeforeSplit + 1);

          // Second consecutive split: cut one of the halves HORIZONTALLY.
          if (await armEditTool(page, 'knife')) {
            // Target the LEFT half (sx - 55) with a horizontal pierce. Clamp the
            // pierce endpoints inside the layer so the cut clicks land on canvas
            // even when the base sits near the left edge.
            const hx = sx - 55;
            const hReach = sHalf;
            const hLeft = Math.max(b.x + 4, hx - hReach);
            const hRight = Math.min(b.x + b.width - 4, hx + hReach);
            await page.mouse.click(hx, sy);
            await page.waitForTimeout(70);
            await page.mouse.click(hLeft, sy); // left
            await page.mouse.click(hRight, sy); // right → horizontal pierce
            const cc = page.getByTestId('knife-confirm-cut');
            if (await cc.isVisible().catch(() => false)) {
              await cc.click();
              await page.waitForTimeout(140);
              if ((await page.getByTestId('knife-inheritor-modal-root').count()) > 0) {
                // A horizontal 2-point cut yields 2 pieces (knife-choose-0 / knife-choose-1). Pick piece 1;
                // assert it is present first.
                const choose1 = page.getByTestId('knife-choose-1');
                await expect(choose1).toBeVisible();
                await choose1.click();
                await page.getByTestId('knife-confirm-inheritor').click().catch(() => undefined);
                await page.waitForTimeout(120);
                if (await page.getByTestId('add-property-form').isVisible().catch(() => false)) {
                  if (await saveExplorationSplit(page, 'split-half-2', record)) splitsDone += 1;
                }
              } else {
                const msg = await textOf(page, 'knife-message');
                record('knife-split-2', `second split did not open inheritor modal; message="${msg}"`);
              }
            } else {
              record('knife-split-2-no-confirm', 'second cut produced no confirm-cut control');
            }
          }
          await shot(page, 'split-2');
          await checkCamera(page, 'after-split-2');
        }
      }

      await returnToViewMode(page);
      const countAfterSplits = await checkParity(page, 'splits');
      expect(countAfterSplits, 'knife-splits-count').toBe(countBeforeSplit + splitsDone);

      // --- MERGE (合体): re-combine two split siblings. Metamorphic: split∘merge
      //     drives the count back DOWN. -------------------------------------------
      if (splitsDone > 0 && (await armEditTool(page, 'merge'))) {
        await shot(page, 'merge-armed');
        // 分けた右の半分と、左の半分の下の片。
        const merged = await tryMerge(page, sx - 55, sy + 30, sx + 55, sy + 30);
        expect(merged, '隣り合う 2 つの片を結合できる').toBe('merged');
        await shot(page, 'merged');
        await checkCamera(page, 'after-merge');

        await returnToViewMode(page);
        const countAfterMerge = await checkParity(page, 'merge');
        expect(countAfterMerge, 'merge-count').toBe(countAfterSplits - 1);
      }

      // =====================================================================
      // C. LONG TIMELINE PLAYBACK — auto-advance several seconds, monotone gate.
      // =====================================================================
      await returnToViewMode(page);
      await probePlayback(page, 14);
      await checkCamera(page, 'after-playback');

      // =====================================================================
      // D. LARGE-FEATURE-COUNT PERF — grid of small non-overlapping faces, then
      //    pan/zoom hard while all are drawn; time the interaction burst.
      // =====================================================================
      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const countBeforeGrid = await listedFeatureCount(page);

      // A 5×5 grid of small squares offset so none overlap (avoids the conflict
      // modal). Step bigger than 2*half. The grid lives in the LEFT band — clear of
      // the centred nest (x ≥ nest.cx−150−10), the right-lane split scene, AND above
      // the bottom-centre controls strip — so all 25 cells' corner clicks land on canvas.
      const HALF = 20;
      const STEP = 60;
      const COLS = 5;
      const ROWS = 5;
      const gridBox = await readSceneBox(inputLayer);
      const { x: gx0, y: gy0 } = placeSquareGrid(gridBox, {
        half: HALF, step: STEP, cols: COLS, rows: ROWS, name: 'r1-grid',
      });
      let placed = 0;
      let gridConflicts = 0;
      for (let r = 0; r < ROWS; r += 1) {
        for (let c = 0; c < COLS; c += 1) {
          const gxc = gx0 + c * STEP;
          const gyc = gy0 + r * STEP;
          const res = await tryCommitSquareFace(page, record, gxc, gyc, HALF, { name: `grid-${r}-${c}` });
          if (r === 0 && c === 0) expect(res, 'grid-0-0 must commit').toBe('committed');
          if (res === 'committed') placed += 1;
          else if (res === 'conflict') {
            gridConflicts += 1;
            await page.getByTestId('conflict-cancel').click().catch(() => undefined);
          }
          // Spot-check coords mid-batch.
          if ((r * COLS + c) % 8 === 0) await checkCamera(page, `grid-${r}-${c}`);
        }
      }
      await shot(page, 'grid-placed');
      record('grid-placed', `placed ${placed}/${COLS * ROWS} grid faces (${gridConflicts} conflicts)`);

      await returnToViewMode(page);
      const countAfterGrid = await checkParity(page, 'grid');
      if (countAfterGrid !== countBeforeGrid + placed) {
        record('grid-count', `expected ${countBeforeGrid}+${placed}=${countBeforeGrid + placed}, got ${countAfterGrid}`);
      }
      record('total-feature-count', `total features now ${countAfterGrid}`);

      // --- PERF: pan + zoom burst over the dense scene; time each leg. ----------
      await returnToViewMode(page);
      await timeCamera(page, { featureCount: countAfterGrid, zoomIn: 16, reach: 500, zoomOut: 22 });

      // =====================================================================
      // SAVE→LOAD reachability + dirty flag (no native dialog fired).
      // =====================================================================
      const unsavedNow = await diagUnsaved(page);
      if (unsavedNow !== 'あり') record('dirty-not-set', `after edits unsaved=${unsavedNow} (expected あり)`);
      await returnToViewMode(page);
      await checkFileMenu(page);

      // Final parity + camera.
      await returnToViewMode(page);
      await checkParity(page, 'final');
      await checkCamera(page, 'final');
      await activeFeature(page);
      await shot(page, 'final');

      console.log(`BUGHUNT_SUMMARY: ${JSON.stringify(anomalies)}`);
      await expect(page.getByTestId('app-shell')).toBeVisible();
    } finally {
      await app.close();
    }
  });
});
