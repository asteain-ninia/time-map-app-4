// BUGHUNT R2 (explore2-r1) — e2e exploration (discovery-only). Drives the REAL
// built Electron composite "like a user" with an operation plan deliberately
// DIFFERENT from rounds R1-R4:
//
//   1. CONFLICT-RESOLUTION FLOW actually fired: commit two OVERLAPPING faces at the
//      same time so the add真に pauses on the U35 conflict modal, then exercise the
//      modal end-to-end (pick a policy radio, switch focus row, apply) and gate the
//      remaining-count / apply-enable invariants. Also a cancel path on a second
//      conflict to gate "cancel discards, no domain change".
//   2. SETTINGS / ZOOM-LIMIT round-trip: open 設定 (tools.settings), tighten the
//      FR-10 zoom clamp (zoomMin/zoomMax), save, then wheel-zoom past the new max/min
//      and gate that the live data-zoom hook stays inside [min,max] (no NaN/Infinity).
//   3. SAVE→LOAD round-trip (metamorphic save∘load=identity): reachability of the
//      file commands + the dirty flag flips through the SINGLE truth source; native
//      dialogs are NOT triggered (headless).
//   4. TIME-MOVE + UNDO 連打 (rapid): step time with the live ◀/▶ controls and pound
//      Ctrl+Z / Ctrl+Y, gating undo∘op=identity (feature count + selection return)
//      and time forward∘back=identity.
//   5. EXTREME ZOOM + PAN: wheel to the extremes then drag-pan in View mode, gating
//      camera hooks for NaN/Infinity and clamp adherence after every notch.
//
// STRICT GATE: any console.error, React warning, unhandled rejection, or
// NaN/Infinity in the live data-* hooks is recorded as a finding (the test does NOT
// crash on them). Anomalies surface via console.log("BUGHUNT:...") and a final
// BUGHUNT_SUMMARY JSON line. Each step screenshots into
// screenshots/__bughunt__/r2-1-*.png.
//
// INVARIANTS gated after each op (recorded, not crashed):
//   - 座標に NaN/Infinity 無し (data-pan-x/y, data-zoom on map-input-layer)
//   - data-zoom always within the live effective clamp [zoomMin, zoomMax]
//   - 選択が常に有効 (active-feature id has no NaN/undefined/null)
//   - 階層森: 地物一覧 count == 診断情報 feature-count (single truth source)
//   - 錨列の昇順・非重複 (anchor-list rows are time-sorted, non-overlapping)
//   - undo∘op = identity / time forward∘back = identity / save∘load reachable
//   - conflict modal: remaining count is finite & monotone toward 0 as rows resolve

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { test, expect, type Locator, type Page } from '@playwright/test';

import { RAIL_STRINGS } from '../../src/ui/timeline/rail-strings';
import { PROJECT_FIELD_STRINGS } from '../../src/ui/settings/strings';

import {
  launchApp,
  leaveViewMode,
  armAddAreaTool,
  squareCorners,
  placeVertices,
  listedFeatureCount,
  returnToViewModeRecording,
} from '../helpers';
import { assertClickable, maxFeasibleHalf, placeSquareScene } from './scene-layout';
import { createExploration, showSidebarTab } from './explore-probes';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const shotDir = resolve(projectRoot, 'screenshots', '__bughunt__');
mkdirSync(shotDir, { recursive: true });

const { anomalies, record, activeFeature, attachListeners, checkAnchorOrdering } = createExploration();

let shotN = 0;
async function shot(page: Page, label: string): Promise<void> {
  shotN += 1;
  const n = String(shotN).padStart(2, '0');
  const file = resolve(shotDir, `r2-1-${n}-${label}.png`);
  try {
    await page.screenshot({ path: file });
  } catch (e) {
    record('screenshot-fail', `${label}: ${String(e)}`);
  }
}

// --- camera hooks: NaN/Infinity + clamp gate ---------------------------------
async function readZoom(page: Page): Promise<number> {
  const raw = await page.getByTestId('map-input-layer').getAttribute('data-zoom').catch(() => null);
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
    const z = await readZoom(page);
    if (Number.isFinite(z)) {
      // Small epsilon for float drift on the clamp boundary.
      const eps = 1e-6;
      if (z < clamp.min - eps || z > clamp.max + eps) {
        record(
          'zoom-clamp-violation',
          `${where}: data-zoom=${z} outside [${clamp.min}, ${clamp.max}]`,
        );
      }
    }
  }
}

