// BUGHUNT R2 (explore2-r4) — e2e exploration (discovery-only). Drives the REAL
// built Electron composite "like a user". This round re-runs the SAME five
// thematic surfaces explore2-r1 stressed (conflict-resolution flow / settings &
// zoom-limit / save-load roundtrip / time-move + undo連打 / extreme zoom + pan)
// but through DELIBERATELY DIFFERENT 導線 and gates so it exercises code paths the
// r1 sequence did not:
//
//   1. CONFLICT-RESOLUTION — fire the U35 modal via a THREE-face overlap (two
//      committed faces + a third intruding both), then exercise the CANCEL path
//      first (gate: cancel discards the pending add, domain feature-count is
//      UNCHANGED, modal closes), re-fire, exercise the guide reshow toggle, then
//      RESOLVE every row and APPLY. Gates: remaining-count finite & monotone,
//      apply disabled until resolved, no add-rejected, parity after apply.
//   2. SETTINGS — tighten the FR-10 zoom clamp AND narrow the timeline year range
//      via the PROJECT tab, plus poke the APP tab (snap distance). Also fire a
//      DELIBERATELY INVALID clamp (min > max) and gate that settings-save REJECTS
//      it with a settings-error (negative path), then apply a VALID clamp.
//   3. SAVE→LOAD roundtrip (metamorphic save∘load=identity): the dirty flag must
//      be clean at boot, flip to あり after edits, and the ファイル save/open/saveAs
//      commands must be reachable through the SINGLE truth source. Native dialogs
//      are NOT fired (headless).
//   4. TIME-MOVE + UNDO 連打 — step time with the StepControls 前へ/次へ using the
//      月 and 日 units (r1 used year arithmetic), reading timeline-current and the
//      diagnostics current-time. Metamorphic: forward∘back = identity (timeline
//      readout returns). Then commit a face and pound undo/redo via the live
//      app-can-undo / app-can-redo markers, gating undo∘op=identity (feature count
//      returns) and the markers flip coherently.
//   5. EXTREME ZOOM + PAN — wheel to the zoom extreme then DRAG-PAN hard in all
//      four directions; gate data-pan-x/y/zoom finite after every leg and the zoom
//      stays within the live clamp.
//
// STRICT GATE: any console.error, React warning, unhandled rejection, or
// NaN/Infinity in the live data-* hooks / readouts is recorded as a finding (the
// test does NOT crash on them). Anomalies surface via console.log("BUGHUNT:...")
// and a final BUGHUNT_SUMMARY JSON line. Each step screenshots into
// screenshots/__bughunt__/r2-4-*.png.
//
// INVARIANTS gated after each op (recorded, not crashed):
//   - 座標に NaN/Infinity 無し (data-pan-x/y, data-zoom on map-input-layer)
//   - data-zoom always within the live effective clamp [zoomMin, zoomMax]
//   - 選択が常に有効 (active-feature id has no NaN/undefined/null)
//   - 階層森: 地物一覧 count == 診断情報 feature-count (single truth source)
//   - 錨列の昇順・非重複 (anchor rows time-sorted, non-overlapping)
//   - conflict: cancel discards (count unchanged) / remaining finite & monotone
//   - settings: invalid clamp (min>max) REJECTED with an error; valid clamp applied
//   - metamorphic: time forward∘back = identity / undo∘op = identity / save→load reachable

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { test, expect, type Locator, type Page } from '@playwright/test';

import { RAIL_STRINGS } from '../../src/ui/timeline/rail-strings';
import { APP_FIELD_STRINGS, PROJECT_FIELD_STRINGS } from '../../src/ui/settings/strings';

import {
  launchApp,
  enterEditMode,
  leaveViewMode,
  returnToViewMode,
  armAddAreaTool,
  squareCorners,
  placeVertices,
  listedFeatureCount,
} from '../helpers';
import { assertClickable, fitHalf, maxFeasibleHalf, placeSquareScene } from './scene-layout';
import { createExploration, showSidebarTab } from './explore-probes';

import { commitExplorationFace } from './explore-add-flow';
import { currentUndoFrame, stepExplorationHistory, COMMAND_LABEL_TEXT } from './explore-history';
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const shotDir = resolve(projectRoot, 'screenshots', '__bughunt__');
mkdirSync(shotDir, { recursive: true });

