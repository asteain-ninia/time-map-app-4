// バグ調査 2026-11-08 の 3 回目 1-6〜1-8: キーボードだけの操作。1-6 一覧は Tab の移動先が 1 つ
// （行の中の部品では止まらず、一覧の後ろへ抜けられる）。1-7 メニューは矢印キーで移動でき、Tab で
// 外へ出たら閉じる。Esc で閉じたら上の階層へフォーカスが戻る。1-8 ダイアログやパネルを閉じたら、
// 開いた元の要素へフォーカスが戻る（画面のどこにもフォーカスが無い状態にならない）。

import { test, expect, type Page } from '@playwright/test';

import { launchApp, loadSyntheticProject } from './helpers';

/** いま焦点を持つ部品の `data-testid`（無ければ空文字、body なら 'BODY'）。 */
async function focusedTestId(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (el === null || el === document.body) return 'BODY';
    return el.getAttribute('data-testid') ?? el.tagName;
  });
}

test.describe('キーボード: メニュー・板・一覧（バグ狩り 3 回目 1-6〜1-8）', () => {
  test('メニューは矢印で動け、Tab で外へ出たら閉じ、Esc で上の段へ焦点が戻る（1-7）', async () => {
    const { app, page } = await launchApp();
    try {
      const tools = page.getByTestId('menu-tools');
      await tools.focus();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('menu-items-tools')).toBeVisible();
      const first = await page.evaluate(() => document.activeElement?.getAttribute('data-command') ?? '');
      expect(first).not.toBe('');
      await page.keyboard.press('ArrowDown');
      const second = await page.evaluate(() => document.activeElement?.getAttribute('data-command') ?? '');
      expect(second).not.toBe('');
      expect(second).not.toBe(first);
      // ← → で隣のメニューが開く。
      await page.keyboard.press('ArrowRight');
      await expect(page.getByTestId('menu-items-tools')).toHaveCount(0);
      await expect(page.getByTestId('menu-help')).toHaveAttribute('aria-expanded', 'true');
      // Esc で閉じて、焦点は上の段のボタンへ。
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('menu-items-help')).toHaveCount(0);
      await expect.poll(() => focusedTestId(page)).toBe('menu-help');
      // Tab で外へ出たらメニューは開いたまま残らない。
      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('menu-items-help')).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('menu-items-help')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test('設定の板を Esc で閉じると、開いたメニューのボタンへ焦点が戻る（1-8）', async () => {
    const { app, page } = await launchApp();
    try {
      await page.getByTestId('menu-tools').focus();
      await page.keyboard.press('ArrowDown');
      await page.locator('[data-command="tools.settings"]').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('settings-dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
      await expect.poll(() => focusedTestId(page)).toBe('menu-tools');
    } finally {
      await app.close();
    }
  });

  test('地物へ跳ぶ欄（Ctrl+P）を Esc で閉じると、元の欄へ焦点が戻る（1-8）', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 12);
      const filter = page.getByTestId('ledger-scroller');
      await filter.focus();
      await page.keyboard.press('Control+p');
      await expect(page.getByTestId('jump-palette')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('jump-palette')).toHaveCount(0);
      await expect.poll(() => focusedTestId(page)).toBe('ledger-scroller');
    } finally {
      await app.close();
    }
  });

  test('一覧は Tab の止まり所が 1 つで、一覧の後ろへ抜けられる（1-6）', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 40);
      await expect(page.getByTestId('ledger-scroller')).toBeVisible();
      // 行の中の部品は Tab の輪に入らない。
      const stops = await page.evaluate(() =>
        Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-testid^="feature-list-item-"], [data-testid^="ledger-kind-"], [data-testid^="ledger-eye-"], [data-testid^="ledger-mark-"], [data-testid^="ledger-expand-"]',
          ),
        ).filter((el) => el.tabIndex >= 0).length,
      );
      expect(stops).toBe(0);
      // 絞り込みの欄から Tab で進むと、数回で一覧の外へ出る（40 行を順に通らない）。
      await page.getByTestId('unified-list-filter').focus();
      let left = false;
      for (let i = 0; i < 15 && !left; i += 1) {
        await page.keyboard.press('Tab');
        left = await page.evaluate(() => {
          const el = document.activeElement;
          const list = document.querySelector('[data-testid="unified-list"]');
          return el !== null && el !== document.body && list !== null && !list.contains(el);
        });
      }
      expect(left, 'Tab 15 回までに一覧の外へ出られる').toBe(true);
    } finally {
      await app.close();
    }
  });
});

test.describe('キーボード: GPT 審査の指摘（行のメニュー・跳ぶ欄の板・Enter で開いたメニュー）', () => {
  test('Enter で開いたメニューに ↓ で入れる', async () => {
    const { app, page } = await launchApp();
    try {
      await page.getByTestId('menu-tools').focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('menu-items-tools')).toBeVisible();
      await page.keyboard.press('ArrowDown');
      await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-command') ?? '')).not.toBe('');
    } finally {
      await app.close();
    }
  });

  test('Shift+F10 で開いた行のメニューは焦点を持ち、↓ で裏の一覧が動かず、Esc で一覧へ戻る', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 12);
      const scroller = page.getByTestId('ledger-scroller');
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      await scroller.focus();
      const before = await page.locator('[aria-selected="true"][role="treeitem"]').first().getAttribute('id');
      await page.keyboard.press('Shift+F10');
      await expect(page.getByTestId('context-menu')).toBeVisible();
      await page.keyboard.press('ArrowDown');
      await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-testid="context-menu"]') != null)).toBe(true);
      const after = await page.locator('[aria-selected="true"][role="treeitem"]').first().getAttribute('id');
      expect(after).toBe(before);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('context-menu')).toHaveCount(0);
      await expect.poll(() => focusedTestId(page)).toBe('ledger-scroller');
    } finally {
      await app.close();
    }
  });

  test('跳ぶ欄のコマンドで開いた設定の板を Esc で閉じると、跳ぶ欄を開く前の部品へ戻る', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 12);
      await page.getByTestId('ledger-scroller').focus();
      await page.keyboard.press('Control+p');
      await expect(page.getByTestId('jump-palette')).toBeVisible();
      await page.keyboard.type('>設定');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('settings-dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
      await expect.poll(() => focusedTestId(page)).toBe('ledger-scroller');
    } finally {
      await app.close();
    }
  });
});
