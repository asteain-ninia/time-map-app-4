// BUGHUNT R3 (explore3-r2) — e2e exploration (discovery-only). Drives the REAL
// built Electron composite "like a user" through an operation plan deliberately
// UNTOUCHED by explore-r1..r4 / explore2-r1..r4 / explore3-r1. Prior rounds
// covered: conflict modal / settings / save-load reachability / undo連打 /
// zoom-pan / single knife split / single parent-child / search / time-edges /
// vertex+move single drag / longitude / context-menu / anchor-mode AND (r3-1)
// deep-nest count-parity + split×2→merge + playback monotone + grid perf.
//
// THIS round (r3-2) goes after STRUCTURE MUTATION + EDIT-IN-PLACE + STRESS that
// r3-1 did not touch:
//
//   A. DEEP NEST → REPARENT RESTRUCTURE (所属変更, edit.reparent). Build a deep
//      parent→child→grandchild chain, then arm 所属変更 and try to move a deep
//      descendant under a DIFFERENT ancestor. Gates: forest stays valid (地物一覧
//      count == 診断 feature-count — single truth source — across the move),
//      selection stays valid, NO console.error/NaN, the reparent导线 never strands
//      a stuck modal. (派生集約=子の和 is checked via the diag count staying a
//      consistent single source before/after; a structural restructure must not
//      invent or drop features.)
//   B. VERTEX EDIT ON A NESTED INNER RING (edit.vertex). Select an inner nested
//      face and DRAG one of its vertices inward/outward. Gates: coords finite
//      after the drag (data-pan/zoom + readouts), selection retained, the drag
//      does not desync 地物一覧 vs 診断, no NaN in anchor rows. (non-自己交差 /
//      包含妥当 are exercised by the live geometry validators — a violation would
//      surface as add/edit-rejected or a console.error, which we gate.)
//   C. CONTINUOUS KNIFE SPLITS (3 in a row) → MERGE CHAIN, with metamorphic
//      undo∘op. Split one isolated face THREE times consecutively, screenshot
//      each, then MERGE siblings back. Gates: each split grows count by 1; merge
//      shrinks it; UNDO after the last split must flip can-redo to 1 and move the
//      count back (undo∘op ≈ identity on count); coords finite throughout.
//   D. LONG TIMELINE PLAYBACK + ANCHOR ORDERING. Fast 再生速度, ▶ for several
//      seconds sampling timeline-current, ⏸. Gates: current never NaN/Infinity &
//      MONOTONE non-decreasing while playing; pause clears aria-pressed; anchor
//      rows on the selected feature stay ascending / non-overlapping / NaN-free.
//   E. LARGE-COUNT PAN/ZOOM/DRAW PERF + UNDO STORM. Commit a grid of small
//      non-overlapping faces, time a hard pan/zoom burst over the dense scene
//      (jank proxy), then fire an UNDO STORM and confirm history + count behave
//      and stay finite. Save→load reachability + dirty flag at the end.
//
// STRICT GATE: any console.error, React warning, unhandled rejection, or
// NaN/Infinity in the live data-* hooks / readouts is recorded as a finding (the
// test does NOT crash on them). Anomalies surface via console.log("BUGHUNT:...")
// and a final BUGHUNT_SUMMARY JSON line. Each step screenshots into
// screenshots/__bughunt__/r3-2-*.png (read back for visual anomaly判定).
//
// INVARIANTS gated after each op (recorded, not crashed):
//   - 座標に NaN/Infinity 無し (data-pan-x/y, data-zoom on map-input-layer)
//   - 選択が常に有効 (active-feature id: no NaN/undefined/null)
//   - 階層森: 地物一覧 count == 診断 feature-count (single truth source) per step
//   - 錨列の昇順・非重複 (anchor rows time-sorted, non-overlapping, NaN-free)
//   - knife split: +1 per cut; merge: -1; undo∘op moves count back (metamorphic)
//   - playback: timeline-current monotone non-decreasing & finite while playing
//   - save→load reachability + dirty flag (no native dialog fired)