/**
 * メニューの項目を押す。既定では先に「読むだけ」へ戻す。`unlocked` を付けると、逆にロックを
 * 解除してから押す（プロジェクト設定のように、「読むだけ」では欄が無効になるパネルを開くとき。
 * K-6）。
 */
async function clickMenuCommand(
  page: Page,
  menu: string,
  commandId: string,
  options: { readonly unlocked?: boolean } = {},
): Promise<boolean> {
  if (options.unlocked === true) await leaveViewMode(page);
  else await returnToViewModeRecording(page, record);
  await page.getByTestId(`menu-${menu}`).click();
  const items = page.getByTestId(`menu-items-${menu}`);
  if (!(await items.isVisible().catch(() => false))) {
    record('menu-not-open', `menu-${menu} did not open`);
    return false;
  }
  const item = items.locator(`[data-command="${commandId}"]`);
  if (!(await item.isVisible().catch(() => false))) {
    record('menu-item-missing', `${commandId} not visible in menu-${menu}`);
    return false;
  }
  if (!(await item.isEnabled().catch(() => false))) {
    record('menu-item-disabled', `${commandId} is disabled (dead command?)`);
    // Toggle the menu closed (Esc does not dismiss the MenuBar overlay).
    await page.getByTestId(`menu-${menu}`).click().catch(() => undefined);
    return false;
  }
  await item.click();
  return true;
}

/** 設定の［プロジェクト］にある、ズームの下限と上限の欄。入力するときと読み取るときで同じ方法で探す。 */
function zoomLimitInputs(page: Page): { minInput: Locator; maxInput: Locator } {
  return {
    minInput: page.locator(`input[aria-label="${PROJECT_FIELD_STRINGS.zoomMin}"]`).first(),
    maxInput: page.locator(`input[aria-label="${PROJECT_FIELD_STRINGS.zoomMax}"]`).first(),
  };
}

/** 設定を開き直し、保存されたズームの下限と上限を読んで閉じる。読めなければ null。 */
async function readSavedZoomLimits(page: Page): Promise<{ min: number; max: number } | null> {
  if (!(await clickMenuCommand(page, 'tools', 'tools.settings', { unlocked: true }))) return null;
  await page.getByTestId('settings-tab-project').click().catch(() => undefined);
  const { minInput, maxInput } = zoomLimitInputs(page);
  const saved =
    (await minInput.count()) > 0 && (await maxInput.count()) > 0
      ? {
          min: Number(await minInput.inputValue().catch(() => Number.NaN)),
          max: Number(await maxInput.inputValue().catch(() => Number.NaN)),
        }
      : null;
  await page.getByTestId('settings-cancel').click().catch(() => undefined);
  return saved;
}

async function diagFeatureCount(page: Page): Promise<number> {
  if (!(await clickMenuCommand(page, 'help', 'help.diagnostics'))) return Number.NaN;
  await expect(page.getByTestId('diagnostics-panel')).toBeVisible();
  const raw = ((await page.getByTestId('diagnostics-feature-count').textContent()) ?? '').trim();
  if (/NaN|Infinity|undefined/.test(raw)) record('diag-count-malformed', `feature-count="${raw}"`);
  await page.getByTestId('diagnostics-panel-close').click().catch(() => undefined);
  await page.keyboard.press('Escape').catch(() => undefined);
  return Number(raw);
}

async function diagUnsaved(page: Page): Promise<string> {
  if (!(await clickMenuCommand(page, 'help', 'help.diagnostics'))) return '?';
  await expect(page.getByTestId('diagnostics-panel')).toBeVisible();
  const raw = ((await page.getByTestId('diagnostics-unsaved').textContent()) ?? '').trim();
  await page.getByTestId('diagnostics-panel-close').click().catch(() => undefined);
  await page.keyboard.press('Escape').catch(() => undefined);
  return raw;
}

