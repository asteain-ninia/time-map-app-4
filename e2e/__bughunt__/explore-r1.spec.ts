// 不具合を探す探索。鍵と道具の切り替え、面の追加・編集・分割・結合、時刻の移動、取り消しとやり直し、地図の移動と
// 拡大を、画面の操作だけで通す。異常は失敗にせず、記録して続ける（explore-probes.ts）。


import { test, expect } from '@playwright/test';

import { launchApp, leaveViewMode, returnToViewModeRecording, armToolUnselected } from '../helpers';
import { createExploration } from './explore-probes';


const {
  anomalies,
  record,
  activeFeature,
  shot,
  attachListeners,
  checkCamera,
  commitFace,
} = createExploration('r1');

test.describe('BUGHUNT R1 — user-like exploration of the live composite', () => {
  test('explore: mode/tool, add/edit/split/merge, time, undo/redo, pan/zoom, save', async () => {
    const { app, page } = await launchApp();
    attachListeners(page);
    try {
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await shot(page, 'boot');
      await checkCamera(page, 'boot');

      // --- Map geometry baseline -------------------------------------------------
      const inputLayer = page.getByTestId('map-input-layer');
      const box = await inputLayer.boundingBox();
      expect(box).not.toBeNull();
      const b = box!;
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;

      // --- Lock / tool switching round-trip ---------------------------------------
      // 往復するのは鍵（閉じる ⇄ 開ける）と道具（描く ⇄ 直す）。
      await leaveViewMode(page);
      await shot(page, 'tools-unlocked');
      for (const t of ['tool-add.point', 'tool-add.line', 'tool-add.area']) {
        const btn = page.getByTestId(t);
        if (await btn.isVisible()) {
          await btn.click();
          await expect(page.getByTestId('app-active-tool')).toHaveText(/\S/);
        }
      }
      await shot(page, 'tools-add');
      for (const t of [
        'tool-edit.select',
        'tool-edit.vertex',
        'tool-edit.move',
        'tool-edit.knife',
        'tool-edit.reparent',
        'tool-edit.merge',
      ]) {
        const btn = page.getByTestId(t);
        if (await btn.isVisible()) await btn.click();
      }
      await shot(page, 'tools-edit');
      // 鍵の往復: 閉めると道具は並んだまま押せなくなり、開ければまた押せる。
      const areaTool = page.getByTestId('tool-add.area');
      await returnToViewModeRecording(page, record);
      if (await areaTool.isEnabled()) {
        record('tool-enabled-while-locked', 'tool-add.area is still enabled while the map is locked');
      }
      await leaveViewMode(page);
      if (!(await areaTool.isEnabled())) {
        record('tool-disabled-after-unlock', 'tool-add.area is still disabled after unlocking');
      }
      await checkCamera(page, 'after-tool-switch');

      // --- Add a PARENT face -----------------------------------------------------
      const parentId = await commitFace(page, cx - 160, cy, 70);
      await shot(page, 'parent-added');
      await checkCamera(page, 'parent-added');
      if (parentId === '') record('add-parent-empty', 'parent face id empty after commit');

      // --- Add a CHILD face parented to the parent (aggregation) ------------------
      const childId = await commitFace(page, cx + 120, cy, 60, 1);
      await shot(page, 'child-added');
      if (childId === parentId) {
        record('child-id-collide', `child id == parent id (${childId})`);
      }

      // --- Time move forward / backward (FR-68) ----------------------------------
      // Leave any armed tool first so the transient input overlay does not eat the
      // timeline button click (observed: add-input-layer stays mounted after a save
      // commit because the area tool remains armed for repeated adds).
      await returnToViewModeRecording(page, record);
      const current = page.getByTestId('timeline-current');
      await expect(current).toBeVisible();
      const t0 = (await current.textContent())?.trim() ?? '';
      const fwd = page.getByRole('button', { name: '1年後へ進む' });
      await fwd.click();
      const t1 = (await current.textContent())?.trim() ?? '';
      if (t1 === t0) record('time-step-noop', `forward step did not change time (${t0})`);
      await shot(page, 'time-forward');
      const back = page.getByRole('button', { name: '1年前へ戻る' });
      await back.click();
      const t2 = (await current.textContent())?.trim() ?? '';
      if (t2 !== t0) {
        record('time-roundtrip', `forward then back != identity: ${t0} -> ${t1} -> ${t2}`);
      }
      await checkCamera(page, 'after-time');
      await shot(page, 'time-back');

      // --- Pan the camera (data-pan-x/y change) ----------------------------------
      await returnToViewModeRecording(page, record); // View mode: left-drag over the map pans the live camera
      const panBeforeX = Number(await inputLayer.getAttribute('data-pan-x'));
      const panBeforeY = Number(await inputLayer.getAttribute('data-pan-y'));
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + 140, cy + 90, { steps: 8 });
      await page.mouse.up();
      const panAfterX = Number(await inputLayer.getAttribute('data-pan-x'));
      const panAfterY = Number(await inputLayer.getAttribute('data-pan-y'));
      if (panAfterX === panBeforeX && panAfterY === panBeforeY) {
        record('pan-noop', 'drag did not move camera pan hooks');
      }
      await checkCamera(page, 'after-pan');
      await shot(page, 'pan');

      // --- Wheel zoom in/out -----------------------------------------------------
      const zBefore = Number(await inputLayer.getAttribute('data-zoom'));
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, -240);
      const zIn = Number(await inputLayer.getAttribute('data-zoom'));
      if (!(zIn > zBefore)) record('zoom-in-fail', `zoom did not increase: ${zBefore}->${zIn}`);
      await page.mouse.wheel(0, 240);
      const zOut = Number(await inputLayer.getAttribute('data-zoom'));
      if (!(zOut < zIn)) record('zoom-out-fail', `zoom did not decrease: ${zIn}->${zOut}`);
      await checkCamera(page, 'after-zoom');
      await shot(page, 'zoom');

      // --- Undo / redo via keyboard ----------------------------------------------
      // 教訓 5.13: EditUndo/EditRedo are EDITING commands, disabled in View mode.
      // We must be in an editing mode for the keyboard shortcut to actually run.
      await leaveViewMode(page);
      const canUndo = page.getByTestId('app-can-undo');
      const canRedo = page.getByTestId('app-can-redo');
      const undoBefore = (await canUndo.textContent())?.trim();
      if (undoBefore !== '1') {
        record('undo-unavailable', `expected can-undo=1 after edits, got ${undoBefore}`);
      }
      const featBeforeUndo = await activeFeature(page);
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(200);
      const redoAfter = (await canRedo.textContent())?.trim();
      if (undoBefore === '1' && redoAfter !== '1') {
        record(
          'redo-unavailable',
          `Ctrl+Z in edit mode did not enable redo (can-undo was ${undoBefore}, can-redo now ${redoAfter}) — undo may not have run`,
        );
      }
      await shot(page, 'after-undo');
      await checkCamera(page, 'after-undo');
      await activeFeature(page);
      await page.keyboard.press('Control+y');
      await page.waitForTimeout(150);
      const featAfterRedo = await activeFeature(page);
      await shot(page, 'after-redo');
      // op∘逆op metamorphic: undo then redo should restore the committed feature.
      if (featBeforeUndo !== '' && featAfterRedo === '') {
        record('redo-lost-selection', `undo->redo lost selection (was ${featBeforeUndo})`);
      }
      await checkCamera(page, 'after-redo');

      // --- Split (knife) a face: full live flow ----------------------------------
      // 先に全体表示へ戻す。上の移動でカメラが南へ 90px ぶん動いており、そのままだと地図の上のほうが緯度 90 度より北に
      // なる。そこへ打った頂点は断られる（`docs/現状.md` の緯度の検査）ので、頂点が 4 つそろわず、分割を始められない。
      await page.keyboard.press('Control+Home');
      await page.waitForTimeout(200);

      // Re-add a fresh face to split (state may have been mutated by undo/redo).
      await commitFace(page, cx, cy - 30, 90);
      await shot(page, 'split-target-added');
      await leaveViewMode(page);
      const knifeBtn = page.getByTestId('tool-edit.knife');
      if (await knifeBtn.isVisible()) {
        await armToolUnselected(page, 'edit.knife');
        const knifeLayer = page.getByTestId('knife-input-layer');
        if (await knifeLayer.isVisible().catch(() => false)) {
          await page.mouse.click(cx, cy - 30); // select the face
          await page.mouse.click(cx + 2, cy - 30 - 130); // cut start (outside, above)
          await page.mouse.click(cx - 3, cy - 30 + 130); // cut end (outside, below)
          const cutCount = page.getByTestId('knife-cut-count');
          if ((await cutCount.textContent())?.trim() !== '2') {
            record('knife-cut-count', `expected 2 cut points, got ${(await cutCount.textContent())?.trim()}`);
          }
          await shot(page, 'knife-cut-drawn');
          const confirm = page.getByTestId('knife-confirm-cut');
          if (await confirm.isVisible().catch(() => false)) {
            await confirm.click();
            // 2 点の切り口は 2 片になる（knife-choose-0 / knife-choose-1）。片 0 を選んで継承先を確定し、add-save で
            // 保存まで進めて、ダイアログと背面の覆いを次の手順の前に必ず閉じる。
            const choose0 = page.getByTestId('knife-choose-0');
            // 分割の確定は 1 フレーム描画してから実行される（進行表示のため）。押した直後はまだ継承先のダイアログが
            // 出ていないので、「今見えるか」だけを確認すると素通りし、あとから出たダイアログの背面の覆い
            // （`knife-backdrop`）が次の道具のボタンを塞ぐ。そのため表示されるまで待つ。断られた場合や競合で止まった
            // 場合は表示されないので、タイムアウトしたらそのまま先へ進む。
            await choose0.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => undefined);
            if (await choose0.isVisible().catch(() => false)) {
              await choose0.click();
              await page.getByTestId('knife-confirm-inheritor').click();
              const saveBtn = page.getByTestId('add-save');
              if (await saveBtn.isVisible().catch(() => false)) {
                await saveBtn.click();
              }
            }
            await shot(page, 'knife-after-confirm');
            // Record if the split paused on a conflict/sliver (a real anomaly class).
            if ((await page.getByTestId('knife-conflict-paused').count()) > 0) {
              record('knife-conflict-paused', 'split paused on conflict (seam sliver?)');
            }
            if ((await page.getByTestId('knife-rejected').count()) > 0) {
              const m = ((await page.getByTestId('knife-rejected').textContent()) ?? '').trim();
              record('knife-rejected', `split rejected: ${m}`);
            }
          }
        } else {
          record('knife-layer-missing', 'knife input layer never appeared');
        }
      }
      await checkCamera(page, 'after-split');
      await activeFeature(page);

      // --- Merge tool reachability ----------------------------------------------
      // 鍵を開けるだけでよい（冪等）。
      await leaveViewMode(page);
      const mergeBtn = page.getByTestId('tool-edit.merge');
      if (await mergeBtn.isVisible()) {
        await mergeBtn.click();
        await shot(page, 'merge-tool');
        await expect(page.getByTestId('app-active-tool')).toHaveText(/\S/);
      } else {
        record('merge-tool-missing', 'merge tool button not visible');
      }

      // --- Vertex edit + move tool reachability ----------------------------------
      for (const t of ['tool-edit.vertex', 'tool-edit.move', 'tool-edit.reparent']) {
        const btn = page.getByTestId(t);
        if (await btn.isVisible()) {
          await btn.click();
          // A select click somewhere on the map should not crash.
          await page.mouse.click(cx, cy - 30);
        }
      }
      await shot(page, 'edit-tools');
      await checkCamera(page, 'after-edit-tools');

      // --- Final state snapshot --------------------------------------------------
      await shot(page, 'final');
      await activeFeature(page);

      // Emit a machine-scrapeable summary of all anomalies.
       
      console.log(`BUGHUNT_SUMMARY: ${JSON.stringify(anomalies)}`);

      // The exploration itself must have reached the end with the shell intact.
      await expect(page.getByTestId('app-shell')).toBeVisible();
    } finally {
      await app.close();
    }
  });
});
