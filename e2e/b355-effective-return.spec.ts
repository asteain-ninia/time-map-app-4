import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { jumpToYear, launchApp, leaveViewMode, loadProject, projectStats } from './helpers';

test('B355(5): 下位領域のない錨ではなく、地物が地図に戻る年を知らせる', async () => {
  const a = leafTile('a', 0, 0, 8, 8, 'n');
  const d = leafTile('d', 20, 0, 8, 8, 'n');
  const f = leafTile('f', 40, 0, 8, 8, 'n');
  const project = { ...buildEmptyProject(), histories: [
    history('n', [
      { year: 800, end: 1000, features: [aggregate('n')], vertices: [] },
      { year: 1500, features: [aggregate('n')], vertices: [] },
      { year: 2000, features: [aggregate('n')], vertices: [] },
    ]),
    history('a', [{ year: 800, end: 1000, features: [a.feature], vertices: a.vertices }]),
    history('d', [
      { year: 1000, features: [], vertices: [] },
      { year: 1500, features: [d.feature], vertices: d.vertices },
    ]),
    history('f', [{ year: 2000, features: [f.feature], vertices: f.vertices }]),
  ] };
  const path = test.info().outputPath('project.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({ manifest: serialize(project), baseMapImage: new Uint8Array() }));
  const { app, page } = await launchApp();
  page.setDefaultTimeout(4000);
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await leaveViewMode(page);
    await jumpToYear(page, 1550);
    if (await page.getByTestId('feature-list-item-d').count() === 0) {
      await page.getByTestId('ledger-expand-n').click();
    }
    await page.getByTestId('feature-list-item-d').click();
    await expect(page.getByTestId('app-active-feature')).toHaveText('d');
    await page.getByTestId('sidebar-tab-properties').click();
    await page.getByTestId('anchor-section-summary').click();
    await page.getByTestId('anchor-interval-summary-anchor-d-1').click();
    await page.getByTestId('anchor-interval-start-anchor-d-1-year').fill('2500');
    await page.getByTestId('save-button').click();
    // n は 1500〜2000 年に存在しなくなるので、［保存］の前に確認が出る（B765）。
    const impact = page.getByTestId('interval-save-impact-cascaded');
    await expect(impact).toContainText(PROPERTY_STRINGS.endHereImpactCascaded('agg-n', '1500年'));
    await expect(impact).toContainText(PROPERTY_STRINGS.endHereImpactCascadedReturns('agg-n', '2000年'));
    await page.getByTestId('interval-save-impact-confirm').click();
    await expect(page.getByTestId('interval-save-impact')).toHaveCount(0);
    await jumpToYear(page, 1500);
    await page.getByTestId('sidebar-tab-list').click();
    await expect(page.getByTestId('feature-list-item-n')).toHaveCount(0);
    await jumpToYear(page, 900);
    await page.getByTestId('feature-list-item-n').click();
    await page.getByTestId('sidebar-tab-properties').click();
    const before = await projectStats(page);
    await page.getByTestId('end-here').click();
    const board = page.getByTestId('end-here-impact');
    await expect(board).toContainText(PROPERTY_STRINGS.endHereImpactReappears('2000年'), { timeout: 3000 });
    await page.getByTestId('end-here-impact-cancel').click();
    expect(await projectStats(page)).toEqual(before);
    await page.getByTestId('end-here').click();
    await page.getByTestId('end-here-impact-confirm').click();
    await page.getByTestId('sidebar-tab-list').click();
    await expect(page.getByTestId('feature-list-item-n')).toHaveCount(0);
    await jumpToYear(page, 1999);
    await expect(page.getByTestId('feature-list-item-n')).toHaveCount(0);
    await jumpToYear(page, 2000);
    await expect(page.getByTestId('feature-list-item-n')).toBeVisible();
    const stored = readFileSync(path);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+s');
    await page.getByTestId('overwrite-confirm').click();
    await expect.poll(() => readFileSync(path).equals(stored)).toBe(false);
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1999);
    await expect(page.getByTestId('feature-list-item-n')).toHaveCount(0);
    await jumpToYear(page, 2000);
    await expect(page.getByTestId('feature-list-item-n')).toBeVisible();
  } finally {
    await app.close();
  }
});
