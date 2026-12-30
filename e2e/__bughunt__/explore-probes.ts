// 探索の spec（explore-*・explore2-*・explore3-*）が共通で使う手順。
//
// 見つけた異常は、失敗にせず記録して続ける。記録は spec ごとに分けるので、各 spec が {@link createExploration} を
// 1 回だけ呼ぶ（同じワーカーが続けて別の spec を動かしても、前の spec の記録が混ざらない）。
// 待ち方や記録の中身が違う手順は、各 spec に残してある。

import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, type Page } from '@playwright/test';

import {
  armAddAreaTool,
  armToolUnselected,
  commitSquareFaceRecording,
  leaveViewMode,
  listedFeatureCount,
  placeVertices,
  returnToViewMode,
  squareCorners,
  textOf,
  TOOLS_TAKING_SELECTION,
} from '../helpers';
import { saveExplorationSplit } from './explore-history';

/** 探索で撮った画像の置き場。 */
export const shotDir = fileURLToPath(new URL('../../screenshots/__bughunt__', import.meta.url));

export interface Anomaly {
  readonly kind: string;
  readonly detail: string;
}

/** 右サイドバーのタブを開く。`features` は［一覧］の現在時刻、`events` は［一覧］の通史。 */
export async function showSidebarTab(page: Page, key: 'events' | 'features' | 'properties'): Promise<void> {
  const tabKey = key === 'properties' ? 'properties' : 'list';
  const tab = page.getByTestId(`sidebar-tab-${tabKey}`);
  if (await tab.isVisible().catch(() => false)) {
    await tab.click().catch(() => undefined);
  }
  if (key !== 'properties') {
    const mode = page.getByTestId(key === 'features' ? 'list-mode-current' : 'list-mode-history');
    if (await mode.isVisible().catch(() => false)) {
      await mode.click().catch(() => undefined);
    }
  }
}

/** 結合の設定のダイアログが開いていれば、初期値のまま確定する。開いていたかを返す（残すと後のクリックを遮る）。 */
export async function confirmMergeOptions(page: Page): Promise<boolean> {
  const dialog = page.getByTestId('merge-options-dialog');
  if (!(await dialog.isVisible().catch(() => false))) return false;
  await page.getByTestId('merge-options-confirm').click().catch(() => undefined);
  await dialog.waitFor({ state: 'detached', timeout: 6000 }).catch(() => undefined);
  return true;
}

