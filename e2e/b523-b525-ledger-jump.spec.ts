// B523–525: Tab/Enter のブラウザ既定動作、閲覧ロック、12件を越えたコマンドを実機で固定する。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { LEDGER_STRINGS } from '../src/ui/discovery/strings';
import { JUMP_MAX_CANDIDATES } from '../src/ui/discovery/jump-palette';
import { enterEditMode, jumpToYear, launchApp, loadProject } from './helpers';

function fixture(): string {
  const path = test.info().outputPath('ledger.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  const histories = ['a', 'b'].map((id, i) => {
    const t = leafTile(id, i * 15, 0, 10, 10);
    return history(id, [{ year: 1000, features: [t.feature], vertices: t.vertices }]);
  });
  writeFileSync(path, buildTmap({ manifest: serialize({ ...buildEmptyProject(), histories }), baseMapImage: new Uint8Array() }));
  return path;
}

test('B523: 選択中にTabで通史へ進みEnterで一覧を切り替える', async () => {
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, fixture())).toBe('loaded');
    await enterEditMode(page);
    await jumpToYear(page, 1100);
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId('feature-list-item-a').click();
    await page.getByTestId('list-mode-current').focus();
    await page.keyboard.press('Tab');
    const history = page.getByTestId('list-mode-history');
    await expect(history).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(history).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await app.close();
  }
});

test('B524: 閲覧中の行のCtrl+クリックは印を付けず理由を出す', async () => {
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, fixture())).toBe('loaded');
    await jumpToYear(page, 1100);
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId('feature-list-item-a').click();
    await expect(page.getByTestId('mode-view')).toHaveAttribute('aria-pressed', 'true');
    const mark = page.getByTestId('ledger-mark-b');
    await expect(mark).toBeDisabled();
    await page.getByTestId('feature-list-item-b').click({ modifiers: ['Control'] });
    await expect(mark).not.toBeChecked();
    await expect(page.getByTestId('app-active-feature')).toHaveText('a');
    await expect(page.getByTestId('statusbar-result')).toContainText(LEDGER_STRINGS.markReadOnly);
    await enterEditMode(page);
    await page.getByTestId('feature-list-item-b').click({ modifiers: ['Control'] });
    await expect(mark).toBeChecked();
  } finally {
    await app.close();
  }
});

test('B525: > コマンド検索は12件より後まで鍵盤で送り、診断情報を開ける', async () => {
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, fixture())).toBe('loaded');
    await enterEditMode(page);
    await jumpToYear(page, 1100);
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId('feature-list-item-a').click();
    await page.keyboard.press('Control+p');
    const input = page.getByTestId('jump-palette-input');
    await input.fill('>');
    await expect(page.getByTestId('jump-palette-item-more')).toHaveCount(0);
    const items = page.getByTestId('jump-palette').locator('[data-kind="command"]');
    const diag = page.getByTestId('jump-palette-item-help.diagnostics');
    await expect(diag).toHaveCount(1);
    const ids = await items.evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    const index = ids.indexOf('jump-palette-item-help.diagnostics');
    expect(index).toBeGreaterThanOrEqual(JUMP_MAX_CANDIDATES);
    for (let i = 0; i < index; i += 1) await input.press('ArrowDown');
    await expect(diag).toHaveAttribute('aria-pressed', 'true');
    await expect(diag).toBeInViewport();
    await expect(input).toBeFocused();
    await input.press('Enter');
    await expect(page.getByTestId('diagnostics-feature-count')).toBeVisible();
    await expect(page.getByTestId('unified-list-filter')).toHaveValue('');
  } finally {
    await app.close();
  }
});
