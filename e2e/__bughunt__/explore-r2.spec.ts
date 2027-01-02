// 不具合を探す探索。r1 と違う順で、鍵と道具の切り替えの繰り返し、3 段の入れ子、編集の道具でのクリック、時刻を範囲の
// 端まで動かす操作、取り消しとやり直しの繰り返し、移動と拡大を交互に行う操作を実行する。異常は失敗にせず、記録して
// 続ける（explore-probes.ts）。


import { test, expect, type Page } from '@playwright/test';

import {
  launchApp,
  leaveViewMode,
  enterEditMode,
  returnToViewModeRecording,
  armToolUnselected,
} from '../helpers';
import { placeSquareScene } from './scene-layout';
import { createExploration } from './explore-probes';


const { anomalies, record, activeFeature, attachListeners, shot, checkCamera, commitFace: commitRecordedFace } = createExploration('r2');

async function modeOf(page: Page): Promise<string> {
  return ((await page.getByTestId('app-mode').textContent()) ?? '').trim();
}

// 面を 1 つ確定し、選択中の地物の id を返す（選択が無ければ ''）。
async function commitFace(
  page: Page,
  cx: number,
  cy: number,
  half: number,
  parentIndex?: number,
): Promise<string> {
  return commitRecordedFace(page, cx, cy, half, parentIndex, handleConflictModalIfPresent);
}

// If the conflict-resolution modal is open, audit its row + policy labels for the
// blank-display-name defect, then cancel it so the backdrop stops intercepting.
async function handleConflictModalIfPresent(page: Page): Promise<boolean> {
  const root = page.getByTestId('conflict-modal-root');
  if ((await root.count()) === 0) return false;
  record('conflict-modal-opened', 'edit commit paused on the conflict-resolution modal');
  // Audit the policy radio labels (優先: <name>) for an empty feature name.
  const labels = page.getByTestId('policy-choice-option');
  const n = await labels.count();
  for (let i = 0; i < n; i += 1) {
    const txt = ((await labels.nth(i).textContent()) ?? '').trim();
    // Expected form "優先: <name>". An empty name leaves a trailing ":" / blank.
    if (/[:：]\s*$/.test(txt) || txt === '' || /優先[:：]\s*$/.test(txt)) {
      record('conflict-empty-policy-label', `policy radio label has no feature name: "${txt}"`);
    }
  }
  // Audit the row feature-name spans.
  const featSpans = page.getByTestId('conflict-row-features');
  const m = await featSpans.count();
  for (let i = 0; i < m; i += 1) {
    const txt = ((await featSpans.nth(i).textContent()) ?? '').trim();
    // Form "<a> ／ <b>"; either side blank => "／" with nothing around it.
    if (/^\s*／\s*$/.test(txt) || txt.replace(/／/g, '').trim() === '') {
      record('conflict-empty-row-label', `conflict row feature names blank: "${txt}"`);
    }
  }
  const cancel = page.getByTestId('conflict-cancel');
  if (await cancel.isVisible().catch(() => false)) await cancel.click();
  await root.waitFor({ state: 'detached', timeout: 4000 }).catch(() => {
    record('conflict-modal-stuck', 'conflict modal did not close after cancel');
  });
  return true;
}

