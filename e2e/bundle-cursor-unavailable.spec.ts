// 作業リストの行き先がないとき、一覧と右欄のEnterが不在のIDを選び直さない。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { buildTmap } from '../src/shell/io/tmap';
import { BUNDLE_STRINGS, LEDGER_STRINGS } from '../src/ui/discovery/strings';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { enterEditMode, jumpToYear, launchApp, loadProject } from './helpers';

function fixture(): string {
  const histories = Object.entries({ a: '仮A', b: '仮B', x: 'その他' }).map(([id, name], i) => {
    const tile = leafTile(id, i * 20, 0, 8, 8);
    const feature = { ...tile.feature, attributes: { ...tile.feature.attributes, name } };
    return history(id, [{ year: 1000, end: id === 'x' ? 1800 : 1400, features: [feature], vertices: tile.vertices }]);
  });
  const path = test.info().outputPath('bundle.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

async function makeBundle(page: Page, expression: string, count: number): Promise<void> {
  expect(await loadProject(page, fixture())).toBe('loaded');
  await jumpToYear(page, 1100);
  await enterEditMode(page);
  await page.getByTestId('list-shape-flat').click();
  await page.getByTestId('bundle-expression').fill(expression);
  await page.getByTestId('bundle-make').click();
  await expect(page.getByTestId('app-active-feature')).toHaveText('a');
  await expect(page.getByTestId('bundle-position')).toHaveText(`1 / ${count}`);
}

async function readCamera(page: Page): Promise<(string | null)[]> {
  return page.getByTestId('map-input-layer').evaluate(el =>
    ['data-zoom', 'data-pan-x', 'data-pan-y'].map(name => el.getAttribute(name)));
}

test('全削除した1件の作業リスト：前へ・次へは選択がない状態を保つ', async () => {
  const { app, page } = await launchApp();
  try {
    await makeBundle(page, '^仮A$', 1);
    await page.getByTestId('ledger-scroller').focus();
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('delete-impact')).toBeVisible();
    await page.getByTestId('delete-impact-confirm').click();
    await expect(page.getByTestId('app-active-feature')).toHaveText('');
    await expect(page.getByTestId('ledger-row-a')).toHaveCount(0);
    const camera = await readCamera(page);
    for (const dir of ['prev', 'next']) {
      await page.getByTestId(`bundle-${dir}`).click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('');
      await expect(page.getByTestId('bundle-position')).toHaveText('1 / 1');
      await expect(page.getByTestId('property-title-name')).toHaveCount(0);
      await expect(page.getByTestId('ledger-footer')).toContainText(
        dir === 'next' ? LEDGER_STRINGS.bundleRestAbsent(1) : BUNDLE_STRINGS.unavailableMembers(1));
      expect(await readCamera(page)).toEqual(camera);
    }
  } finally {
    await app.close();
  }
});

test('全員一時不在：別地物の選択・視点と右欄Enterの保存を保つ', async () => {
  const { app, page } = await launchApp();
  try {
    await makeBundle(page, '^仮', 2);
    await jumpToYear(page, 1500);
    await page.getByTestId('feature-list-item-x').click();
    await expect(page.getByTestId('app-active-feature')).toHaveText('x');
    await page.getByTestId('bundle-only-unfinished').check();
    const camera = await readCamera(page);
    expect(camera.every(value => value !== null)).toBe(true);
    for (const dir of ['prev', 'next']) {
      await page.getByTestId(`bundle-${dir}`).click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('x');
      await expect(page.getByTestId('property-title-name')).toHaveText('その他');
      await expect(page.getByTestId('bundle-position')).toHaveText('1 / 2');
      await expect(page.getByTestId('unified-list-count')).toHaveText('0 / 2件');
      await expect(page.getByTestId('ledger-footer')).toContainText(
        dir === 'next' ? LEDGER_STRINGS.bundleRestAbsent(2) : BUNDLE_STRINGS.unavailableMembers(2));
      expect(await readCamera(page)).toEqual(camera);
    }
    const name = page.getByRole('textbox', { name: PROPERTY_STRINGS.nameLabel });
    await name.fill('その他改');
    await name.press('Enter');
    await expect(page.getByTestId('property-title-name')).toHaveText('その他改');
    await expect(page.getByTestId('app-active-feature')).toHaveText('x');
    await expect(page.getByTestId('property-absent-year')).toHaveCount(0);
    await expect(page.getByTestId('bundle-position')).toHaveText('1 / 2');
    await expect(page.getByTestId('unified-list-count')).toHaveText('0 / 2件');
    expect(await readCamera(page)).toEqual(camera);
    // 絞り込みを戻して保存した名前を一覧からも確かめる。
    await page.getByTestId('bundle-only-unfinished').uncheck();
    await expect(page.getByTestId('feature-list-item-x')).toContainText('その他改');
  } finally {
    await app.close();
  }
});
