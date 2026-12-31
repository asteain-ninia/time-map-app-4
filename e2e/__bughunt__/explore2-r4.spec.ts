// 不具合を探す探索。explore2-r1 と同じ 5 つの題材を、別の手順で通す。3 面の重なりで重なりの解決のダイアログを出し、
// 取りやめてから解決する。設定で最小 > 最大のズームの範囲が断られてから、正しい範囲を入れる。未保存の印。月と日の
// 単位での時刻の移動と、取り消しの連打。端まで拡大してからの四方への移動。異常は失敗にせず、記録して続ける
// （explore-probes.ts）。


import { test, expect, type Locator, type Page } from '@playwright/test';

import { RAIL_STRINGS } from '../../src/ui/timeline/rail-strings';
import { APP_FIELD_STRINGS, PROJECT_FIELD_STRINGS } from '../../src/ui/settings/strings';

import {
  launchApp,
  enterEditMode,
  leaveViewMode,
  returnToViewMode,
  squareCorners,
  listedFeatureCount,
} from '../helpers';
import { assertClickable, fitHalf, maxFeasibleHalf, placeSquareScene } from './scene-layout';
import { createExploration, resolveEveryRow, showSidebarTab } from './explore-probes';

import { commitExplorationFace } from './explore-add-flow';
import { currentUndoFrame, stepExplorationHistory, COMMAND_LABEL_TEXT } from './explore-history';

const {
  anomalies,
  record,
  activeFeature,
  attachListeners,
  checkAnchorOrdering,
  clickMenuCommand,
  diagFeatureCount,
  shot,
  checkCamera,
  commitFaceMaybeConflict,
  gateConflictModal,
  checkFileMenu,
  checkParity,
} = createExploration('r2-4');

async function diagFields(page: Page): Promise<{ unsaved: string; time: string }> {
  if (!(await clickMenuCommand(page, 'help', 'help.diagnostics'))) return { unsaved: '?', time: '?' };
  await expect(page.getByTestId('diagnostics-panel')).toBeVisible();
  const unsaved = ((await page.getByTestId('diagnostics-unsaved').textContent()) ?? '').trim();
  const time = ((await page.getByTestId('diagnostics-current-time').textContent()) ?? '').trim();
  if (/NaN|Infinity|undefined/.test(time)) record('diag-time-malformed', `current-time="${time}"`);
  await page.getByTestId('diagnostics-panel-close').click().catch(() => undefined);
  await page.keyboard.press('Escape').catch(() => undefined);
  return { unsaved, time };
}

/**
 * 欄に値を入力して読み直す（教訓 §5.100）。入らなかった場合は所見として記録して偽を返す。値が
 * 入らないまま保存を押すと、「何も変えない保存が閉じた」ことを「受け付けた」と誤判定してしまう。
 */
async function fillChecked(input: Locator, value: string, label: string): Promise<boolean> {
  await input.fill(value).catch(() => undefined);
  const got = await input.inputValue().catch(() => '');
  if (got !== value) {
    record('settings-fill-lost', `${label}: typed ${value}, field reads "${got}"`);
    return false;
  }
  return true;
}

