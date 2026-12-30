// B730: 国を終了するとき、確認の画面で「下位領域も同じ年に終わらせる」を選ぶと、州と直轄領も一緒に終わる。選択を外すと戻る。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { setEndWithChildren } from '../src/domain/anchor-series';
import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import type { AreaFeature } from '../src/domain/feature';
import { serialize } from '../src/domain/persistence/index';
import { getCalendar } from '../src/domain/time/calendar';
import { timePointYear } from '../src/domain/time/time-point';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { clickClearOfStickyBars, enterEditMode, jumpToYear, launchApp, loadProject, openPropertySection } from './helpers';

const named = <F extends AreaFeature>(f: F, name: string): F => ({ ...f, attributes: { ...f.attributes, name } });

test('B730: 国を下位領域ごと終わらせ、後から選択を外して戻せる', async () => {
  const [a, d] = [leafTile('a', 0, 0, 10, 10, 'N'), leafTile('d', 10, 0, 10, 10, 'N')];
  const path = test.info().outputPath('end-with-children.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories: [
      history('N', [{ year: 1000, features: [named(aggregate('N'), '国')], vertices: [] }]),
      history('a', [{ year: 1000, features: [named(a.feature, '州')], vertices: a.vertices }]),
      history('d', [{ year: 1000, features: [{ ...named(d.feature, '国 直轄領'), directDomain: true }], vertices: d.vertices }]),
    ] }),
    baseMapImage: new Uint8Array(),
  }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await enterEditMode(page);
    await jumpToYear(page, 1500);
    const undo = page.getByTestId('app-can-undo');
    const state = page.getByTestId('feature-list-item-a');
    const list = page.getByTestId('sidebar-tab-list');
    const properties = page.getByTestId('sidebar-tab-properties');
    await list.click();
    await page.getByTestId('ledger-expand-N').click();
    await expect(state).toHaveCount(1);
    await page.getByTestId('feature-list-item-N').click();
    await properties.click();

    await page.getByTestId('end-here').click();
    await expect(page.getByTestId('end-here-impact-choice-keep')).toBeChecked();
    await expect(page.getByTestId('end-here-impact-promoted')).toContainText('州');
    await page.getByTestId('end-here-impact-choice-together').click();
    await expect(page.getByTestId('end-here-impact-promoted')).toHaveCount(0);
    await expect(page.getByTestId('end-here-impact-cascaded')).toContainText(PROPERTY_STRINGS.endChildrenEnds(1, '州', '1500年', null));
    await page.getByTestId('end-here-impact-confirm').click();
    await expect(undo).toHaveText('1');
    await list.click();
    for (const [year, count] of [[1499, 1], [1500, 0], [1900, 0]] as const) {
      await jumpToYear(page, year);
      await expect(state).toHaveCount(count);
    }

    await jumpToYear(page, 1200);
    await page.getByTestId('feature-list-item-N').click();
    await properties.click();
    await openPropertySection(page, 'anchor-section');
    await clickClearOfStickyBars(page.locator('[data-testid^="anchor-interval-summary-"]').first());
    await clickClearOfStickyBars(page.locator('[data-testid^="anchor-interval-end-children-"]'));
    await expect(page.getByTestId('interval-save-impact-choice-together')).toBeChecked();
    await page.getByTestId('interval-save-impact-choice-keep').click();
    await page.getByTestId('interval-save-impact-confirm').click();
    await expect(page.getByTestId('interval-save-impact-confirm')).toHaveCount(0);
    await list.click();
    await jumpToYear(page, 1900);
    await expect(state).toHaveCount(1);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect(undo).toHaveText('1');
    await expect(state).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('B730: 下位領域ごと終わる予定の国を結合するとき、下位領域も予定どおり終わらせられる', async () => {
  const [a, b] = [leafTile('a', 0, 0, 10, 10, 'N'), leafTile('b', 20, 0, 10, 10, 'M')];
  const n = history('N', [{ year: 1000, end: 1500, features: [named(aggregate('N'), '北国')], vertices: [] }]);
  const path = test.info().outputPath('merge-end-with-children.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories: [
      { ...n, series: setEndWithChildren(n.series, timePointYear(1500), true, getCalendar('gregorian')) },
      history('a', [{ year: 1000, features: [named(a.feature, '北州')], vertices: a.vertices }]),
      history('M', [{ year: 1000, end: 1400, features: [named(aggregate('M'), '南国')], vertices: [] }]),
      history('b', [{ year: 1000, features: [named(b.feature, '南州')], vertices: b.vertices }]),
    ] }),
    baseMapImage: new Uint8Array(),
  }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await enterEditMode(page);
    await jumpToYear(page, 1300);
    await page.getByTestId('sidebar-tab-list').click();
    for (const id of ['N', 'M']) await page.getByTestId(`ledger-mark-${id}`).click();
    await page.getByTestId('tool-edit.merge').click();
    await page.getByTestId('merge-confirm').click();
    await expect(page.getByTestId('merge-end-children')).toContainText('北州');
    await expect(page.getByTestId('merge-end-children-keep')).toBeChecked();
    await page.getByTestId('merge-end-children-together').click();
    await page.getByTestId('merge-options-confirm').click();
    await expect(page.getByTestId('app-can-undo')).toHaveText('1');
    await jumpToYear(page, 1500);
    await expect(page.getByTestId('feature-list-item-b')).toHaveCount(1);
    await expect(page.getByTestId('feature-list-item-a')).toHaveCount(0);
  } finally {
    await app.close();
  }
});