test.describe('BUGHUNT R2 — deeper user-like exploration of the live composite', () => {
  test('explore: nested aggregation, edit tools, time edges, undo/redo, pan/zoom, save', async () => {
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
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;

      // --- Aggressive lock/tool cycling (no crashes, mode marker tracks) --------
      // `mode` は道具から導かれる。鍵を開けただけなら edit、面／線／点の道具を
      // 構えれば add、直す道具へ戻せばまた edit。往復するのは鍵と道具である。
      for (let i = 0; i < 2; i += 1) {
        await leaveViewMode(page);
        if ((await modeOf(page)) !== 'edit') record('mode-marker-mismatch', `expected edit after unlocking, got ${await modeOf(page)}`);
        for (const t of ['tool-add.point', 'tool-add.line', 'tool-add.area']) {
          const btn = page.getByTestId(t);
          if (await btn.isVisible()) await btn.click();
        }
        if ((await modeOf(page)) !== 'add') record('mode-marker-mismatch', `expected add, got ${await modeOf(page)}`);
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
        if ((await modeOf(page)) !== 'edit') record('mode-marker-mismatch', `expected edit, got ${await modeOf(page)}`);
      }
      await returnToViewModeRecording(page, record);
      await shot(page, 'mode-cycle');
      await checkCamera(page, 'mode-cycle');

      // --- Build a 3-level aggregation: GRAND > PARENT > CHILD -------------------
      const grandId = await commitFace(page, cx - 150, cy + 10, 100);
      await shot(page, 'grand-added');
      if (grandId === '') record('add-empty', 'grand face id empty after commit');

      const parentId = await commitFace(page, cx - 150, cy + 10, 60, 1);
      await shot(page, 'parent-added');
      if (parentId === grandId) record('id-collide', `parent id == grand id (${parentId})`);

      const childId = await commitFace(page, cx - 150, cy + 10, 30, 1);
      await shot(page, 'child-added');
      if (childId === parentId || childId === grandId) {
        record('id-collide', `child id collides (${childId})`);
      }
      await checkCamera(page, 'aggregation-built');

      // A second disjoint face elsewhere (for merge / multi-select interaction).
      const otherId = await commitFace(page, cx + 160, cy - 10, 70);
      await shot(page, 'other-added');
      if (otherId === '') record('add-empty', 'other face id empty after commit');

      // --- Edit-tool interaction: select / vertex / move / reparent / merge ------
      await enterEditMode(page);
      for (const t of [
        'tool-edit.select',
        'tool-edit.vertex',
        'tool-edit.move',
        'tool-edit.reparent',
        'tool-edit.merge',
      ]) {
        const btn = page.getByTestId(t);
        if (!(await btn.isVisible())) {
          record('edit-tool-missing', `${t} not visible in edit mode`);
          continue;
        }
        await btn.click();
        await expect(page.getByTestId('app-active-tool')).toHaveText(/\S/);
        // A click on a known face should not crash; selection should stay valid.
        await page.mouse.click(cx - 150, cy + 10);
        await activeFeature(page);
        await checkCamera(page, `edit-${t}`);
      }
      await shot(page, 'edit-tools');

      // --- 面の移動: 'other' の面を［動かす］で引く -------------------------------
      await page.getByTestId('tool-edit.move').click();
      await page.mouse.click(cx + 160, cy - 10); // select other face
      const beforeSel = await activeFeature(page);
      await page.mouse.move(cx + 160, cy - 10);
      await page.mouse.down();
      await page.mouse.move(cx + 190, cy + 20, { steps: 6 });
      await page.mouse.up();
      await handleConflictModalIfPresent(page);
      const afterSel = await activeFeature(page);
      if (beforeSel !== '' && afterSel === '') {
        record('move-lost-selection', `selection lost after move drag (was ${beforeSel})`);
      }
      await checkCamera(page, 'after-move-drag');
      await shot(page, 'move-drag');

      // --- Time scrubbing to range edges + round-trip (FR-68) -------------------
      await returnToViewModeRecording(page, record);
      const current = page.getByTestId('timeline-current');
      await expect(current).toBeVisible();
      const t0 = (await current.textContent())?.trim() ?? '';
      const fwd = page.getByRole('button', { name: '1年後へ進む' });
      const back = page.getByRole('button', { name: '1年前へ戻る' });
      // Step far forward, then far back; record any NaN / non-finite camera.
      for (let i = 0; i < 12; i += 1) {
        await fwd.click();
        await checkCamera(page, `time-fwd-${i}`);
      }
      const tFar = (await current.textContent())?.trim() ?? '';
      if (tFar === t0) record('time-step-noop', `12 forward steps did not change time (${t0})`);
      await shot(page, 'time-far-forward');
      for (let i = 0; i < 12; i += 1) {
        await back.click();
        await checkCamera(page, `time-back-${i}`);
      }
      const tHome = (await current.textContent())?.trim() ?? '';
      if (tHome !== t0) {
        record('time-roundtrip', `12 fwd + 12 back != identity: ${t0} -> ${tFar} -> ${tHome}`);
      }
      await shot(page, 'time-roundtrip');

      // --- Pan + zoom interleaving ---------------------------------------------
      await returnToViewModeRecording(page, record);
      const px0 = Number(await inputLayer.getAttribute('data-pan-x'));
      const py0 = Number(await inputLayer.getAttribute('data-pan-y'));
      const z0 = Number(await inputLayer.getAttribute('data-zoom'));
      // Pan
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx - 120, cy + 70, { steps: 8 });
      await page.mouse.up();
      const px1 = Number(await inputLayer.getAttribute('data-pan-x'));
      const py1 = Number(await inputLayer.getAttribute('data-pan-y'));
      if (px1 === px0 && py1 === py0) record('pan-noop', 'drag did not move camera pan hooks');
      // Zoom in then out (interleave a pan between)
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, -300);
      const zIn = Number(await inputLayer.getAttribute('data-zoom'));
      if (!(zIn > z0)) record('zoom-in-fail', `zoom did not increase: ${z0}->${zIn}`);
      await page.mouse.move(cx + 40, cy + 40);
      await page.mouse.down();
      await page.mouse.move(cx + 120, cy - 60, { steps: 6 });
      await page.mouse.up();
      await page.mouse.wheel(0, 600);
      const zOut = Number(await inputLayer.getAttribute('data-zoom'));
      if (!(zOut < zIn)) record('zoom-out-fail', `zoom did not decrease: ${zIn}->${zOut}`);
      await checkCamera(page, 'after-pan-zoom');
      await shot(page, 'pan-zoom');

      // --- Repeated undo/redo metamorphic round-trips ---------------------------
      // 教訓 5.13: undo/redo are EDITING commands; must be in an editing mode.
      await enterEditMode(page);
      const canUndo = page.getByTestId('app-can-undo');
      const canRedo = page.getByTestId('app-can-redo');
      const u0 = (await canUndo.textContent())?.trim();
      if (u0 !== '1') record('undo-unavailable', `expected can-undo=1 after many edits, got ${u0}`);
      const featBefore = await activeFeature(page);

      // Undo several times, recording history flips + NaN gating each step.
      let undos = 0;
      for (let i = 0; i < 4; i += 1) {
        if ((await canUndo.textContent())?.trim() !== '1') break;
        await page.keyboard.press('Control+z');
        await page.waitForTimeout(150);
        undos += 1;
        await checkCamera(page, `undo-${i}`);
        await activeFeature(page);
      }
      if (undos === 0) record('undo-noop', 'no undo steps executed despite can-undo=1');
      const redoAfterUndo = (await canRedo.textContent())?.trim();
      if (undos > 0 && redoAfterUndo !== '1') {
        record('redo-unavailable', `after ${undos} undos can-redo=${redoAfterUndo} (undo may not have run)`);
      }
      await shot(page, 'after-undos');

      // Redo the same number of times; selection / camera must stay finite.
      for (let i = 0; i < undos; i += 1) {
        if ((await canRedo.textContent())?.trim() !== '1') break;
        await page.keyboard.press('Control+y');
        await page.waitForTimeout(150);
        await checkCamera(page, `redo-${i}`);
        await activeFeature(page);
      }
      const featAfter = await activeFeature(page);
      // op∘逆op metamorphic: undo*n then redo*n should restore a valid selection.
      if (featBefore !== '' && featAfter === '') {
        record('redo-lost-selection', `undo*${undos} -> redo*${undos} lost selection (was ${featBefore})`);
      }
      await shot(page, 'after-redos');
      await checkCamera(page, 'after-undo-redo');
      await handleConflictModalIfPresent(page);

      // --- Knife split full live flow (fresh target) ----------------------------
      // 分割する面は、いまの地図の大きさから置き場を決め、切り口の両端が下の道具の帯にかからないようにする。右端
      // （fx≈0.92）に置くので、中央の 3 段の入れ子とも、動かした面とも重ならない。
      const splitScene = placeSquareScene(b, {
        fx: 0.92,
        fy: 0.5,
        half: 85,
        pierce: 85 + 24,
        avoidTopChrome: true,
        name: 'r2-split-target',
      });
      const splitTarget = await commitFace(page, splitScene.cx, splitScene.cy, 85);
      await shot(page, 'split-target-added');
      if (splitTarget === '') record('add-empty', 'split target empty after commit');
      await enterEditMode(page);
      const knifeBtn = page.getByTestId('tool-edit.knife');
      if (await knifeBtn.isVisible()) {
        await armToolUnselected(page, 'edit.knife');
        const knifeLayer = page.getByTestId('knife-input-layer');
        if (await knifeLayer.isVisible().catch(() => false)) {
          await page.mouse.click(splitScene.cx, splitScene.cy); // select target
          await page.mouse.click(splitScene.cx + 2, splitScene.cutTopY); // cut start above
          await page.mouse.click(splitScene.cx - 3, splitScene.cutBottomY); // cut end below
          const cutCount = page.getByTestId('knife-cut-count');
          const cc = (await cutCount.textContent())?.trim();
          if (cc !== '2') record('knife-cut-count', `expected 2 cut points, got ${cc}`);
          await shot(page, 'knife-cut');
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
              if (await saveBtn.isVisible().catch(() => false)) await saveBtn.click();
            }
            await handleConflictModalIfPresent(page);
            await shot(page, 'knife-after-confirm');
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
      await shot(page, 'after-split');

      // --- Property / anchor panel observability (selection valid) --------------
      await enterEditMode(page);
      await page.getByTestId('tool-edit.select').click();
      await page.mouse.click(cx - 150, cy + 10);
      const selForPanel = await activeFeature(page);
      // The anchor section, if rendered, should not show NaN/undefined times.
      const anchorText = await page
        .getByTestId('anchor-list')
        .textContent()
        .catch(() => null);
      if (anchorText !== null && /NaN|Infinity|undefined/.test(anchorText)) {
        record('anchor-malformed', `anchor list text contains bad token: ${anchorText.slice(0, 120)}`);
      }
      await shot(page, 'property-panel');
      if (selForPanel === '') record('select-empty', 'selecting a known face yielded empty selection');

      // --- File command reachability (no native dialog; assert hook presence) ---
      // The menu bar may not be present offscreen; just confirm the FileOps marker
      // path did not error and the shell is intact.
      await returnToViewModeRecording(page, record);
      await shot(page, 'final');
      await activeFeature(page);
      await checkCamera(page, 'final');

      console.log(`BUGHUNT_SUMMARY: ${JSON.stringify(anomalies)}`);
      await expect(page.getByTestId('app-shell')).toBeVisible();
    } finally {
      await app.close();
    }
  });
});
