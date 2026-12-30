// B687 の残り: 選択を残したまま存在しない年へ移動し、F2 で改名を試す。
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { LEDGER_STRINGS } from '../src/ui/discovery/strings';
import { SIDEBAR_CONTENT_STRINGS } from '../src/ui/shell/strings';
import { enterEditMode, jumpToYear, launchApp, loadProject } from './helpers';
import { writeProjectFile } from './fixtures/project-file';

for (const [year, focus, historyMode] of [[900, 'list', true], [1300, 'map', false]] as const) {
  test(`B687: 不在の${year}年にF2で入力を始めずに断り、存在する年で改名できる（${focus}）`, async () => {
    const a = leafTile('a', 0, 0, 10, 10);
    const file = writeProjectFile('absent-rename.gimoza', { histories: [
        history('a', [{ year: 1000, end: 1200, features: [a.feature], vertices: a.vertices }]),
      ] });
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, file)).toBe('loaded');
      await enterEditMode(page);
      await jumpToYear(page, 1100);
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('feature-list-item-a').click();
      await jumpToYear(page, year);
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      if (historyMode) await page.getByTestId('list-mode-history').click();
      if (focus === 'list') await page.getByTestId('ledger-scroller').focus();
      else await page.getByTestId('statusbar-result').click();
      await page.keyboard.press('F2');
      await expect(page.getByTestId('ledger-name-input-a')).toHaveCount(0);
      const status = page.getByTestId('statusbar-result');
      await expect(status).toContainText(SIDEBAR_CONTENT_STRINGS.quickEditNoTarget('この年'));
      await expect(status).not.toContainText(LEDGER_STRINGS.editDiscardedContextChanged);
      await expect(page.getByTestId('timeline-current')).toHaveText(`${year}年`);
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
      await expect(page.getByTestId(historyMode ? 'list-mode-history' : 'list-mode-current')).toHaveAttribute('aria-pressed', 'true');

      await jumpToYear(page, 1100);
      await page.getByTestId('ledger-scroller').focus();
      await page.keyboard.press('F2');
      const input = page.getByTestId('ledger-name-input-a');
      await expect(input).toBeFocused();
      await expect(input).toHaveValue('leaf-a');
      await input.fill('改名した地物');
      await input.press('Enter');
      await expect(page.getByTestId('feature-list-item-a')).toContainText('改名した地物');
      await expect(status).not.toContainText(SIDEBAR_CONTENT_STRINGS.quickEditNoTarget('この年'));
    } finally {
      await app.close();
    }
  });
}
