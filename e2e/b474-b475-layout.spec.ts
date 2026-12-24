// B474/B475: 実際の所属変更と右欄の入力破棄の確認を開き、長い名前でも枠から出ないか測る。
// jsdom は寸法を測れないので、CSS の契約検査とは独立して実窓の寸法を固定する。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Locator } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';

import { enterEditMode, jumpToYear, launchApp, loadProject, requestYear } from './helpers';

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
    expect(shortWidth).toBeLessThanOrEqual(440);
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

for (const [id, name] of [['a', '国a'], ['b', longName]] as const) {
  test(`B475: 右欄の確認の2ボタンが欄内に収まる（${id}）`, async () => {
    const path = writeProject();
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1200);
      await enterEditMode(page);
      await page.getByTestId(`feature-list-item-${id}`).click();
      await page.getByTestId('sidebar-tab-properties').click();
      const input = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
      await expect(input).toHaveValue(name);
      await input.fill('未確定の名前');
      await requestYear(page, 1300);
      const confirm = page.getByTestId('draft-discard-confirm');
      await expect(confirm).toBeVisible();
      await expect(confirm).toContainText(name);
      const row = confirm.locator('.property-panel__draft-confirm-buttons');
      const keep = page.getByTestId('draft-discard-keep');
      const drop = page.getByTestId('draft-discard-drop');
      await expect(keep).toHaveText(PROPERTY_STRINGS.draftDiscardKeep);
      await expect(drop).toHaveText(PROPERTY_STRINGS.draftDiscardDrop);
      // 280px は本番の既定値。220px は元の欄幅に縮めた対照（テスト内だけの上書き）。
      for (const width of [280, 220]) {
        await page.locator('.app-shell').evaluate((element, value) => {
          (element as HTMLElement).style.setProperty('--shell-sidebar-w', `${String(value)}px`);
        }, width);
        await expect.poll(() => page.locator('.app-shell__sidebar').evaluate((element) => element.getBoundingClientRect().width)).toBe(width);
        expect(await horizontalOverflow(confirm)).toBeLessThanOrEqual(1);
        expect(await horizontalOverflow(row)).toBeLessThanOrEqual(1);
        const bounds = await row.boundingBox();
        if (bounds === null) throw new Error('確認ボタン列がない');
        for (const button of [keep, drop]) {
          const box = await button.boundingBox();
          if (box === null) throw new Error('確認ボタンがない');
          expect(box.x).toBeGreaterThanOrEqual(bounds.x - 1);
          expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
          expect(await horizontalOverflow(button)).toBeLessThanOrEqual(1);
        }
      }
      await page.locator('.app-shell').evaluate((element) => {
        (element as HTMLElement).style.removeProperty('--shell-sidebar-w');
      });
      await keep.click();
      await expect(confirm).toHaveCount(0);
      await expect(input).toHaveValue('未確定の名前');
    } finally {
      await app.close();
    }
  });
}
