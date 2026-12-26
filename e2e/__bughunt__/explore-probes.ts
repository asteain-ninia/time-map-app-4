// 探索の spec（explore-*・explore2-*・explore3-*）が共通で使う手順。
//
// 見つけた異常は、失敗にせず記録して続ける。記録は spec ごとに分けるので、各 spec が {@link createExploration} を
// 1 回だけ呼ぶ（同じワーカーが続けて別の spec を動かしても、前の spec の記録が混ざらない）。
// 待ち方や記録の中身が違う手順は、各 spec に残してある。

import { expect, type Page } from '@playwright/test';

import { leaveViewMode, listedFeatureCount, returnToViewMode } from '../helpers';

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

/** 1 つの spec の異常の記録と、異常をそこへ記録する手順を作る。 */
export function createExploration() {
  const anomalies: Anomaly[] = [];

  function record(kind: string, detail: string): void {
    anomalies.push({ kind, detail });
    console.log(`BUGHUNT:${kind}: ${detail}`);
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

  async function checkCamera(page: Page, where: string): Promise<void> {
    const layer = page.getByTestId('map-input-layer');
    for (const a of ['data-pan-x', 'data-pan-y', 'data-zoom']) {
      const raw = await layer.getAttribute(a).catch(() => null);
      if (raw === null) continue;
      const v = Number(raw);
      if (!Number.isFinite(v)) record('coord-nonfinite', `${where}: ${a}=${raw}`);
    }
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
    if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click();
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

  /** 地物の一覧の件数と診断の件数を比べ、違えば記録する。 */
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
  ): Promise<'split' | 'no-confirm' | 'no-modal' | 'no-form'> {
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
    await page.getByTestId('knife-choose-0').click().catch(() => undefined);
    await page.getByTestId('knife-confirm-inheritor').click().catch(() => undefined);
    await page.waitForTimeout(120);
    const form = page.getByTestId('add-property-form');
    if (!(await form.isVisible().catch(() => false))) return 'no-form';
    await page.getByTestId('add-name').fill(name).catch(() => undefined);
    await page.getByTestId('add-save').click();
    await page.waitForTimeout(220);
    if ((await page.getByTestId('conflict-modal-root').count()) > 0) {
      record('knife-conflict-after-split', `split "${name}" save paused on conflict modal`);
      await page.getByTestId('conflict-cancel').click().catch(() => undefined);
    }
    return 'split';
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

  return {
    anomalies,
    record,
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