const {
  anomalies,
  record,
  activeFeature,
  attachListeners,
  checkAnchorOrdering,
  clickMenuCommand,
  diagFeatureCount,
} = createExploration();

let shotN = 0;
async function shot(page: Page, label: string): Promise<void> {
  shotN += 1;
  const n = String(shotN).padStart(2, '0');
  const file = resolve(shotDir, `r2-4-${n}-${label}.png`);
  try {
    await page.screenshot({ path: file });
  } catch (e) {
    record('screenshot-fail', `${label}: ${String(e)}`);
  }
}

// --- camera hooks: NaN/Infinity + clamp gate ---------------------------------
async function readNum(page: Page, attr: string): Promise<number> {
  const raw = await page.getByTestId('map-input-layer').getAttribute(attr).catch(() => null);
  return raw === null ? Number.NaN : Number(raw);
}

async function checkCamera(
  page: Page,
  where: string,
  clamp?: { readonly min: number; readonly max: number },
): Promise<void> {
  const layer = page.getByTestId('map-input-layer');
  for (const a of ['data-pan-x', 'data-pan-y', 'data-zoom']) {
    const raw = await layer.getAttribute(a).catch(() => null);
    if (raw === null) continue;
    const v = Number(raw);
    if (!Number.isFinite(v)) record('coord-nonfinite', `${where}: ${a}=${raw}`);
  }
  if (clamp !== undefined) {
    const z = await readNum(page, 'data-zoom');
    if (Number.isFinite(z)) {
      const eps = 1e-6;
      if (z < clamp.min - eps || z > clamp.max + eps) {
        record('zoom-clamp-violation', `${where}: data-zoom=${z} outside [${clamp.min}, ${clamp.max}]`);
      }
    }
  }
}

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

// Commit one square face. Returns whether it committed cleanly, paused on the
// conflict modal, or was rejected before save.
async function commitFaceMaybeConflict(
  page: Page,
  cx: number,
  cy: number,
  half: number,
): Promise<'committed' | 'conflict' | 'rejected'> {
  await armAddAreaTool(page);
  const corners = squareCorners(cx, cy, half);
  await placeVertices(page, corners);
  const vcText = ((await page.getByTestId('add-vertex-count').textContent()) ?? '').trim();
  if (vcText !== '4') record('add-vertex-drop', `expected 4 vertices, got ${vcText}`);
  const complete = page.getByTestId('add-complete');
  // **点が落ちたときは確定できないのが正しい。**
  //
  // この fixture はわざと 3 枚の面を重ねるので、**FR-29（他の面の内側に頂点を置けない）**
  // が角を 1 つ断ることがある ―― 断られたら 3 点しか無く、［完了］は押せない。
  // 旧版はここを `expect(complete).toBeEnabled()` で **落として**いたが、それは
  // 「アプリが正しく断った」ことを不具合として扱う形である（増分 5d で地図セルが縦に
  // 83px 広がり、クラスタの相似縮小が要らなくなって重なりが濃くなったので表に出た）。
  // 探索の作法どおり **観察として記録して先へ進む**（上の `add-vertex-drop`）。
  if (!(await complete.isEnabled().catch(() => false))) {
    record('add-complete-disabled', `vertices=${vcText} のため確定できない（FR-29 の断りか）`);
    await page.keyboard.press('Escape').catch(() => undefined);
    return 'rejected';
  }
  await complete.click();
  if ((await page.getByTestId('add-rejected').count()) > 0) {
    const m = ((await page.getByTestId('add-rejected').textContent()) ?? '').trim();
    record('add-rejected', `add rejected before save: ${m}`);
    await page.getByTestId('add-rejected-dismiss').click().catch(() => undefined);
    return 'rejected';
  }
  await page.getByTestId('add-save').click();
  // 保存は 1 コマ遅れて走り、板も遅れて出る（教訓 §5.88）。時間切れつきで待ち、出なければ先へ。
  const paused = await page
    .getByTestId('conflict-modal-root')
    .waitFor({ state: 'visible', timeout: 1500 })
    .then(
      () => true,
      () => false,
    );
  if (paused) return 'conflict';
  try {
    await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/, { timeout: 6000 });
  } catch {
    record('add-no-selection', 'active-feature empty after add commit (no conflict modal)');
  }
  return 'committed';
}

