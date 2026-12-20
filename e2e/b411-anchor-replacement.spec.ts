import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';

import { fid } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/serialize';
import { buildTmap } from '../src/shell/io/tmap';
import { b411Project } from '../src/ui/fixtures-anchor-replacement';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { enterEditMode, jumpToYear, launchApp, loadProject, projectStats } from './helpers';

test('B411: 置き換える記録を先に見せ、承認で一手だけ変える', async () => {
  const root = b411Project();
  const entries = root.histories.find((h) => h.featureId === fid('B'))!.series.entries;
  const source = entries.find((e) => e.start.year === 1500)!.anchor.id;
  const destination = entries.find((e) => e.start.year === 2500)!.anchor.id;
  const path = test.info().outputPath('b411.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({ manifest: serialize(root), baseMapImage: new Uint8Array() }));

  const { app, page } = await launchApp();
  page.setDefaultTimeout(5000);
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await enterEditMode(page);
    await jumpToYear(page, 1600);
    await page.getByTestId('feature-list-item-B').click();
    await page.getByTestId('sidebar-tab-properties').click();
    await page.getByTestId('anchor-section-summary').click();
    await page.getByTestId(`anchor-interval-summary-${source}`).click();
    const year = page.getByTestId(`anchor-interval-start-${source}-year`);
    const submit = page.getByTestId(`anchor-interval-start-${source}-confirm`);
    const before = await projectStats(page);
    await year.fill('2500');
    await submit.click();
    const board = page.getByTestId('anchor-replace-impact');
    await expect(board).toHaveAttribute('role', 'alertdialog', { timeout: 3500 });
    await expect(board).toContainText(PROPERTY_STRINGS.anchorReplaceMoving);
    await expect(board).toContainText(PROPERTY_STRINGS.anchorReplaceReplaced);
    await expect(board).toContainText('1500年');
    await expect(board).toContainText('2500年');
    await expect(board).toContainText('leaf-E');
    await page.keyboard.press('Escape');
    await expect(board).toHaveCount(0);
    await expect(year).toHaveValue('2500');
    await expect(page.getByTestId(`anchor-row-${destination}`)).toHaveCount(1);
    expect(await projectStats(page)).toEqual(before);
    await expect(page.getByTestId('app-can-undo')).toHaveText('0');

    await submit.click();
    await page.getByTestId('anchor-replace-impact-confirm').click();
    await expect(board).toHaveCount(0);
    await expect(page.getByTestId(`anchor-row-${destination}`)).toHaveCount(0);
    await expect(page.getByTestId('app-can-undo')).toHaveText('1');
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect(page.getByTestId(`anchor-row-${destination}`)).toHaveCount(1);
    await expect(page.getByTestId(`anchor-row-${source}`)).toContainText('1500年');
    await expect(page.getByTestId('app-can-undo')).toHaveText('0');
    expect(await projectStats(page)).toEqual(before);
  } finally {
    await app.close();
  }
});
