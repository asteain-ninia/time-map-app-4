import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test, expect } from '@playwright/test';
import { aggregate, anchorOf, fid, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { timePointYear } from '../src/domain/time/time-point';
import { buildTmap } from '../src/shell/io/tmap';
import { REPAIR_STRINGS } from '../src/ui/file-ops/strings';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { formatYear } from '../src/ui/timeline/time-display';
import { clickClearOfStickyBars, enterEditMode, jumpToYear, launchAppWithProject, projectStats } from './helpers';

test('読み込み時に独立した下位領域の名前を、後ろの本人の錨にだけ引き継ぐ', async () => {
  // B58 より前の置き方: 下位領域二つの記録が親の錨に入っている。実データではなく合成の入力。
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 10, 0, 10, 10, 'P');
  const path = test.info().outputPath('children-in-parent.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: [{
        featureId: fid('P'),
        series: { entries: [{
          anchor: anchorOf('P-0', [a.feature, b.feature, aggregate('P', ['a', 'b'])], [...a.vertices, ...b.vertices]),
          start: timePointYear(0),
          end: null,
        }] },
      }],
    }),
    baseMapImage: new Uint8Array(),
  }));

  const { app, page } = await launchAppWithProject(path);
  try {
    await expect(page.getByTestId('statusbar-result')).toContainText(REPAIR_STRINGS.movedToOwnSeries(2));
    await enterEditMode(page);
    const panel = page.getByTestId('sidebar-tab-properties');
    const basic = page.getByTestId('basic-info');
    const name = basic.getByLabel(PROPERTY_STRINGS.nameLabel);
    const kind = basic.getByLabel(PROPERTY_STRINGS.kindLabelLabel);
    const save = page.getByTestId('save-button');
    const rows = page.locator('[data-testid^="anchor-row-"]');
    const select = async (id: string): Promise<void> => {
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('list-mode-current').click();
      await page.getByTestId('list-shape-flat').click();
      await page.getByTestId(`feature-list-item-${id}`).click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(id);
      await panel.click();
    };
    const at = async (year: number): Promise<void> => {
      await jumpToYear(page, year);
      await panel.click();
    };
    const sentinels = [[2000, '前の種別'], [3000, '後の種別']] as const;

    await at(0);
    await select('a');
    await expect(name).toHaveValue('leaf-a');
    await expect(rows).toHaveCount(1);
    const originalKind = await kind.inputValue();
    const before = await projectStats(page);

    const laterRows: string[] = [];
    for (const [year, value] of sentinels) {
      await at(year);
      await expect(name).toHaveValue('leaf-a');
      await kind.fill(value);
      await expect(save).toContainText(`${year}年に錨を作成して保存`);
      await clickClearOfStickyBars(save);
      const ownRow = rows.filter({ hasText: formatYear(year) });
      await expect(ownRow).toHaveCount(1);
      laterRows.push((await ownRow.getAttribute('data-testid'))!);
    }
    await expect(rows).toHaveCount(3);
    expect(new Set(laterRows).size).toBe(2);
    expect((await projectStats(page)).anchorCount).toBe(before.anchorCount + 2);
    for (const [year, value] of sentinels) {
      await at(year);
      await expect(name).toHaveValue('leaf-a');
      await expect(kind).toHaveValue(value);
    }

    await at(1000);
    await expect(name).toHaveValue('leaf-a');
    await name.fill('改名した下位領域');
    await expect(save).toContainText('1000年に錨を作成して保存');
    await expect(save).toContainText('2000年');
    await expect(save).toContainText('3000年');
    await clickClearOfStickyBars(save);
    await expect(rows).toHaveCount(4);
    for (const id of laterRows) await expect(page.getByTestId(id)).toHaveCount(1);
    expect((await projectStats(page)).anchorCount).toBe(before.anchorCount + 3);

    await at(0);
    await expect(name).toHaveValue('leaf-a');
    await expect(kind).toHaveValue(originalKind);
    for (const [year, value] of [[1000, originalKind], ...sentinels] as const) {
      await at(year);
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      await expect(name).toHaveValue('改名した下位領域');
      await expect(kind).toHaveValue(value);
    }
    await select('b');
    for (const year of [1000, 2000, 3000]) {
      await at(year);
      await expect(name).toHaveValue('leaf-b');
      await expect(rows).toHaveCount(1);
    }
  } finally {
    await app.close();
  }
});
