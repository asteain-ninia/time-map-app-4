import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { changeStart } from '../src/domain/anchor-series';
import { editFeatureInterval } from '../src/domain/affiliation/interval-edit';
import { endRunAt } from '../src/domain/affiliation/series-intervals';
import { aggregate, fid, history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { getCalendar } from '../src/domain/time/calendar';
import { timePointYear as y } from '../src/domain/time/time-point';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { jumpToYear, launchApp, enterEditMode, loadProject } from './helpers';

test('B427: 上位領域を延ばした後、下位領域が実際に戻る年を知らせる', async () => {
  const a = leafTile('a', 0, 0, 10, 10, 'n');
  const d = leafTile('d', 20, 0, 10, 10, 'n');
  const f = leafTile('f', 40, 0, 10, 10, 'n');
  const x = leafTile('x', 60, 0, 10, 10, 'g');
  const base = [
    history('g', [
      { year: 800, features: [aggregate('g', ['n', 'x'])], vertices: [] },
      { year: 1000, features: [aggregate('g', ['x'])], vertices: [] },
      { year: 1500, features: [aggregate('g', ['n', 'x'])], vertices: [] },
    ]),
    history('n', [
      { year: 800, end: 1000, features: [aggregate('n', ['a'], 'g')], vertices: [] },
      { year: 1500, features: [aggregate('n', ['d'], 'g')], vertices: [] },
      { year: 2000, features: [aggregate('n', ['d', 'f'], 'g')], vertices: [] },
    ]),
    history('a', [{ year: 800, end: 1000, features: [a.feature], vertices: a.vertices }]),
    history('d', [{ year: 1000, features: [], vertices: [] }, { year: 1500, features: [d.feature], vertices: d.vertices }]),
    history('f', [{ year: 2000, features: [f.feature], vertices: f.vertices }]),
    history('x', [{ year: 800, features: [x.feature], vertices: x.vertices }]),
  ];
  // ファイルへ書く前の二手も確定と同じ域の命令で作る。
  const calendar = getCalendar('gregorian');
  const ended = editFeatureInterval(base, fid('g'), (s) =>
    endRunAt(s, fid('g'), base[0]!.series.entries[1]!.anchor.id, y(1000), calendar), calendar);
  if (!ended.ok) throw new Error(JSON.stringify(ended));
  const moved = editFeatureInterval(ended.histories, fid('d'), (s) =>
    changeStart(s, base[3]!.series.entries[1]!.anchor.id, y(2500), calendar), calendar);
  if (!moved.ok) throw new Error(JSON.stringify(moved));

  const path = test.info().outputPath('nested.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories: moved.histories }),
    baseMapImage: new Uint8Array(),
  }));
  const { app, page } = await launchApp();
  page.setDefaultTimeout(5000);
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await enterEditMode(page);
    await jumpToYear(page, 900);
    await page.getByTestId('feature-list-item-g').click();
    await page.getByTestId('sidebar-tab-properties').click();
    await page.getByTestId('anchor-section-summary').click();
    await page.getByTestId('anchor-interval-summary-anchor-g-0').click();
    await page.getByTestId('anchor-interval-end-anchor-g-0-year').fill('2600');
    await page.getByTestId('save-button').click();
    const result = page.getByTestId('statusbar-result');
    await expect(result).toContainText('（leaf-x）が、1000年から');
    await expect(result).toContainText('（agg-n）が、2000年から', { timeout: 3500 });
    await expect(result).not.toContainText('（agg-n）が、1500年から');
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId('unified-list-filter').fill('agg-n');
    await jumpToYear(page, 1999);
    await expect(page.getByTestId('feature-list-item-n')).toHaveCount(0);
    await jumpToYear(page, 2000);
    await expect(page.getByTestId('feature-list-item-n')).toBeVisible();
  } finally {
    await app.close();
  }
});