/**
 * パネルの行を 1 行ずつ、実際のラジオボタン（先頭の選択肢）で解決する。旧版は
 * `[data-testid^="policy-"]` を 2 つ飛びに押していたが、その前方一致は選択肢の要素
 * （`policy-choice-option`）にも当たるため、解決できずに「適用が押せない」と記録していた
 * （2026-10-31 の再実行で判明）。
 */
async function resolveEveryRow(page: Page): Promise<void> {
  const rows = page.getByTestId('conflict-rows').locator('li');
  const n = await rows.count();
  for (let i = 0; i < n; i += 1) {
    const radio = rows.nth(i).getByRole('radio').first();
    if ((await radio.count()) > 0) {
      await radio.check().catch(() => undefined);
      await page.waitForTimeout(40);
    }
  }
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

// Gate the conflict modal invariants and return row count.
async function gateConflictModal(page: Page, where: string): Promise<number> {
  const remText = ((await page.getByTestId('conflict-remaining').textContent()) ?? '').trim();
  if (/NaN|Infinity|undefined/.test(remText)) {
    record('conflict-remaining-malformed', `${where}: remaining="${remText}"`);
  }
  const rows = page.locator('[data-testid^="conflict-row-select-"]');
  const n = await rows.count();
  if (n === 0) record('conflict-no-rows', `${where}: conflict modal shown but 0 rows`);
  const apply = page.getByTestId('conflict-apply');
  const applyEnabledEarly = await apply.isEnabled().catch(() => false);
  if (n > 0 && applyEnabledEarly) {
    record('conflict-apply-enabled-early', `${where}: apply enabled before any policy chosen`);
  }
  return n;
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
      // 第7工程: the overlap cluster is anchored from the LIVE box. The old anchor
      // (map centre) put f2's bottom corners (cy+60+110) onto the map-anchored
      // bottom-centre tool-controls strip, eating the clicks (add-vertex-drop →
      // complete disabled). Anchor ≈0.42h keeps every cluster corner clear of the
      // strip while preserving the exact overlap topology (offsets unchanged).
      // UI 再設計 増分 1: シェルに行が増えて地図セルが縦に縮んだ。**重なりの形（位相）は
      // 保ったまま、クラスタ全体を「その箱で成り立つ大きさ」へ相似に縮める。** 中心も
      // placeSquareScene に解かせるので、以後シェルの高さが動いても当て直さなくて済む。
      // 200 は元のクラスタの最大到達距離（|オフセット| + half）。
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
      await showSidebarTab(page, 'features');
      const listAfterConflict = await listedFeatureCount(page);
      const diagAfterConflict = await diagFeatureCount(page);
      if (Number.isFinite(diagAfterConflict) && diagAfterConflict !== listAfterConflict) {
        record('view-count-mismatch-conflict', `list=${listAfterConflict} diag=${diagAfterConflict}`);
      }

      // =====================================================================
      // 2. SETTINGS — invalid clamp REJECTED, then a valid clamp + APP tab poke.
      // =====================================================================
      let clamp = { min: 0.1, max: 10000 };
      // **鍵を開けてから設定を開く**（教訓 §5.100）。旧版は `clickMenuCommand`（鍵を閉じる）で
      // 開いていたので、プロジェクト設定の欄は「読むだけ」で無効のまま。`fill` は黙って落ち、
      // 何も変えない保存が閉じたことを「最小 > 最大を受け付けた」「範囲を狭めた」と記録し、
      // その後の倍率を上限違反と数えていた（B88 の正体。2026-10-31）。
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

          // Poke the APP tab (snap distance) — a surface r1 never touched.
          const appTab = page.getByTestId('settings-tab-app');
          if (await appTab.isVisible().catch(() => false)) {
            await appTab.click().catch(() => undefined);
            // 現在の欄は「スナップ」でなく文言表の吸着許容範囲。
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
      const timeBefore = (await diagFields(page)).time;
      const unitSelect = page.getByRole('combobox', { name: RAIL_STRINGS.unitAriaLabel });
      // 従来と同じ送り名の末尾で探す。単位はループで変わる。
      const back = page.getByRole('button', { name: new RegExp(RAIL_STRINGS.stepBackLabel(1, '').slice(1)) });
      const fwd = page.getByRole('button', { name: new RegExp(RAIL_STRINGS.stepForwardLabel(1, '').slice(1)) });

      for (const unit of ['月', '日'] as const) {
        if (await unitSelect.isVisible().catch(() => false)) {
          await unitSelect.selectOption({ label: unit }).catch(() => undefined);
        }
        const cur0 = ((await page.getByTestId('timeline-current').textContent().catch(() => '')) ?? '').trim();
        if (/NaN|Infinity|undefined/.test(cur0)) record('timeline-current-malformed', `${unit}: before="${cur0}"`);
        // forward K then back K.
        const K = 5;
        for (let i = 0; i < K; i += 1) await fwd.click().catch(() => undefined);
        await page.waitForTimeout(40);
        const curF = ((await page.getByTestId('timeline-current').textContent().catch(() => '')) ?? '').trim();
        if (/NaN|Infinity|undefined/.test(curF)) record('timeline-current-malformed', `${unit}: forward="${curF}"`);
        for (let i = 0; i < K; i += 1) await back.click().catch(() => undefined);
        await page.waitForTimeout(40);
        const curB = ((await page.getByTestId('timeline-current').textContent().catch(() => '')) ?? '').trim();
        if (/NaN|Infinity|undefined/.test(curB)) record('timeline-current-malformed', `${unit}: back="${curB}"`);
        // Metamorphic: forward∘back returns to cur0 (unless clamped at an edge).
        if (cur0 !== curB && cur0 !== '' && curB !== '') {
          record('time-fwd-back-not-identity', `${unit}: fwd${K}∘back${K} not identity: "${cur0}" -> "${curB}"`);
        }
        await shot(page, `time-${unit}-roundtrip`);
      }
      const timeAfter = (await diagFields(page)).time;
      if (timeBefore !== timeAfter && timeBefore !== '?' && timeAfter !== '?') {
        record('time-diag-drift', `diag current-time drifted across step round-trips: "${timeBefore}" -> "${timeAfter}"`);
      }

      // =====================================================================
      //    UNDO 連打 — commit a face, pound undo/redo, gate undo∘op = identity.
      // =====================================================================
      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const countBeforeUndoOp = await listedFeatureCount(page);
      // UI 再設計 増分 1: 地図セルが縦に縮み、固定の (cx-230, cy-170) では上の 2 隅が地図の外
      // （アプリバー）へ出てクリックが外れていた。**領域から算出した左上のレーン**へ置き直す
      // （かたまりとは重ならない ＝ 単独で確定できる、という位置関係はそのまま）。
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
      await page.getByTestId('menu-file').click();
      const fileItems = page.getByTestId('menu-items-file');
      if (await fileItems.isVisible().catch(() => false)) {
        for (const cmd of ['file.new', 'file.open', 'file.save', 'file.saveAs']) {
          const it = fileItems.locator(`[data-command="${cmd}"]`);
          if ((await it.count()) === 0) {
            record('file-command-missing', `${cmd} not present in ファイル menu`);
          } else if (!(await it.isEnabled().catch(() => false))) {
            record('file-command-disabled', `${cmd} disabled (save should be reachable when dirty)`);
          }
        }
        await page.getByTestId('menu-file').click().catch(() => undefined);
      } else {
        record('menu-not-open', 'ファイル menu did not open');
      }
      await fileItems.waitFor({ state: 'detached', timeout: 3000 }).catch(() => undefined);
      await shot(page, 'file-menu');

      // Final parity + camera.
      await returnToViewMode(page);
      await showSidebarTab(page, 'features');
      const finalList = await listedFeatureCount(page);
      const finalDiag = await diagFeatureCount(page);
      if (Number.isFinite(finalDiag) && finalDiag !== finalList) {
        record('view-count-mismatch-final', `list=${finalList} diag=${finalDiag}`);
      }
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