// Commit one square face given a centre + half-size. Returns true if it paused on
// the conflict modal (caller drives the modal), false if it committed cleanly.
async function commitFaceMaybeConflict(
  page: Page,
  cx: number,
  cy: number,
  half: number,
): Promise<'committed' | 'conflict' | 'rejected'> {
  await armAddAreaTool(page);
  await placeVertices(page, squareCorners(cx, cy, half));
  const vc = page.getByTestId('add-vertex-count');
  const vcText = (await vc.textContent())?.trim();
  if (vcText !== '4') record('add-vertex-drop', `expected 4 vertices, got ${vcText}`);
  const complete = page.getByTestId('add-complete');
  await expect(complete).toBeEnabled();
  await complete.click();
  if ((await page.getByTestId('add-rejected').count()) > 0) {
    const m = ((await page.getByTestId('add-rejected').textContent()) ?? '').trim();
    record('add-rejected', `add rejected before save: ${m}`);
    return 'rejected';
  }
  await page.getByTestId('add-save').click();
  await page.waitForTimeout(200);
  if ((await page.getByTestId('conflict-modal-root').count()) > 0) return 'conflict';
  try {
    await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/, { timeout: 6000 });
  } catch {
    record('add-no-selection', 'active-feature empty after add commit (no conflict modal)');
  }
  return 'committed';
}

// Gate the conflict modal's invariants: remaining count finite, rows present,
// apply disabled until all resolved. Returns the number of rows.
async function gateConflictModal(page: Page, where: string): Promise<number> {
  const remaining = page.getByTestId('conflict-remaining');
  const remText = ((await remaining.textContent()) ?? '').trim();
  if (/NaN|Infinity|undefined/.test(remText)) {
    record('conflict-remaining-malformed', `${where}: remaining="${remText}"`);
  }
  const rows = page.locator('[data-testid^="conflict-row-select-"]');
  const n = await rows.count();
  if (n === 0) record('conflict-no-rows', `${where}: conflict modal shown but 0 rows`);
  // Apply should be disabled while anything is unresolved (canApply gate).
  const apply = page.getByTestId('conflict-apply');
  const applyDisabledInitially = !(await apply.isEnabled().catch(() => true));
  if (n > 0 && !applyDisabledInitially) {
    record('conflict-apply-enabled-early', `${where}: apply enabled before any policy chosen`);
  }
  return n;
}