/** 重なりの解決の画面で、どの行も先頭の選択肢を選ぶ。 */
export async function resolveEveryRow(page: Page): Promise<void> {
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
 * 1 つの spec の異常の記録と、異常をそこへ記録する手順を作る。撮った画像は
 * `screenshots/__bughunt__/<shotPrefix>-<通し番号>-<名前>.png` に置く。
 */
export function createExploration(shotPrefix: string) {
  const anomalies: Anomaly[] = [];
  let shotCount = 0;

  function record(kind: string, detail: string): void {
    anomalies.push({ kind, detail });
    console.log(`BUGHUNT:${kind}: ${detail}`);
  }

  async function shot(page: Page, label: string): Promise<void> {
    shotCount += 1;
    const file = resolve(shotDir, `${shotPrefix}-${String(shotCount).padStart(2, '0')}-${label}.png`);
    try {
      mkdirSync(shotDir, { recursive: true });
      await page.screenshot({ path: file });
    } catch (e) {
      record('screenshot-fail', `${label}: ${String(e)}`);
    }
  }

  async function activeFeature(page: Page): Promise<string> {
    const t = ((await page.getByTestId('app-active-feature').textContent()) ?? '').trim();
    if (/NaN|undefined|null|Infinity/.test(t)) {
      record('selection-malformed', `active-feature="${t}"`);
    }
    return t;
  }

  function attachListeners(page: Page): void {
    page.on('console', (msg) => {
      const type = msg.type();
      const text = msg.text();
      if (text.startsWith('BUGHUNT')) return; // our own scraping lines
      if (type === 'error') {
        record('console.error', text);
      } else if (type === 'warning') {
        if (/Warning:|React|Each child|deprecated|act\(/i.test(text)) {
          record('react.warning', text);
        } else {
          record('console.warning', text);
        }
      }
    });
    page.on('pageerror', (err) => record('pageerror', `${err.name}: ${err.message}`));
    page.on('crash', () => record('page.crash', 'renderer crashed'));
    void page.addInitScript(() => {
      window.addEventListener('unhandledrejection', (ev) => {
        console.error(`UNHANDLED_REJECTION: ${String((ev as PromiseRejectionEvent).reason)}`);
      });
    });
  }

  /** 地図の位置と倍率が有限の数か。`clamp` を渡すと、倍率がその範囲にあるかも見る。 */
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
      else if (a === 'data-zoom' && clamp !== undefined) {
        const eps = 1e-6; // 範囲の端での小数のずれ
        if (v < clamp.min - eps || v > clamp.max + eps) {
          record('zoom-clamp-violation', `${where}: data-zoom=${v} outside [${clamp.min}, ${clamp.max}]`);
        }
      }
    }
  }

  /** {@link checkCamera} に加えて、選んでいる頂点の表示が壊れていないかも見る。 */
  async function checkCameraAndVertex(page: Page, where: string): Promise<void> {
    await checkCamera(page, where);
    for (const id of ['app-active-vertex', 'app-active-vertex-owner']) {
      const t = ((await page.getByTestId(id).textContent().catch(() => '')) ?? '').trim();
      if (/NaN|Infinity/.test(t)) record('vertex-hook-malformed', `${where}: ${id}="${t}"`);
    }
  }

  /** 重なりの解決の画面が開いていれば、記録して取りやめる。開いていたかを返す。 */
  async function handleConflictModalIfPresent(page: Page): Promise<boolean> {
    const root = page.getByTestId('conflict-modal-root');
    if ((await root.count()) === 0) return false;
    record('conflict-modal-opened', 'edit commit paused on the conflict-resolution modal');
    const cancel = page.getByTestId('conflict-cancel');
    if (await cancel.isVisible().catch(() => false)) await cancel.click();
    await root.waitFor({ state: 'detached', timeout: 4000 }).catch(() => {
      record('conflict-modal-stuck', 'conflict modal did not close after cancel');
    });
    return true;
  }

  /** 面を 1 つ確定し、選択中の地物の id を返す（選択が無ければ ''）。 */
  async function commitFace(
    page: Page,
    cx: number,
    cy: number,
    half: number,
    parentIndex?: number,
  ): Promise<string> {
    await commitSquareFaceRecording(page, record, cx, cy, half, parentIndex, handleConflictModalIfPresent);
    return activeFeature(page);
  }

  async function checkAnchorOrdering(page: Page, where: string): Promise<void> {
    const rows = page.locator('[data-testid^="anchor-row-"]');
    const n = await rows.count();
    if (n === 0) return;
    const starts: number[] = [];
    for (let i = 0; i < n; i += 1) {
      const txt = ((await rows.nth(i).textContent()) ?? '').trim();
      if (/NaN|Infinity|undefined/.test(txt)) {
        record('anchor-row-malformed', `${where}: anchor row ${i} text="${txt}"`);
      }
      const m = txt.match(/-?\d+/);
      if (m) starts.push(Number(m[0]));
    }
    for (let i = 1; i < starts.length; i += 1) {
      const prev = starts[i - 1];
      const cur = starts[i];
      if (prev === undefined || cur === undefined) continue;
      if (cur < prev) {
        record(
          'anchor-order-violation',
          `${where}: anchor starts not ascending: ${prev} then ${cur}`,
        );
        break;
      }
    }
  }

  async function armEditTool(page: Page, tool: string): Promise<boolean> {
    await leaveViewMode(page);
    const btn = page.getByTestId(`tool-edit.${tool}`);
    if (!(await btn.isVisible().catch(() => false))) {
      record('edit-tool-missing', `tool-edit.${tool} not visible in the tool rail`);
      return false;
    }
    if ((await btn.getAttribute('aria-pressed')) !== 'true') {
      if (TOOLS_TAKING_SELECTION.includes(`edit.${tool}`)) await armToolUnselected(page, `edit.${tool}`);
      else await btn.click();
    }
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
    return true;
  }

  /** 閉じ残ったダイアログを記録して閉じ、次の段へ影響させない。 */
  async function clearStuckModals(page: Page, where: string): Promise<void> {
    const modals: ReadonlyArray<readonly [string, string]> = [
      ['conflict-modal-root', 'conflict-cancel'],
      ['knife-inheritor-modal-root', 'knife-modal-cancel'],
      ['add-property-form', 'add-form-cancel'],
      ['repair-modal-root', 'repair-abort'],
      ['unsaved-modal-root', 'unsaved-cancel'],
    ];
    for (const [root, cancel] of modals) {
      if ((await page.getByTestId(root).count()) > 0) {
        record('stuck-modal', `${where}: ${root} still present; dismissing`);
        await page.getByTestId(cancel).click().catch(() => undefined);
        await page.keyboard.press('Escape').catch(() => undefined);
      }
    }
  }

  async function clickMenuCommand(page: Page, menu: string, commandId: string): Promise<boolean> {
    await returnToViewMode(page);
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
      await page.getByTestId(`menu-${menu}`).click().catch(() => undefined);
      return false;
    }
    await item.click();
    return true;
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

  /** 地物の一覧の件数と診断の件数を比べ、違えば記録する。どちらも現在時刻で数えるので一致するはず。 */
  async function checkParity(page: Page, where: string): Promise<number> {
    await returnToViewMode(page);
    await showSidebarTab(page, 'features');
    const list = await listedFeatureCount(page);
    const diag = await diagFeatureCount(page);
    if (Number.isFinite(diag) && diag !== list) {
      record('view-count-mismatch', `${where}: feature-list=${list} diagnostics=${diag}`);
    }
    return list;
  }

  /** (kx, ky) を通る縦の切り口で 1 回分割する。 */
  async function knifeSplitVertical(
    page: Page,
    kx: number,
    ky: number,
    reach: number,
    name: string,
  ): Promise<'split' | 'no-confirm' | 'no-modal' | 'no-form' | 'no-commit'> {
    await page.mouse.click(kx, ky);
    await page.waitForTimeout(70);
    await page.mouse.click(kx, ky - reach); // above
    await page.mouse.click(kx, ky + reach); // below → pierces
    const cc = page.getByTestId('knife-confirm-cut');
    if (!(await cc.isVisible().catch(() => false))) return 'no-confirm';
    await cc.click();
    await page.waitForTimeout(140);
    const modal = page.getByTestId('knife-inheritor-modal-root');
    if ((await modal.count()) === 0) return 'no-modal';
    // n-way chooser (commit 01ed1d6): a vertical 2-point cut yields 2 pieces →
    // knife-choose-0 / knife-choose-1 (index-based, not the old A/B testids).
    const choose0 = page.getByTestId('knife-choose-0');
    await expect(choose0).toBeVisible();
    await choose0.click();
    await page.getByTestId('knife-confirm-inheritor').click().catch(() => undefined);
    await page.waitForTimeout(120);
    const form = page.getByTestId('add-property-form');
    if (!(await form.isVisible().catch(() => false))) return 'no-form';
    return (await saveExplorationSplit(page, name, record)) ? 'split' : 'no-commit';
  }

  async function diagCurrentTime(page: Page): Promise<string> {
    if (!(await clickMenuCommand(page, 'help', 'help.diagnostics'))) return '?';
    await expect(page.getByTestId('diagnostics-panel')).toBeVisible();
    const raw = ((await page.getByTestId('diagnostics-current-time').textContent().catch(() => '')) ?? '').trim();
    if (/NaN|Infinity|undefined/.test(raw)) record('diag-time-malformed', `current-time="${raw}"`);
    await page.getByTestId('diagnostics-panel-close').click().catch(() => undefined);
    await page.keyboard.press('Escape').catch(() => undefined);
    return raw;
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

  // Try ONE merge of two faces clicked at (ax,ay) and (bx,by). Returns count delta-aware outcome.
  async function tryMerge(
    page: Page,
    ax: number,
    ay: number,
    bx: number,
    by: number,
  ): Promise<'merged' | 'no-confirm'> {
    await page.mouse.click(ax, ay);
    await page.waitForTimeout(70);
    await page.mouse.click(bx, by);
    await page.waitForTimeout(120);
    const tc = ((await page.getByTestId('merge-target-count').textContent().catch(() => '')) ?? '').trim();
    record('merge-target-count', `merge target-count="${tc}"`);
    const mergeConfirm = page.getByTestId('merge-confirm');
    if (
      (await mergeConfirm.isVisible().catch(() => false)) &&
      (await mergeConfirm.isEnabled().catch(() => false))
    ) {
      await mergeConfirm.click().catch(() => undefined);
      await page.waitForTimeout(220);
      // FR-52: merge-confirm opens the options dialog; 確定 with the seeded defaults
      // runs the merge (the caller asserts the count drops after this returns).
      await confirmMergeOptions(page);
      if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
        await page.getByTestId('conflict-cancel').click().catch(() => undefined);
      }
      return 'merged';
    }
    const msg = await textOf(page, 'merge-message');
    if (msg) record('merge-flow-note', `merge produced message="${msg}"`);
    else record('merge-flow-note', 'merge-confirm not enabled (fewer than 2 valid targets resolved)');
    return 'no-confirm';
  }

  /** ［ファイル］メニューに 4 つの項目があり、押せるかを見る（押さない。OS の画面が開くと止まる）。 */
  async function checkFileMenu(page: Page): Promise<void> {
    await page.getByTestId('menu-file').click();
    const items = page.getByTestId('menu-items-file');
    if (await items.isVisible().catch(() => false)) {
      for (const cmd of ['file.new', 'file.open', 'file.save', 'file.saveAs']) {
        const item = items.locator(`[data-command="${cmd}"]`);
        if ((await item.count()) === 0) record('file-command-missing', `${cmd} not present in ファイル menu`);
        else if (!(await item.isEnabled().catch(() => false))) record('file-command-disabled', `${cmd} is disabled`);
      }
      // Escape ではメニューが閉じないので、同じボタンをもう一度押す。
      await page.getByTestId('menu-file').click().catch(() => undefined);
    } else {
      record('menu-not-open', 'ファイル menu did not open');
    }
    await items.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {
      record('file-menu-stuck', 'ファイル menu items overlay did not close');
    });
    await shot(page, 'file-menu');
  }

  /** 分割を 1 つ取り消してやり直し、件数が減ってから元に戻るかを見る。 */
  async function undoAndRedoSplit(page: Page, countAfterSplits: number): Promise<void> {
    await armEditTool(page, 'select');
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
    await checkCameraAndVertex(page, 'after-undo-split');
    const countAfterUndo = await checkParity(page, 'after-undo-split');
    if (countAfterUndo >= countAfterSplits) {
      record('undo-no-reduction', `undo did not reduce count: after-splits=${countAfterSplits} after-undo=${countAfterUndo}`);
    } else {
      record('undo-reduced', `undo moved count ${countAfterSplits} -> ${countAfterUndo}`);
    }
    await armEditTool(page, 'select');
    await page.keyboard.press('Control+y').catch(() => undefined);
    await page.waitForTimeout(180);
    const countAfterRedo = await checkParity(page, 'after-redo-split');
    if (countAfterRedo !== countAfterSplits) {
      record('redo-not-identity', `redo did not restore count: expected ${countAfterSplits}, got ${countAfterRedo}`);
    }
    await shot(page, 'undo-redo-split');
  }

  /**
   * いちばん速い速度で再生し、250ms ごとに `sampleCount` 回（偶数）、年を読む。年が壊れない・戻らない・
   * 進むかと、一時停止が効くかを記録する。`changeSpeed` なら、半分の所で速度をいちばん遅くしてから戻す。
   */
  async function probePlayback(page: Page, sampleCount: number, { changeSpeed = false } = {}): Promise<void> {
    const playback = page.getByTestId('timeline-playback');
    if (await playback.isVisible().catch(() => false)) {
      // Pick the fastest 再生速度 available so the run covers many years.
      const speed = page.getByRole('combobox', { name: '再生速度' });
      if (await speed.isVisible().catch(() => false)) {
        const optLabels = await speed.locator('option').allTextContents().catch(() => []);
        if (optLabels.length > 0) {
          await speed.selectOption({ index: optLabels.length - 1 }).catch(() => undefined);
        }
      }
      const toggle = page.getByRole('button', { name: /再生|一時停止/ }).first();
      const cur = page.getByTestId('timeline-current');
      const before = ((await cur.textContent().catch(() => '')) ?? '').trim();
      if (/NaN|Infinity|undefined/.test(before)) record('timeline-current-malformed', `pre-play="${before}"`);

      await toggle.click().catch(() => undefined); // ▶ play
      await page.waitForTimeout(120);
      const pressedDuringPlay = await toggle.getAttribute('aria-pressed').catch(() => null);
      if (pressedDuringPlay !== 'true') {
        record('playback-not-pressed', `play button aria-pressed=${pressedDuringPlay} after clicking 再生`);
      }

      // Sample timeline-current repeatedly during a multi-second auto-advance.
      const samples: number[] = [];
      const parseYear = (t: string): number => {
        const m = t.match(/-?\d+/);
        return m ? Number(m[0]) : Number.NaN;
      };
      for (let i = 0; i < sampleCount; i += 1) {
        await page.waitForTimeout(250);
        const t = ((await cur.textContent().catch(() => '')) ?? '').trim();
        if (/NaN|Infinity|undefined/.test(t)) {
          record('timeline-current-malformed', `play sample ${i}="${t}"`);
        }
        const y = parseYear(t);
        if (Number.isFinite(y)) samples.push(y);
        if (i === sampleCount / 2 - 1) {
          if (changeSpeed) {
            await speed.selectOption({ index: 0 });
            await page.waitForTimeout(120);
            await speed.selectOption({ index: (await speed.locator('option').count()) - 1 });
          }
          await shot(page, 'playback-mid');
        }
      }
      await toggle.click().catch(() => undefined); // ⏸ pause
      await page.waitForTimeout(150);
      const pressedAfterPause = await toggle.getAttribute('aria-pressed').catch(() => null);
      if (pressedAfterPause === 'true') {
        record('playback-pause-stuck', 'pause click left play button still aria-pressed=true');
      }
      await shot(page, 'playback-paused');

      // MONOTONE gate: auto-advance only moves time forward — samples must be
      // non-decreasing (a backward jump while playing is a bug). Also require it
      // actually MOVED at all.
      let regressions = 0;
      for (let i = 1; i < samples.length; i += 1) {
        const prev = samples[i - 1];
        const curY = samples[i];
        if (prev !== undefined && curY !== undefined && curY < prev) regressions += 1;
      }
      if (regressions > 0) {
        record('playback-non-monotone', `timeline-current regressed ${regressions}× during play: ${JSON.stringify(samples)}`);
      }
      if (samples.length >= 2) {
        const first = samples[0];
        const last = samples[samples.length - 1];
        if (first !== undefined && last !== undefined && last === first) {
          record('playback-no-advance', `timeline-current did not advance during ~${sampleCount / 4}s play (stayed ${first})`);
        }
      }
      const after = ((await cur.textContent().catch(() => '')) ?? '').trim();
      if (/NaN|Infinity|undefined/.test(after)) record('timeline-current-malformed', `post-pause="${after}"`);
    } else {
      record('playback-control-missing', 'timeline-playback control not visible');
    }
  }

  /** 地物を描いたまま、拡大・移動・縮小する時間を測り、`slowMs`（既定は 4 秒）を超えたら記録する。 */
  async function timeCamera(
    page: Page,
    { featureCount, zoomIn, reach, zoomOut, slowMs = 4000 }: {
      readonly featureCount: number;
      readonly zoomIn: number;
      readonly reach: number;
      readonly zoomOut: number;
      readonly slowMs?: number;
    },
  ): Promise<void> {
    const lbox = await page.getByTestId('map-input-layer').boundingBox();
    if (lbox === null) throw new Error('map-input-layer の大きさが読めない');
    const wx = lbox.x + lbox.width / 2;
    const wy = lbox.y + lbox.height / 2;

    const timeLeg = async (label: string, fn: () => Promise<void>): Promise<void> => {
      const t0 = Date.now();
      await fn();
      const dt = Date.now() - t0;
      if (dt > slowMs) record('perf-slow-leg', `${label} took ${dt}ms with ${featureCount} features`);
      await checkCamera(page, `perf-${label}`);
    };

    await timeLeg('zoom-in', async () => {
      for (let i = 0; i < zoomIn; i += 1) {
        await page.mouse.move(wx, wy);
        await page.mouse.wheel(0, -120);
        await page.waitForTimeout(8);
      }
    });
    await shot(page, 'perf-zoomed-in');

    await timeLeg('pan-burst', async () => {
      const pan = async (dx: number, dy: number): Promise<void> => {
        await page.mouse.move(wx, wy);
        await page.mouse.down();
        for (let s = 1; s <= 6; s += 1) {
          await page.mouse.move(wx + (dx * s) / 6, wy + (dy * s) / 6);
          await page.waitForTimeout(6);
        }
        await page.mouse.up();
        await page.waitForTimeout(20);
      };
      await pan(reach, 0);
      await pan(-2 * reach, 0);
      await pan(0, reach);
      await pan(0, -2 * reach);
    });
    await shot(page, 'perf-panned');

    await timeLeg('zoom-out', async () => {
      for (let i = 0; i < zoomOut; i += 1) {
        await page.mouse.move(wx, wy);
        await page.mouse.wheel(0, 120);
        await page.waitForTimeout(8);
      }
    });
    await shot(page, 'perf-zoomed-out');
  }

  return {
    anomalies,
    record,
    shot,
    checkCameraAndVertex,
    handleConflictModalIfPresent,
    commitFace,
    commitFaceMaybeConflict,
    gateConflictModal,
    tryMerge,
    checkFileMenu,
    undoAndRedoSplit,
    probePlayback,
    timeCamera,
    activeFeature,
    attachListeners,
    checkCamera,
    checkAnchorOrdering,
    armEditTool,
    clearStuckModals,
    clickMenuCommand,
    diagFeatureCount,
    diagUnsaved,
    checkParity,
    knifeSplitVertical,
    diagCurrentTime,
  };
}