import { test, expect } from '@playwright/test';

import { launchApp, returnToViewMode, listedFeatureCount, tryCommitSquareFace } from '../helpers';
import { SCENE_MARGIN, placeSquareScene, fitHalf } from './scene-layout';
import { createExploration, showSidebarTab, confirmMergeOptions } from './explore-probes';

import { commitExplorationFace } from './explore-add-flow';

const {
  anomalies,
  record,
  activeFeature,
  attachListeners,
  checkCamera,
  checkAnchorOrdering,
  armEditTool,
  diagUnsaved,
  checkParity,
  knifeSplitVertical,
  shot,
  clearStuckModals,
  checkFileMenu,
  probePlayback,
  timeCamera,
} = createExploration('r3-2');

test.describe('BUGHUNT R3-2 — deep-nest reparent / nested vertex-edit / split×3→merge+undo / playback+anchors / mass perf+undo-storm', () => {
  test('explore3-r2: reparent restructure, nested vertex drag, consecutive splits then merge with undo, long playback monotone, mass-feature perf + undo storm', async () => {
    test.setTimeout(480_000);
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await shot(page, 'boot');
      await checkCamera(page, 'boot');

      const inputLayer = page.getByTestId('map-input-layer');
      const box = await inputLayer.boundingBox();
      expect(box).not.toBeNull();
      const b = box!;

      const unsaved0 = await diagUnsaved(page);
      if (unsaved0 !== 'なし') record('boot-dirty', `boot unsaved=${unsaved0} (expected なし)`);

      // =====================================================================
      // A. DEEP NEST → REPARENT RESTRUCTURE (所属変更, edit.reparent).
      // =====================================================================
      const countBeforeNest = await checkParity(page, 'before-nest');

      // 第7工程: the nest is placed from the LIVE box via the shared scene solver —
      // the old centre anchor with half=210 dropped its bottom corners onto the
      // map-anchored bottom-centre tool-controls strip. half=150 keeps the FULL
      // depth-5 chain (L4 half ≈ 36px); depth semantics unchanged. The reparent /
      // vertex phases below are nest-relative and follow automatically.
      const DEPTH = 5;
      // UI 再設計 増分 1: シェルに行が増えて地図セルが縦に縮んだ（オプションバー 40px ＋状態行 22→
      // 28px ＋ アプリバーの折り返し）。**要求した大きさをそのまま使わず、その領域に収まる
      // 最大値まで縮小する**。こうしておけば、以後シェルの高さが変わるたびにここの数値を修正せずに
      // 済む（下限を割ったら fitHalf が失敗する）。
      const nestHalf = fitHalf(b, 150, {
        avoidTopChrome: false,
        min: 100,
        name: 'r2-nest',
      });
      const nest = placeSquareScene(b, {
        fx: 0.5,
        fy: 0.42,
        half: nestHalf,
        avoidTopChrome: false, // pure-add phase — no tool guide mounts
        name: 'r2-nest',
      });
      const ncx = nest.cx;
      const ncy = nest.cy;
      let half = nestHalf;
      let level = 0;
      let previousNestId = '';
      for (; level < DEPTH; level += 1) {
        const res = await commitExplorationFace(page, record, ncx, ncy, half, {
          parentId: previousNestId,
          name: `nest-L${level}`,
        });
        if (res === 'conflict') {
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
        const list = await checkParity(page, `nest-L${level}`);
        expect(list, 'nest-count including direct domains').toBe(countBeforeNest + 2 * level + 1);
        half = Math.round(half * 0.7);
      }
      await shot(page, 'deep-nest');
      const reachedDepth = level;
      record('nest-depth-reached', `committed a nesting chain of depth ${reachedDepth}`);

      const countAfterNest = await checkParity(page, 'after-nest');

      // --- REPARENT: arm 所属変更, select the deepest face, then click a different
      //     ancestor as the new parent. The forest must stay valid & count-stable.
      if (await armEditTool(page, 'reparent')) {
        await shot(page, 'reparent-armed');
        // The deepest faces are concentric around (cx,cy). Click near the centre to
        // pick up the smallest (deepest) face, then click further out (a shallower
        // ancestor ring) to retarget its parent. Re-using the live导线 (no bypass).
        await page.mouse.click(ncx, ncy); // pick deepest (centre)
        const selBefore = await activeFeature(page);
        await page.waitForTimeout(90);
        // Click an outer ring offset to nominate a different ancestor.
        await page.mouse.click(ncx + Math.round(half * 1.4), ncy);
        await page.waitForTimeout(120);
        // A reparent may surface a confirm/conflict; recover without crashing.
        if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
          record('reparent-conflict', 'reparent surfaced conflict modal');
          await page.getByTestId('conflict-cancel').click().catch(() => undefined);
        }
        await clearStuckModals(page, 'after-reparent');
        const selAfter = await activeFeature(page);
        if (selBefore !== '' && selAfter === '') {
          record('reparent-lost-selection', `selection lost after reparent (was ${selBefore})`);
        }
        await checkCamera(page, 'after-reparent');
        await shot(page, 'reparented');
        const countAfterReparent = await checkParity(page, 'after-reparent');
        // This phase only PICKS target + parent (two clicks) and never presses
        // reparent-confirm, so no commit happens and the count must stay stable.
        // NOTE (triage 2026-07-19): a COMMITTED reparent is NOT count-stable in
        // general — the affiliation commit normalises shaped-leaf-with-children
        // ancestors via FR-36/FR-37 (one 直轄領 per promoted ancestor, +(depth-1)
        // over an add-built nest). explore3-r3 drives the confirm button and
        // gates that invariant; here stability only asserts "picks don't commit".
        if (countAfterReparent !== countAfterNest) {
          record('reparent-count-change', `reparent picks (no confirm) changed feature count ${countAfterNest} -> ${countAfterReparent} (picking alone must not commit/restructure)`);
        }
      }

      // Anchor ordering on the currently-selected feature.
      await returnToViewMode(page);
      await showSidebarTab(page, 'properties');
      await checkAnchorOrdering(page, 'after-reparent');

      // =====================================================================
      // B. VERTEX EDIT ON A NESTED INNER RING (edit.vertex).
      // =====================================================================
      if (await armEditTool(page, 'vertex')) {
        await shot(page, 'vertex-armed');
        // Select an inner nested face (centre), then drag a corner of it. The inner
        // faces are concentric; the deepest face corner sits near (cx±halfInner).
        // half currently holds the NEXT (un-committed) shrink; recompute the last
        // committed inner half from the depth reached.
        let innerHalf = 150; // 第7工程: tracks the nest's new L0 half
        for (let i = 1; i < reachedDepth; i += 1) innerHalf = Math.round(innerHalf * 0.7);
        await page.mouse.click(ncx, ncy); // select the deepest face
        const vSelBefore = await activeFeature(page);
        // Grab its top-left corner and drag it inward (smaller) — must stay a valid
        // simple polygon contained by its parent (live validators gate self-cross).
        const vx = ncx - innerHalf;
        const vy = ncy - innerHalf;
        await page.mouse.move(vx, vy);
        await page.mouse.down();
        await page.mouse.move(vx + 18, vy + 18, { steps: 6 });
        await page.mouse.up();
        await page.waitForTimeout(140);
        if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
          record('vertex-conflict', 'vertex drag surfaced conflict modal');
          await page.getByTestId('conflict-cancel').click().catch(() => undefined);
        }
        await clearStuckModals(page, 'after-vertex-drag');
        const vSelAfter = await activeFeature(page);
        if (vSelBefore !== '' && vSelAfter === '') {
          record('vertex-lost-selection', `selection lost after vertex drag (was ${vSelBefore})`);
        }
        await checkCamera(page, 'after-vertex-drag');
        await shot(page, 'vertex-dragged');
        await checkParity(page, 'after-vertex-drag');
        // Try an OUTWARD drag on the same vertex toward the parent edge — a stress
        // that could push it to (or past) containment / self-crossing limits.
        await page.mouse.move(vx + 18, vy + 18);
        await page.mouse.down();
        await page.mouse.move(vx - 40, vy - 40, { steps: 6 });
        await page.mouse.up();
        await page.waitForTimeout(140);
        if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
          record('vertex-conflict-out', 'outward vertex drag surfaced conflict modal');
          await page.getByTestId('conflict-cancel').click().catch(() => undefined);
        }
        await clearStuckModals(page, 'after-vertex-out');
        await checkCamera(page, 'after-vertex-out');
        await shot(page, 'vertex-out');
        await checkParity(page, 'after-vertex-out');
      }

      // =====================================================================
      // C. CONTINUOUS KNIFE SPLITS (3 in a row) → MERGE + UNDO metamorphic.
      // =====================================================================
      // UI 再設計 増分 1: 地図セルが縦に縮んだので、要求した大きさをその箱で成り立つ
      // 最大値まで落とす（下限を割ったら fitHalf が落ちる）。
      const sHalf = fitHalf(b, 78, { avoidTopChrome: true, pierceExtra: 40, min: 50, name: 'r2-split' });
      const sReach = sHalf + 40;
      // 第7工程: RIGHT lane via the shared scene solver — clear of the centred nest
      // AND fully outside the bottom-centre tool-controls strip, so the base's
      // corners and every vertical pierce endpoint land on canvas.
      const splitScene = placeSquareScene(b, {
        fx: 0.9,
        fy: 0.5,
        half: sHalf,
        pierce: sReach,
        avoidTopChrome: true, // knife guide mounts over this scene
        name: 'r2-split-base',
      });
      const sx = splitScene.cx;
      const sy = splitScene.cy;
      const baseRes = await tryCommitSquareFace(page, record, sx, sy, sHalf, { name: 'split-base' });
      if (baseRes === 'conflict') await page.getByTestId('conflict-cancel').click().catch(() => undefined);
      if (baseRes !== 'committed') {
        record('split-base-not-committed', `split-base outcome=${baseRes} — knife/merge phase cannot run`);
      }
      expect(baseRes, 'split-base must commit so the knife-split×3→merge path is exercised').toBe('committed');
      await shot(page, 'split-base');

      const countBeforeSplit = await checkParity(page, 'before-splits');

      let splitsDone = 0;
      // Three consecutive splits, each on the latest left-most piece. We re-arm the
      // knife each time (a fresh selection per cut) and pierce vertically at a
      // shifting x so each cut lands on a real piece.
      const cutXs = [sx, sx - 36, sx - 18];
      for (let s = 0; s < cutXs.length; s += 1) {
        if (!(await armEditTool(page, 'knife'))) break;
        await page.getByTestId('knife-tool').waitFor({ state: 'attached', timeout: 4000 }).catch(() => {
          record('knife-chrome-missing', `knife-tool chrome did not mount (cut ${s})`);
        });
        const kx = Math.max(b.x + sReach + 6, Math.min(b.x + b.width - sReach - 6, cutXs[s] ?? sx));
        const r = await knifeSplitVertical(page, kx, sy, sReach, `split-${s + 1}`);
        await shot(page, `split-${s + 1}`);
        if (r === 'split') splitsDone += 1;
        else record('knife-split', `cut ${s + 1} outcome=${r}`);
        await checkCamera(page, `after-split-${s + 1}`);
        const afterCut = await checkParity(page, `after-split-${s + 1}`);
        expect(afterCut, 'knife-split-count (only committed splits)').toBe(countBeforeSplit + splitsDone);
        await clearStuckModals(page, `after-split-${s + 1}`);
      }
      record('splits-done', `completed ${splitsDone}/${cutXs.length} consecutive splits`);

      const countAfterSplits = await checkParity(page, 'after-splits');

      // --- UNDO after the last split: undo∘op ≈ identity (count moves back). -----
      if (splitsDone > 0) {
        await armEditTool(page, 'select'); // undo/redo are editing commands (教訓 5.13)
        const canUndo = page.getByTestId('app-can-undo');
        const canRedo = page.getByTestId('app-can-redo');
        const u0 = ((await canUndo.textContent()) ?? '').trim();
        if (u0 !== '1') record('undo-unavailable', `expected can-undo=1 after splits, got ${u0}`);
        await page.keyboard.press('Control+z');
        await page.waitForTimeout(180);
        const redoAfter = ((await canRedo.textContent()) ?? '').trim();
        if (redoAfter !== '1') {
          record('undo-no-redo', `Ctrl+Z after split did not enable redo (can-redo=${redoAfter})`);
        }
        await checkCamera(page, 'after-undo-split');
        const countAfterUndo = await checkParity(page, 'after-undo-split');
        // Metamorphic: undoing the last split should reduce the count by 1 from the
        // post-split total (back toward the pre-cut value).
        if (countAfterUndo >= countAfterSplits) {
          record('undo-no-reduction', `undo did not reduce count: after-splits=${countAfterSplits} after-undo=${countAfterUndo}`);
        } else {
          record('undo-reduced', `undo moved count ${countAfterSplits} -> ${countAfterUndo}`);
        }
        // Redo it back: op∘逆op ≈ identity.
        await armEditTool(page, 'select');
        await page.keyboard.press('Control+y').catch(() => undefined);
        await page.waitForTimeout(180);
        const countAfterRedo = await checkParity(page, 'after-redo-split');
        if (countAfterRedo !== countAfterSplits) {
          record('redo-not-identity', `redo did not restore count: expected ${countAfterSplits}, got ${countAfterRedo}`);
        }
        await shot(page, 'undo-redo-split');
      }

      // --- MERGE (合体): re-combine two split siblings → count shrinks. ----------
      const countBeforeMerge = await checkParity(page, 'before-merge');
      if (splitsDone > 0 && (await armEditTool(page, 'merge'))) {
        await shot(page, 'merge-armed');
        // bughunt3 fix: the 結合 tool now collects targets by click then commits via
        // its OWN 結合を確定 button (data-testid merge-confirm), mirroring the knife's
        // 分断線を確定 (the domain runs validateMergePreconditions at confirm, 教訓 5.26).
        // Click two adjacent split-sibling faces to toggle them into the target set.
        await page.mouse.click(sx - 50, sy + 28);
        await page.waitForTimeout(70);
        await page.mouse.click(sx + 50, sy + 28);
        await page.waitForTimeout(120);
        const mergeConfirm = page.getByTestId('merge-confirm');
        if (
          (await mergeConfirm.isVisible().catch(() => false)) &&
          (await mergeConfirm.isEnabled().catch(() => false))
        ) {
          await mergeConfirm.click().catch(() => undefined);
          await page.waitForTimeout(220);
          // FR-52: merge-confirm opens the options dialog; 確定 with the seeded
          // defaults runs the merge (this probe asserts the count drops below).
          await confirmMergeOptions(page);
          if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
            await page.getByTestId('conflict-cancel').click().catch(() => undefined);
          }
        } else {
          const msg = ((await page.getByTestId('merge-message').textContent().catch(() => '')) ?? '').trim();
          if (msg) record('merge-flow-note', `merge produced message="${msg}"`);
          else record('merge-flow-note', 'merge-confirm not enabled (fewer than 2 valid targets resolved)');
        }
        await clearStuckModals(page, 'after-merge');
        await shot(page, 'merged');
        await checkCamera(page, 'after-merge');
        const countAfterMerge = await checkParity(page, 'after-merge');
        if (countAfterMerge >= countBeforeMerge) {
          record('merge-no-reduction', `merge did not reduce count: before=${countBeforeMerge} after=${countAfterMerge} (merge may be a no-op / not wired)`);
        } else {
          record('merge-reduced', `merge reduced count ${countBeforeMerge} -> ${countAfterMerge}`);
        }
      }

      // =====================================================================
      // D. LONG TIMELINE PLAYBACK + ANCHOR ORDERING.
      // =====================================================================
      await returnToViewMode(page);
      await probePlayback(page, 16);
      await checkCamera(page, 'after-playback');

      // Anchor ordering on the selected feature after the playback scrub.
      await returnToViewMode(page);
      await showSidebarTab(page, 'properties');
      await checkAnchorOrdering(page, 'after-playback');

      // =====================================================================
      // E. LARGE-COUNT PAN/ZOOM/DRAW PERF + UNDO STORM.
      // =====================================================================
      const countBeforeGrid = await checkParity(page, 'before-grid');

      // 第7工程: the grid lives in the TOP-LEFT band — clear of the centred nest, the
      // right-lane split scene, and the bottom-centre controls strip — so every cell's
      // corner clicks land on canvas. 24 cells preserved (perf 規模は不変); STEP/HALF
      // shrink only the geometry (still non-overlapping: STEP > 2×HALF).
      const HALF = 18;
      const STEP = 50;
      const COLS = 6;
      const ROWS = 4;
      const gx0 = b.x + SCENE_MARGIN + HALF + 2;
      const gy0 = b.y + SCENE_MARGIN + HALF + 6;
      let placed = 0;
      let gridConflicts = 0;
      for (let r = 0; r < ROWS; r += 1) {
        for (let c = 0; c < COLS; c += 1) {
          const gxc = gx0 + c * STEP;
          const gyc = gy0 + r * STEP;
          const res = await tryCommitSquareFace(page, record, gxc, gyc, HALF, { name: `grid-${r}-${c}` });
          if (res === 'committed') placed += 1;
          else if (res === 'conflict') {
            gridConflicts += 1;
            await page.getByTestId('conflict-cancel').click().catch(() => undefined);
          }
          if ((r * COLS + c) % 8 === 0) await checkCamera(page, `grid-${r}-${c}`);
        }
      }
      await shot(page, 'grid-placed');
      record('grid-placed', `placed ${placed}/${COLS * ROWS} grid faces (${gridConflicts} conflicts)`);

      const countAfterGrid = await checkParity(page, 'after-grid');
      if (countAfterGrid !== countBeforeGrid + placed) {
        record('grid-count', `expected ${countBeforeGrid}+${placed}=${countBeforeGrid + placed}, got ${countAfterGrid}`);
      }
      record('total-feature-count', `total features now ${countAfterGrid}`);

      // --- PERF: pan + zoom burst over the dense scene; time each leg. ----------
      await returnToViewMode(page);
      await timeCamera(page, { featureCount: countAfterGrid, zoomIn: 18, reach: 600, zoomOut: 24 });

      // --- UNDO STORM: fire many undos, then verify history + finiteness. -------
      await armEditTool(page, 'select');
      const canUndo = page.getByTestId('app-can-undo');
      const stormCountBefore = await listedFeatureCount(page);
      let storm = 0;
      for (let i = 0; i < 12; i += 1) {
        if (((await canUndo.textContent()) ?? '').trim() !== '1') break;
        await page.keyboard.press('Control+z');
        await page.waitForTimeout(90);
        storm += 1;
        await checkCamera(page, `undo-storm-${i}`);
        await activeFeature(page);
      }
      record('undo-storm', `executed ${storm} undos; feature count ${stormCountBefore} -> ${await listedFeatureCount(page)}`);
      await clearStuckModals(page, 'after-undo-storm');
      await checkParity(page, 'after-undo-storm');
      await shot(page, 'undo-storm');

      // =====================================================================
      // SAVE→LOAD reachability + dirty flag (no native dialog fired).
      // =====================================================================
      const unsavedNow = await diagUnsaved(page);
      // After an undo storm the dirty flag may be either state; only flag if the
      // diagnostics value is malformed (the real invariant is single-source sanity).
      if (!/^(あり|なし)$/.test(unsavedNow)) record('dirty-malformed', `unsaved="${unsavedNow}"`);
      await returnToViewMode(page);
      await checkFileMenu(page);

      // Final parity + camera + selection.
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
