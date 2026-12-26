// 通史の種別検索と作業リストから通史へ移った後の件数（B704・B705）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { LEDGER_STRINGS } from '../src/ui/discovery/strings';
import { jumpToYear, launchApp, leaveViewMode, loadProject } from './helpers';

test('B704・B705: 時刻と作業リストを切り替えても、通史は錨の種別と件数を示す', async () => {
  const a = leafTile('a', 0, 0, 8, 8), b = leafTile('b', 15, 0, 8, 8), c = leafTile('c', 30, 0, 8, 8);
  const named = (t: typeof a, name: string, kindLabel: string) => ({
    features: [{ ...t.feature, attributes: { ...t.feature.attributes, name }, kindLabel }], vertices: t.vertices,
  });
  const path = test.info().outputPath('ledger-history.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories: [
      history('a', [{ year: 1000, ...named(a, 'アーカイブ', '古都') }, { year: 1300, ...named(a, '新都', '首府') }]),
      history('b', [{ year: 1000, end: 1400, ...named(b, 'ビー', '古都') }]),
      history('c', [{ year: 1200, ...named(c, 'シー', '港町') }]),
    ] }),
    baseMapImage: new Uint8Array(),
  }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1100);
    await leaveViewMode(page);
    await page.getByTestId('sidebar-tab-list').click();
    const input = page.getByTestId('unified-list-filter');
    const count = page.getByTestId('unified-list-count');
    await input.fill('古都');
    await expect(count).toHaveText(LEDGER_STRINGS.countFiltered(2, 2));
    await page.getByTestId('list-mode-history').click();
    await expect(count).toHaveText(LEDGER_STRINGS.countFiltered(2, 4));
    await expect(page.getByTestId('event-list-item-anchor-a-0')).toBeVisible();
    await expect(page.getByTestId('event-list-item-anchor-b-0')).toBeVisible();
    await jumpToYear(page, 1500);
    await expect(count).toHaveText(LEDGER_STRINGS.countFiltered(2, 4));
    await input.fill('首府');
    await page.getByTestId('event-list-item-anchor-a-1').click();
    await expect(page.getByTestId('app-active-feature')).toHaveText('a');
    await page.getByTestId('list-mode-current').click();
    await expect(count).toHaveText(LEDGER_STRINGS.countFiltered(1, 3));
    await input.fill('');
    await page.getByTestId('bundle-expression').fill('.*');
    await page.getByTestId('bundle-make').click();
    await page.getByTestId('bundle-only-unfinished').check();
    await page.getByTestId('list-mode-history').click();
    await expect(count).toHaveText(LEDGER_STRINGS.countAll(4));
    await expect(page.getByTestId('bundle-only-unfinished')).toHaveCount(0);
    await page.getByTestId('list-mode-current').click();
    await expect(page.getByTestId('bundle-only-unfinished')).toBeChecked();
  } finally {
    await app.close();
  }
});
