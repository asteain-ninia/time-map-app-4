// B474: 実際の所属変更の画面を開き、長い名前でも枠からはみ出ないか測る。jsdom は寸法を
// 測れないため、CSS の契約検査とは独立して実際のウィンドウでの寸法を確認する。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Locator } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';

import { enterEditMode, jumpToYear, launchApp, loadProject } from './helpers';

const longName = 'VeryLongUnbrokenFeatureName'.repeat(20);

function writeProject(): string {
  const path = test.info().outputPath('long-names.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  const histories = ['a', 'b', 'c'].map((id, index) => {
    const face = leafTile(id, -60 + index * 40, -20, 20, 20);
    const feature = { ...face.feature, attributes: { ...face.feature.attributes, name: id === 'b' ? longName : `国${id}` } };
    return history(id, [{ year: 1000, features: [feature], vertices: face.vertices }]);
  });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

async function horizontalOverflow(locator: Locator): Promise<number> {
  return locator.evaluate((element) => element.scrollWidth - element.clientWidth);
}

test('B474: 短い名前と長い名前で所属変更の画面の幅は変わらず、長い名前も全文を読める', async () => {
  const path = writeProject();
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1200);
    await enterEditMode(page);
    await page.getByTestId('feature-list-item-a').click();
    await page.getByTestId('sidebar-tab-properties').click();
    await page.getByTestId('parent-pick').click();
    const dialog = page.getByTestId('reparent-options-dialog');
    await expect(dialog).toBeVisible();
    await page.getByTestId('reparent-parent-existing').click();
    await page.getByTestId('reparent-parent-existing-pick-item-c').click();
    const shortWidth = await dialog.evaluate((element) => element.getBoundingClientRect().width);
    await page.getByTestId('reparent-parent-existing-pick-item-b').click();
    const label = page.getByTestId('reparent-parent-existing-pick-item-b').locator('.parent-tree__name');
    await expect(label).toHaveText(longName);
    await expect(label).toHaveAttribute('title', longName);
    await expect(page.getByTestId('reparent-preview')).toContainText(longName);
    expect(await dialog.evaluate((element) => element.getBoundingClientRect().width)).toBe(shortWidth);
    // 中身の幅 440px と左右の余白 16px ずつ（`shell.css` の `--dialog-w`・`--dialog-pad`）。
    expect(shortWidth).toBeLessThanOrEqual(472);
    for (const size of [{ width: 1280, height: 800 }, { width: 800, height: 600 }]) {
      await app.evaluate(({ BrowserWindow }, value) => BrowserWindow.getAllWindows()[0]?.setContentSize(value.width, value.height), size);
      await expect.poll(() => page.evaluate((value) => Math.abs(window.innerWidth - value.width), size)).toBeLessThanOrEqual(1);
      expect(await horizontalOverflow(dialog)).toBeLessThanOrEqual(1);
      for (const section of await dialog.locator('fieldset').all()) {
        expect(await horizontalOverflow(section)).toBeLessThanOrEqual(1);
      }
      await expect(page.getByTestId('reparent-options-cancel')).toBeVisible();
    }
    await page.getByTestId('reparent-options-cancel').click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await app.close();
  }
});