test.describe('BUGHUNT R2 — conflict flow / zoom-limit / save-load / undo連打 / extreme zoom+pan', () => {
  test('explore2: conflict resolution, settings clamp, dirty roundtrip, undo/time identity', async () => {
    test.setTimeout(240_000);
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

      // Boot dirty flag should be clean.
      const unsaved0 = await diagUnsaved(page);
      if (unsaved0 !== 'なし') record('boot-dirty', `boot unsaved=${unsaved0} (expected なし)`);

      // =====================================================================
      // 1. CONFLICT-RESOLUTION FLOW — two OVERLAPPING faces at the same time.
      // =====================================================================
      // UI 再設計 増分 1: シェルに行が増えて地図セルが縦に約 74px 縮んだ（オプションバー
      // 40px ＋ 状態行 22→28px ＋ アプリバーの折り返し）。中心から固定 px で四隅を決めると
      // 2 枚目の下辺が地図に浮くツールの帯に乗ってクリックが飲まれるので、**2 枚を 1 つの
      // かたまりとして扱い、中心を placeSquareScene に解かせる**。ずらし量 (70, 40) と
      // half=110 の比はそのまま = 「half より小さくずらして食い込ませる」重なりの位相は不変。
      //
      // 設計時の座標（かたまりの中心を原点とする px）:
      //   1 枚目 (-35, -20) half 110 ／ 2 枚目 (+35, +20) half 110
      const CLUSTER_REACH = 145; // 中心からいちばん遠い角までの距離 (35 + 110)
      const clusterScale = Math.min(
        1,
        maxFeasibleHalf(b, { avoidTopChrome: false }) / CLUSTER_REACH,
      );
      const cs = (v: number): number => Math.round(v * clusterScale);
      const cluster = placeSquareScene(b, {
        fx: 0.5,
        fy: 0.5,
        half: cs(CLUSTER_REACH),
        avoidTopChrome: false, // どちらも純粋な追加モード（上部ガイドは出ない）
        name: 'r1-overlap-pair',
      });
      const ovHalf = cs(110);
      const firstCx = cluster.cx + cs(-35);
      const firstCy = cluster.cy + cs(-20);
      const secondCx = cluster.cx + cs(35);
      const secondCy = cluster.cy + cs(20);
      assertClickable(
        b,
        [
          ...squareCorners(firstCx, firstCy, ovHalf),
          ...squareCorners(secondCx, secondCy, ovHalf),
        ],
        { avoidTopChrome: false, name: 'r1-overlap-pair' },
      );

      const first = await commitFaceMaybeConflict(page, firstCx, firstCy, ovHalf);
      await shot(page, 'first-face');
      if (first !== 'committed') {
        record('conflict-setup', `first face did not commit cleanly: ${first}`);
      }
      await checkCamera(page, 'after-first-face');

      // Second face overlapping the first (shifted by < half so it intrudes).
      const second = await commitFaceMaybeConflict(page, secondCx, secondCy, ovHalf);
      await shot(page, 'second-face-overlap');

      if (second === 'conflict') {
        record('conflict-modal-fired', 'overlapping add真に paused on conflict modal');
        const nRows = await gateConflictModal(page, 'first-conflict');
        await shot(page, 'conflict-modal');

        // Resolve each row: choose the FIRST policy radio in each row's fieldset.
        for (let i = 0; i < nRows; i += 1) {
          const radios = page.locator('[data-testid^="policy-"]');
          // Pick the radio for this row's index (radios are grouped per row).
          const radio = radios.nth(i * 2); // 2 radios per conflict row (a/b)
          if (await radio.count().then((c) => c > 0)) {
            await radio.check({ force: true }).catch(() => undefined);
            await page.waitForTimeout(60);
          }
        }
        await shot(page, 'conflict-resolved-radios');

        // Remaining should now be 0-ish and apply enabled.
        const apply = page.getByTestId('conflict-apply');
        const applyEnabled = await apply.isEnabled().catch(() => false);
        if (!applyEnabled) {
          const remText = ((await page.getByTestId('conflict-remaining').textContent()) ?? '').trim();
          record('conflict-apply-stuck', `apply still disabled after choosing all policies (remaining=${remText})`);
          // Cancel to not get stuck.
          await page.getByTestId('conflict-cancel').click().catch(() => undefined);
        } else {
          await apply.click();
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
        record('conflict-not-fired', `overlapping add did NOT pause on conflict modal (result=${second}); spatial conflict may be undetected for同時刻 overlap`);
      }

      // Cross-view parity after the conflict path.
      await returnToViewModeRecording(page, record);
      await showSidebarTab(page, 'features');
      const listAfterConflict = await listedFeatureCount(page);
      const diagAfterConflict = await diagFeatureCount(page);
      if (Number.isFinite(diagAfterConflict) && diagAfterConflict !== listAfterConflict) {
        record('view-count-mismatch-conflict', `feature-list=${listAfterConflict} diagnostics=${diagAfterConflict}`);
      }

      // =====================================================================
      // 2. SETTINGS / ZOOM-LIMIT round-trip — tighten the FR-10 clamp.
      // =====================================================================
      let clamp = { min: 0.1, max: 10000 };
      // 鍵を開けてから設定を開く。読むだけのままだと欄が無効で、入れたつもりの値が入らない（B115）。
      if (await clickMenuCommand(page, 'tools', 'tools.settings', { unlocked: true })) {
        await expect(page.getByTestId('settings-modal-root')).toBeVisible();
        await shot(page, 'settings-open');
        // Project tab holds the zoom-limit inputs.
        await page.getByTestId('settings-tab-project').click().catch(() => undefined);
        const zoomMin = page.getByLabel(PROJECT_FIELD_STRINGS.zoomMin).or(page.locator(`input[aria-label="${PROJECT_FIELD_STRINGS.zoomMin}"]`));
        const zoomMax = page.getByLabel(PROJECT_FIELD_STRINGS.zoomMax).or(page.locator(`input[aria-label="${PROJECT_FIELD_STRINGS.zoomMax}"]`));
        // 同じ欄を aria-label で直接引ける場合は、読み直しと同じ方法を使う。
        const { minInput, maxInput } = zoomLimitInputs(page);
        const useMin = (await minInput.count()) > 0 ? minInput : zoomMin;
        const useMax = (await maxInput.count()) > 0 ? maxInput : zoomMax;
        const TIGHT_MIN = 0.5;
        const TIGHT_MAX = 4;
        if ((await useMin.count()) > 0 && (await useMax.count()) > 0) {
          // 鍵は開けてあるので欄は有効のはず。有効でなければ、入れずに所見へ残す（§5.100）。
          const filled =
            (await useMin.isEnabled().catch(() => false)) && (await useMax.isEnabled().catch(() => false));
          if (filled) {
            await useMin.fill(String(TIGHT_MIN)).catch(() => undefined);
            await useMax.fill(String(TIGHT_MAX)).catch(() => undefined);
          }
          // 入ったことを読み返して確かめてから、保存して所見を記録する。
          const readBack = filled
            ? {
                min: Number(await useMin.inputValue().catch(() => Number.NaN)),
                max: Number(await useMax.inputValue().catch(() => Number.NaN)),
              }
            : null;
          const entered = readBack !== null && readBack.min === TIGHT_MIN && readBack.max === TIGHT_MAX;
          await shot(page, 'settings-zoom-edited');
          if (!entered) {
            record(
              'settings-zoom-not-entered',
              `zoom inputs did not take the values (enabled=${filled}, readBack=${JSON.stringify(readBack)})`,
            );
            await page.getByTestId('settings-cancel').click().catch(() => undefined);
          } else {
            await page.getByTestId('settings-save').click();
            await page.waitForTimeout(200);
            // If a rejection banner stayed open, the dialog won't close.
            if ((await page.getByTestId('settings-modal-root').count()) > 0) {
              const errs = await page.locator('[data-testid^="settings-error-"]').allTextContents().catch(() => []);
              record('settings-rejected', `settings save rejected: ${JSON.stringify(errs)}`);
              await page.getByTestId('settings-cancel').click().catch(() => undefined);
            } else {
              // 板が閉じただけでは保存できたとは言えない。開き直して、保存した値を読み返す。
              const saved = await readSavedZoomLimits(page);
              if (saved !== null && saved.min === TIGHT_MIN && saved.max === TIGHT_MAX) {
                clamp = { min: TIGHT_MIN, max: TIGHT_MAX };
                record('settings-clamp-applied', `zoom clamp now [${TIGHT_MIN}, ${TIGHT_MAX}]`);
              } else {
                record('settings-clamp-not-saved', `reopened settings show ${JSON.stringify(saved)}`);
              }
            }
          }
        } else {
          record('settings-zoom-inputs-missing', 'could not find zoomMin/zoomMax inputs');
          await page.getByTestId('settings-cancel').click().catch(() => undefined);
        }
      }
      await shot(page, 'settings-closed');

      // =====================================================================
      // 5. EXTREME ZOOM + PAN — wheel to the extremes, gate clamp every notch.
      // =====================================================================
      await returnToViewModeRecording(page, record);
      const layerBox = await inputLayer.boundingBox();
      const wx = layerBox ? layerBox.x + layerBox.width / 2 : cx;
      const wy = layerBox ? layerBox.y + layerBox.height / 2 : cy;
      // Zoom IN hard (many notches past the new max).
      for (let i = 0; i < 25; i += 1) {
        await page.mouse.move(wx, wy);
        await page.mouse.wheel(0, -120);
        await page.waitForTimeout(15);
        if (i % 5 === 0) await checkCamera(page, `zoom-in-${i}`, clamp);
      }
      await checkCamera(page, 'zoom-in-final', clamp);
      await shot(page, 'zoomed-in-max');
      const zMaxObserved = await readZoom(page);

      // Zoom OUT hard (many notches past the new min).
      for (let i = 0; i < 40; i += 1) {
        await page.mouse.move(wx, wy);
        await page.mouse.wheel(0, 120);
        await page.waitForTimeout(15);
        if (i % 5 === 0) await checkCamera(page, `zoom-out-${i}`, clamp);
      }
      await checkCamera(page, 'zoom-out-final', clamp);
      await shot(page, 'zoomed-out-min');
      const zMinObserved = await readZoom(page);
      if (Number.isFinite(zMaxObserved) && Number.isFinite(zMinObserved) && zMinObserved > zMaxObserved) {
        record('zoom-monotone', `min-observed ${zMinObserved} > max-observed ${zMaxObserved}`);
      }

      // PAN at extreme zoom: View-mode left drag should pan; gate hooks for NaN.
      const panBox = await inputLayer.boundingBox();
      if (panBox) {
        const px = panBox.x + panBox.width / 2;
        const py = panBox.y + panBox.height / 2;
        await page.mouse.move(px, py);
        await page.mouse.down();
        for (let i = 1; i <= 8; i += 1) {
          await page.mouse.move(px - i * 18, py - i * 12);
          await page.waitForTimeout(15);
        }
        await page.mouse.up();
        await checkCamera(page, 'after-extreme-pan', clamp);
        await shot(page, 'extreme-pan');
      }

      // =====================================================================
      // 3. SAVE→LOAD reachability + dirty flag (metamorphic save∘load=identity).
      // =====================================================================
      const unsavedBeforeSave = await diagUnsaved(page);
      if (unsavedBeforeSave !== 'あり') {
        record('dirty-not-set', `after edits unsaved=${unsavedBeforeSave} (expected あり)`);
      }
      await returnToViewModeRecording(page, record);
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
      } else {
        record('menu-not-open', 'ファイル menu did not open');
      }
      // The MenuBar toggles open/closed on the menu button — Esc does NOT close it,
      // so click the button again to dismiss the items overlay (otherwise it
      // intercepts later toolbar clicks).
      if (await fileItems.isVisible().catch(() => false)) {
        await page.getByTestId('menu-file').click().catch(() => undefined);
      }
      await fileItems.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {
        record('file-menu-stuck', 'ファイル menu items overlay did not close');
      });
      await shot(page, 'file-menu');

      // =====================================================================
      // 4. TIME-MOVE + UNDO 連打 (rapid) — gate time + undo identity.
      // =====================================================================
      await returnToViewModeRecording(page, record);
      const fwd = page.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, RAIL_STRINGS.unitYear) });
      const back = page.getByRole('button', { name: RAIL_STRINGS.stepBackLabel(1, RAIL_STRINGS.unitYear) });
      const cur = page.getByTestId('timeline-current');
      const t0 = ((await cur.textContent()) ?? '').trim();
      if (/NaN|Infinity|undefined/.test(t0)) record('timeline-current-malformed', `t0="${t0}"`);
      // Rapid: 8 forward, 8 back — should land where we started.
      for (let i = 0; i < 8; i += 1) await fwd.click().catch(() => undefined);
      for (let i = 0; i < 8; i += 1) await back.click().catch(() => undefined);
      const t1 = ((await cur.textContent()) ?? '').trim();
      if (t0 !== t1) record('time-roundtrip-violation', `fwd*8∘back*8 changed time: "${t0}" -> "${t1}"`);
      await checkCamera(page, 'time-roundtrip', clamp);
      await shot(page, 'time-roundtrip');

      // UNDO 連打 then REDO 連打; gate count identity.
      await returnToViewModeRecording(page, record);
      await showSidebarTab(page, 'features');
      const countBeforeUndo = await listedFeatureCount(page);
      await leaveViewMode(page);
      const canUndo = page.getByTestId('app-can-undo');
      const canRedo = page.getByTestId('app-can-redo');

      let undos = 0;
      for (let i = 0; i < 12; i += 1) {
        if ((await canUndo.textContent())?.trim() !== '1') break;
        await page.keyboard.press('Control+z');
        await page.waitForTimeout(70);
        if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
          await page.getByTestId('conflict-cancel').click().catch(() => undefined);
        }
        undos += 1;
        await checkCamera(page, `undo-${i}`, clamp);
        await activeFeature(page);
      }
      let redos = 0;
      for (let i = 0; i < undos; i += 1) {
        if ((await canRedo.textContent())?.trim() !== '1') break;
        await page.keyboard.press('Control+y');
        await page.waitForTimeout(70);
        if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
          await page.getByTestId('conflict-cancel').click().catch(() => undefined);
        }
        redos += 1;
        await checkCamera(page, `redo-${i}`, clamp);
        await activeFeature(page);
      }
      await returnToViewModeRecording(page, record);
      await showSidebarTab(page, 'features');
      const countAfterRedo = await listedFeatureCount(page);
      if (undos > 0 && undos === redos && countAfterRedo !== countBeforeUndo) {
        record('undo-redo-count-drift', `undo*${undos}∘redo*${redos}: count ${countBeforeUndo} -> ${countAfterRedo}`);
      }
      const diagAfterRedo = await diagFeatureCount(page);
      if (Number.isFinite(diagAfterRedo) && diagAfterRedo !== countAfterRedo) {
        record('view-count-mismatch-undo-redo', `feature-list=${countAfterRedo} diagnostics=${diagAfterRedo}`);
      }
      await shot(page, 'undo-redo-done');

      // Anchor ordering on the surviving selection.
      await returnToViewModeRecording(page, record);
      await showSidebarTab(page, 'features');
      const flist = page.locator('[data-testid^="feature-list-item-"]');
      if ((await flist.count()) > 0) {
        await flist.first().click();
        await page.waitForTimeout(100);
        await showSidebarTab(page, 'properties');
        await checkAnchorOrdering(page, 'final-selection');
        await shot(page, 'anchor-final');
      }

      await checkCamera(page, 'final', clamp);
      await activeFeature(page);
      await shot(page, 'final');

      console.log(`BUGHUNT_SUMMARY: ${JSON.stringify(anomalies)}`);
      await expect(page.getByTestId('app-shell')).toBeVisible();
    } finally {
      await app.close();
    }
  });
});