test.describe('BUGHUNT R2 — conflict(cancel+apply) / settings(invalid+valid) / time月日 / undo連打 / extreme pan', () => {
  test('explore2-r4: conflict cancel∘apply, settings reject, time fwd∘back identity, undo∘op identity, pan finite', async () => {
    test.setTimeout(300_000);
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

      const boot = await diagFields(page);
      if (boot.unsaved !== 'なし') record('boot-dirty', `boot unsaved=${boot.unsaved} (expected なし)`);

      // =====================================================================
      // 1. CONFLICT — three-face overlap; CANCEL path then APPLY path.
      // =====================================================================
      // 重なる 3 面は、地図の大きさから置き場を決める（地図の中心に置くと、2 枚目の下の角が下の道具の帯に乗って
      // クリックが落ちる）。重なり方は保ったまま、全体を地図に収まる大きさへ同じ比で縮める。200 は、縮める前の全体で
      // 中心からいちばん遠い点までの距離（|オフセット| + half）。
      const CLUSTER_REACH = 200;
      const clusterScale = Math.min(
        1,
        maxFeasibleHalf(b, { avoidTopChrome: false }) / CLUSTER_REACH,
      );
      const cs = (v: number): number => Math.round(v * clusterScale);
      const cluster = placeSquareScene(b, {
        fx: 0.5,
        fy: 0.42,
        half: cs(CLUSTER_REACH),
        avoidTopChrome: false,
        name: 'r4-conflict-cluster',
      });
      const clX = cluster.cx;
      const clY = cluster.cy;
      const clusterFaces = [
        [clX + cs(-60), clY + cs(-40), cs(110)],
        [clX + cs(90), clY + cs(60), cs(110)],
        [clX + cs(10), clY + cs(10), cs(130)],
      ] as const;
      const clusterCorners: ReadonlyArray<readonly [number, number]> = clusterFaces.flatMap(([fcx, fcy, half]) => [
        [fcx - half, fcy - half],
        [fcx + half, fcy - half],
        [fcx + half, fcy + half],
        [fcx - half, fcy + half],
      ]);
      assertClickable(b, clusterCorners, { avoidTopChrome: false, name: 'r4-conflict-cluster' });
      const f1 = await commitFaceMaybeConflict(page, ...clusterFaces[0]);
      if (f1 !== 'committed') record('conflict-setup', `first face: ${f1}`);
      await checkCamera(page, 'after-f1');
      const f2 = await commitFaceMaybeConflict(page, ...clusterFaces[1]);
      await shot(page, 'two-faces');
      if (f2 === 'conflict') {
        // The 2nd already overlaps the 1st; resolve+apply to set a clean base.
        await gateConflictModal(page, 'pre-conflict');
        await resolveEveryRow(page);
        const ap = page.getByTestId('conflict-apply');
        if (await ap.isEnabled().catch(() => false)) await ap.click();
        else await page.getByTestId('conflict-cancel').click().catch(() => undefined);
        await page.waitForTimeout(200);
      }

      // Domain count just before the cancel experiment.
      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const countBeforeCancel = await listedFeatureCount(page);

      // A THIRD face that straddles both -> should fire the conflict modal.
      const f3 = await commitFaceMaybeConflict(page, ...clusterFaces[2]);
      await shot(page, 'third-face-overlap');
      if (f3 === 'conflict') {
        record('conflict-modal-fired', 'three-face overlap真に paused on conflict modal');
        await gateConflictModal(page, 'cancel-conflict');
        await shot(page, 'conflict-modal-cancel');

        // --- CANCEL path: cancel must DISCARD the pending add (count unchanged).
        // Exercise the guide reshow toggle first (FR: re-show guide), if present.
        const reshow = page.getByTestId('conflict-guide-reshow');
        if (await reshow.isVisible().catch(() => false)) {
          await reshow.click().catch(() => undefined);
          await page.waitForTimeout(60);
        }
        await page.getByTestId('conflict-cancel').click();
        await page.waitForTimeout(250);
        if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
          record('conflict-cancel-stuck', 'modal still open after cancel');
          await page.getByTestId('conflict-cancel').click().catch(() => undefined);
        }
        await returnToViewMode(page);
        await showSidebarTab(page, 'features');
        const countAfterCancel = await listedFeatureCount(page);
        const diagAfterCancel = await diagFeatureCount(page);
        if (countAfterCancel !== countBeforeCancel) {
          record('conflict-cancel-mutated', `cancel changed feature count ${countBeforeCancel} -> ${countAfterCancel} (cancel should discard the pending add)`);
        }
        if (Number.isFinite(diagAfterCancel) && diagAfterCancel !== countAfterCancel) {
          record('view-count-mismatch-cancel', `list=${countAfterCancel} diag=${diagAfterCancel}`);
        }

        // --- APPLY path: re-fire and RESOLVE every row, then apply.
        // 3 枚目の「やり直し」なので、位置も大きさも 1 枚目の f3 と同じでなければ
        // 同じ重なりが再現しない。かたまりの解から取り直す。
        const f3b = await commitFaceMaybeConflict(page, ...clusterFaces[2]);
        if (f3b === 'conflict') {
          await gateConflictModal(page, 'apply-conflict');
          // Resolve: choose the FIRST policy radio per row.
          await resolveEveryRow(page);
          // Remaining should be finite and apply now enabled.
          const remText = ((await page.getByTestId('conflict-remaining').textContent()) ?? '').trim();
          if (/NaN|Infinity|undefined/.test(remText)) record('conflict-remaining-malformed', `apply-phase remaining="${remText}"`);
          const ap = page.getByTestId('conflict-apply');
          if (!(await ap.isEnabled().catch(() => false))) {
            record('conflict-apply-stuck', `apply disabled after resolving all rows (remaining=${remText})`);
            await page.getByTestId('conflict-cancel').click().catch(() => undefined);
          } else {
            await ap.click();
            await page.waitForTimeout(300);
            if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
              record('conflict-modal-stuck', 'modal did not close after apply');
              await page.getByTestId('conflict-cancel').click().catch(() => undefined);
            }
          }
          await shot(page, 'conflict-applied');
          await checkCamera(page, 'after-conflict-apply');
          await activeFeature(page);
        } else {
          record('conflict-not-refired', `re-fire of overlapping add did NOT pause on conflict modal (result=${f3b})`);
        }
      } else {
        record('conflict-not-fired', `three-face overlap did NOT pause on conflict modal (result=${f3}); 同時刻 spatial conflict may be undetected`);
      }

      await returnToViewMode(page);
      await checkParity(page, 'conflict');

      // =====================================================================
      // 2. SETTINGS — invalid clamp REJECTED, then a valid clamp + APP tab poke.
      // =====================================================================
      let clamp = { min: 0.1, max: 10000 };
      // 鍵を開けてから設定を開く（教訓 §5.100）。鍵を閉じたままだとプロジェクト設定の欄は無効で、`fill` は黙って落ち、
      // 何も変えない保存が閉じたことを「最小 > 最大を受け付けた」「範囲を狭めた」と記録してしまう（B88）。
      await leaveViewMode(page);
      await page.getByTestId('menu-tools').click();
      const settingsItem = page
        .getByTestId('menu-items-tools')
        .locator('[data-command="tools.settings"]');
      const settingsReachable = await settingsItem.isEnabled().catch(() => false);
      if (!settingsReachable) {
        record('menu-item-missing', 'tools.settings not reachable with the lock open');
        await page.getByTestId('menu-tools').click().catch(() => undefined);
      } else {
        await settingsItem.click();
        await expect(page.getByTestId('settings-modal-root')).toBeVisible();
        await page.getByTestId('settings-tab-project').click().catch(() => undefined);
        await shot(page, 'settings-open');

        const minInput = page.locator(`input[aria-label="${PROJECT_FIELD_STRINGS.zoomMin}"]`).first();
        const maxInput = page.locator(`input[aria-label="${PROJECT_FIELD_STRINGS.zoomMax}"]`).first();
        const haveInputs = (await minInput.count()) > 0 && (await maxInput.count()) > 0;
        // 前提: 欄が押せる。押せないなら別の所見にして、その先の判定は出さない（§5.100）。
        const inputsEnabled = haveInputs && (await minInput.isEnabled().catch(() => false));
        if (haveInputs && !inputsEnabled) {
          record('settings-inputs-disabled', 'zoom inputs are disabled (project settings read-only?)');
          await page.getByTestId('settings-cancel').click().catch(() => undefined);
        }

        if (inputsEnabled) {
          // --- NEGATIVE: min > max must be REJECTED (settings-error surfaces).
          const typedInvalid =
            (await fillChecked(minInput, '8', 'zoomMin')) &&
            (await fillChecked(maxInput, '2', 'zoomMax'));
          await shot(page, 'settings-invalid');
          await page.getByTestId('settings-save').click();
          await page.waitForTimeout(200);
          if ((await page.getByTestId('settings-modal-root').count()) === 0) {
            if (typedInvalid) {
              record('settings-invalid-accepted', 'min>max zoom clamp was ACCEPTED (should reject min<=max)');
            }
            // It closed; reopen (with the lock still open) to continue.
            await page.getByTestId('menu-tools').click();
            await settingsItem.click().catch(() => undefined);
            await page.getByTestId('settings-tab-project').click().catch(() => undefined);
          } else {
            const errs = await page.locator('[data-testid^="settings-error-"]').allTextContents().catch(() => []);
            if (errs.length === 0) {
              record('settings-invalid-no-error', 'min>max kept dialog open but showed NO settings-error');
            }
          }

          // --- POSITIVE: valid clamp + narrow timeline + APP-tab snap distance.
          const m2 = page.locator(`input[aria-label="${PROJECT_FIELD_STRINGS.zoomMin}"]`).first();
          const x2 = page.locator(`input[aria-label="${PROJECT_FIELD_STRINGS.zoomMax}"]`).first();
          const TIGHT_MIN = 0.5;
          const TIGHT_MAX = 4;
          const typedTight =
            (await fillChecked(m2, String(TIGHT_MIN), 'zoomMin')) &&
            (await fillChecked(x2, String(TIGHT_MAX), 'zoomMax'));
          // Narrow the timeline year range (poke a different field than r1).
          const minYear = page.locator(`input[aria-label="${PROJECT_FIELD_STRINGS.timelineMinYear}"]`).first();
          const maxYear = page.locator(`input[aria-label="${PROJECT_FIELD_STRINGS.timelineMaxYear}"]`).first();
          if ((await minYear.count()) > 0) await minYear.fill('-500').catch(() => undefined);
          if ((await maxYear.count()) > 0) await maxYear.fill('2500').catch(() => undefined);

          // Poke the APP tab (snap distance).
          const appTab = page.getByTestId('settings-tab-app');
          if (await appTab.isVisible().catch(() => false)) {
            await appTab.click().catch(() => undefined);
            const snap = page.locator(`input[aria-label="${APP_FIELD_STRINGS.snapDistancePx}"]`).first();
            if ((await snap.count()) > 0) {
              await snap.fill('12').catch(() => undefined);
            }
            await page.getByTestId('settings-tab-project').click().catch(() => undefined);
          }
          await shot(page, 'settings-valid');
          await page.getByTestId('settings-save').click();
          await page.waitForTimeout(250);
          if ((await page.getByTestId('settings-modal-root').count()) > 0) {
            const errs = await page.locator('[data-testid^="settings-error-"]').allTextContents().catch(() => []);
            record('settings-valid-rejected', `valid settings save rejected: ${JSON.stringify(errs)}`);
            await page.getByTestId('settings-cancel').click().catch(() => undefined);
          } else if (typedTight) {
            // 狭めた範囲を名乗るのは、値が欄に入ったのを読み返せたときだけ（§5.100）。
            clamp = { min: TIGHT_MIN, max: TIGHT_MAX };
            record('settings-clamp-applied', `zoom clamp now [${TIGHT_MIN}, ${TIGHT_MAX}]`);
          }
        } else if (!haveInputs) {
          record('settings-zoom-inputs-missing', 'could not find zoomMin/zoomMax inputs');
          await page.getByTestId('settings-cancel').click().catch(() => undefined);
        }
      }
      await shot(page, 'settings-closed');

      // =====================================================================
      // 4. TIME-MOVE — 月/日 step units; forward∘back = identity (metamorphic).
      // =====================================================================
      await returnToViewMode(page);
      const unitSelect = page.getByRole('combobox', { name: RAIL_STRINGS.unitAriaLabel });
      const cur = page.getByTestId('timeline-current');
      for (const unit of [RAIL_STRINGS.unitMonth, RAIL_STRINGS.unitDay]) {
        const fwd = page.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, unit) });
        const back = page.getByRole('button', { name: RAIL_STRINGS.stepBackLabel(1, unit) });
        await unitSelect.selectOption({ label: unit });
        // 未指定の月・日は、最初に動かしたときに既定値で埋まる（FR-68）。埋めてから往復を測る。
        await fwd.click();
        await back.click();
        const timeBefore = (await diagFields(page)).time;
        const cur0 = ((await cur.textContent()) ?? '').trim();
        if (/NaN|Infinity|undefined/.test(cur0)) record('timeline-current-malformed', `${unit}: before="${cur0}"`);
        const K = 5;
        for (let i = 0; i < K; i += 1) await fwd.click();
        await expect(cur, `${unit}: 進めると時刻が動く`).not.toHaveText(cur0);
        const curF = ((await cur.textContent()) ?? '').trim();
        if (/NaN|Infinity|undefined/.test(curF)) record('timeline-current-malformed', `${unit}: forward="${curF}"`);
        for (let i = 0; i < K; i += 1) await back.click();
        await expect(cur, `${unit}: 同じ回数だけ戻すと元の時刻`).toHaveText(cur0);
        await shot(page, `time-${unit}-roundtrip`);
        const timeAfter = (await diagFields(page)).time;
        if (timeBefore !== timeAfter && timeBefore !== '?' && timeAfter !== '?') {
          record('time-diag-drift', `diag current-time drifted across step round-trips: "${timeBefore}" -> "${timeAfter}"`);
        }
      }

      // =====================================================================
      //    UNDO 連打 — commit a face, pound undo/redo, gate undo∘op = identity.
      // =====================================================================
      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const countBeforeUndoOp = await listedFeatureCount(page);
      // 左上の空きへ置く（固定の位置では上の 2 隅が地図の外へ出てクリックが外れる）。重なる 3 面とは重ならないので、
      // 単独で確定できる。
      const undoHalf = fitHalf(b, 70, { avoidTopChrome: false, min: 40, name: 'r4-undo-face' });
      const undoFace = placeSquareScene(b, {
        fx: 0.2,
        fy: 0.3,
        half: undoHalf,
        avoidTopChrome: false,
        name: 'r4-undo-face',
      });
      assertClickable(b, squareCorners(undoFace.cx, undoFace.cy, undoHalf), {
        avoidTopChrome: false,
        name: 'r4-undo-face',
      });
      const addRes = await commitExplorationFace(page, record, undoFace.cx, undoFace.cy, undoHalf, { parentId: '', name: 'undo-face' });
      if (addRes === 'conflict') {
        await page.getByTestId('conflict-cancel').click().catch(() => undefined);
      }
      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const countAfterAdd = await listedFeatureCount(page);

      if (addRes === 'committed') {
        expect(countAfterAdd, 'undo-setup').toBe(countBeforeUndoOp + 1);
        // 1回の追加の逆は1回。連打の検査は、この恒等を確かめた後で別に行う。
        await stepExplorationHistory(page, 'undo', COMMAND_LABEL_TEXT.add);
        await returnToViewMode(page);
        await showSidebarTab(page, 'features');
        expect(await listedFeatureCount(page), 'undo-op-not-identity').toBe(countBeforeUndoOp);
        await stepExplorationHistory(page, 'redo', COMMAND_LABEL_TEXT.add);
        await returnToViewMode(page);
        await showSidebarTab(page, 'features');
        expect(await listedFeatureCount(page), 'redo-not-restore').toBe(countAfterAdd);

        // 最大4回戻す。実行した回数と中間の件数を控え、同じ回数やり直す。
        // 履歴には追加だけでなく重なりの解決など件数が一定でない操作も入る。
        const steps: Array<{ count: number; label: string }> = [];
        await enterEditMode(page);
        for (let i = 0; i < 4; i += 1) {
          if ((await page.getByTestId('app-can-undo').textContent())?.trim() !== '1') break;
          const label = await currentUndoFrame(page);
          const count = await listedFeatureCount(page);
          await stepExplorationHistory(page, 'undo', label);
          steps.push({ count, label });
        }
        expect(steps.length).toBeGreaterThan(0);
        await checkCamera(page, 'after-undo-burst');
        for (const step of steps.reverse()) {
          await stepExplorationHistory(page, 'redo', step.label);
          expect(await listedFeatureCount(page), 'redo burst restores corresponding count').toBe(step.count);
        }
        await returnToViewMode(page);
        expect(await listedFeatureCount(page)).toBe(countAfterAdd);
        await activeFeature(page);
        await shot(page, 'undo-redo-done');
      } else {
        expect(countAfterAdd, 'refused add did not change count').toBe(countBeforeUndoOp);
        record('undo-setup', `add for undo-op: ${addRes}; no operation to undo`);
      }

      // Anchor ordering of whatever is selected now.
      await showSidebarTab(page, 'properties');
      await checkAnchorOrdering(page, 'after-undo-redo');

      // =====================================================================
      // 5. EXTREME ZOOM + PAN — zoom to clamp, then drag-pan hard 4 directions.
      // =====================================================================
      await returnToViewMode(page);
      const lbox = await inputLayer.boundingBox();
      const wx = lbox ? lbox.x + lbox.width / 2 : cx;
      const wy = lbox ? lbox.y + lbox.height / 2 : cy;
      // Zoom IN hard past the (possibly tightened) max.
      for (let i = 0; i < 22; i += 1) {
        await page.mouse.move(wx, wy);
        await page.mouse.wheel(0, -120);
        await page.waitForTimeout(12);
        if (i % 6 === 0) await checkCamera(page, `zoom-in-${i}`, clamp);
      }
      await checkCamera(page, 'zoom-in-final', clamp);
      await shot(page, 'zoomed-in');

      // DRAG-PAN hard in all four directions at this extreme zoom.
      const pan = async (dx: number, dy: number, tag: string): Promise<void> => {
        await page.mouse.move(wx, wy);
        await page.mouse.down();
        for (let s = 1; s <= 8; s += 1) {
          await page.mouse.move(wx + (dx * s) / 8, wy + (dy * s) / 8);
          await page.waitForTimeout(10);
        }
        await page.mouse.up();
        await page.waitForTimeout(40);
        await checkCamera(page, `pan-${tag}`, clamp);
      };
      await pan(600, 0, 'right');
      await pan(-1200, 0, 'left');
      await pan(0, 600, 'down');
      await pan(0, -1200, 'up');
      await shot(page, 'panned-extreme');

      // Zoom OUT hard past the min, gate clamp every few notches.
      for (let i = 0; i < 30; i += 1) {
        await page.mouse.move(wx, wy);
        await page.mouse.wheel(0, 120);
        await page.waitForTimeout(12);
        if (i % 6 === 0) await checkCamera(page, `zoom-out-${i}`, clamp);
      }
      await checkCamera(page, 'zoom-out-final', clamp);
      await shot(page, 'zoomed-out');

      // =====================================================================
      // 3. SAVE→LOAD reachability + dirty flag (no native dialog fired).
      // =====================================================================
      const dirtyNow = (await diagFields(page)).unsaved;
      if (dirtyNow !== 'あり') record('dirty-not-set', `after edits unsaved=${dirtyNow} (expected あり)`);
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
