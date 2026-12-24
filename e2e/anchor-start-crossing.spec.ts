import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/serialize';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS, PROPERTY_TEXT } from '../src/ui/property/messages';
import { enterEditMode, jumpToYear, launchApp, loadProject, projectStats } from './helpers';

test('FR-58: 開始年はほかの歴史の錨をまたげず、同じ年にも動かせない。間の年へは一手で動かせる', async () => {
  const b = leafTile('B', 0, 0, 10, 10);
  const project = { ...buildEmptyProject(), histories: [
    history('B', [1000, 1500, 2500].map((year) => ({ year, features: [b.feature], vertices: b.vertices }))),
  ] };
  const [older, moving, newer] = project.histories[0]!.series.entries.map((e) => String(e.anchor.id));
  const path = test.info().outputPath('anchor-start-crossing.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({ manifest: serialize(project), baseMapImage: new Uint8Array() }));

  const { app, page } = await launchApp();
  page.setDefaultTimeout(5000);
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await enterEditMode(page);
    await jumpToYear(page, 1600);
    await page.getByTestId('feature-list-item-B').click();
    await page.getByTestId('sidebar-tab-properties').click();
    await page.getByTestId('anchor-section-summary').click();
    await page.getByTestId(`anchor-interval-summary-${moving!}`).click();
    const year = page.getByTestId(`anchor-interval-start-${moving!}-year`);
    const submit = page.getByTestId('save-button');
    const message = page.getByTestId('save-message');
    const name = page.getByLabel(PROPERTY_STRINGS.nameLabel, { exact: true });
    const oldName = await name.inputValue();
    await name.fill('改名した面');
    const before = await projectStats(page);

    for (const [to, reason] of [
      ['2500', PROPERTY_TEXT.intervalStartCrossesNewer('2500年')],
      ['3000', PROPERTY_TEXT.intervalStartCrossesNewer('2500年')],
      ['1000', PROPERTY_TEXT.intervalStartCrossesOlder('1000年')],
      ['500', PROPERTY_TEXT.intervalStartCrossesOlder('1000年')],
    ] as const) {
      await year.fill(to);
      await submit.click();
      await expect(message).toContainText(`${PROPERTY_STRINGS.intervalEditFailedPrefix}${reason}`);
      await expect(year).toHaveValue(to);
      await expect(name).toHaveValue('改名した面');
      expect(await projectStats(page)).toEqual(before);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
    }

    // 名前と開始年を一緒に直しても、取り消しは 1 回。
    await year.fill('1200');
    await submit.click();
    await expect(page.getByTestId(`anchor-row-${moving!}`)).toContainText('1200年');
    await expect(page.getByTestId('app-can-undo')).toHaveText('1');
    for (const id of [older!, newer!]) await expect(page.getByTestId(`anchor-row-${id}`)).toHaveCount(1);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect(page.getByTestId(`anchor-row-${moving!}`)).toContainText('1500年');
    await expect(page.getByTestId('app-can-undo')).toHaveText('0');
    await expect(name).toHaveValue(oldName);
    expect(await projectStats(page)).toEqual(before);
  } finally {
    await app.close();
  }
});
