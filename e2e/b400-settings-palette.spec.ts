import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { STYLE_STRINGS } from '../src/ui/property/style-section';
import { PROJECT_FIELD_STRINGS, SETTINGS_STRINGS } from '../src/ui/settings/strings';
import { enterEditMode, jumpToYear, launchApp, loadProject, worldToClient } from './helpers';

for (const route of ['exact', 'middle', 'pending'] as const) test(`B400: パレット保存と素性の打ちかけ (${route})`, async () => {
  const at = route === 'middle' ? 1150 : 1000;
  const face = leafTile('b', -20, -20, 40, 40);
  const path = test.info().outputPath('palette.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({ ...buildEmptyProject(), histories: [
      history('b', [{ year: 1000, features: [face.feature], vertices: face.vertices }]),
    ] }),
    baseMapImage: new Uint8Array(),
  }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, at);
    await enterEditMode(page);
    await page.getByTestId('tool-edit.select').click();
    const center = await worldToClient(page, { lon: 0, lat: 0 });
    await page.mouse.click(center.x, center.y);
    await expect(page.getByTestId('app-active-feature')).toHaveText('b');
    await page.getByTestId('sidebar-tab-properties').click();
    const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
    const fill = page.getByLabel(STYLE_STRINGS.fillColorLabel, { exact: true });
    await expect(fill).toHaveValue('#102030');
    await expect(fill).toBeDisabled();
    if (route === 'pending') {
      await page.getByTestId('tool-edit.knife').click();
      await page.mouse.click(center.x, center.y);
      const point = await worldToClient(page, { lon: -14, lat: -10 });
      await page.mouse.click(point.x, point.y);
      await expect(page.getByTestId('knife-point-count')).toHaveText('1');
    }
    await name.fill('編集中');
    const openSettings = async () => {
      await page.getByTestId('menu-tools').click();
      await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
    };
    const settings = page.getByTestId('settings-dialog');
    if (route === 'pending') {
      const draftBoard = page.getByTestId('draft-discard-confirm');
      const points = page.getByTestId('knife-point-count');
      await page.getByTestId('menu-edit').click();
      await page.getByTestId('menu-items-edit').locator('[data-command="edit.deselect"]').click();
      await expect(draftBoard).toBeVisible();
      await openSettings();
      await expect(settings).toBeVisible();
      await page.getByTestId('settings-tab-project').click();
      await page.getByTestId('settings-palette-add').click();
      await page.getByTestId('settings-save').click();
      await expect(page.getByTestId('settings-property-consent-notice')).toHaveText(
        SETTINGS_STRINGS.finishPropertyConfirmationBeforePaletteSave,
      );
      await expect(settings).toBeVisible();
      await expect(page.getByTestId('settings-palette-remove-0')).toBeVisible();
      await expect(page.getByTestId('settings-property-consent')).toHaveCount(0);
      await expect(page.getByTestId('app-can-undo')).toHaveText('0');
      await expect(fill).toHaveValue('#102030');
      await page.getByTestId('settings-cancel').click();
      await expect(draftBoard).toBeVisible();
      await expect(name).toHaveValue('編集中');
      await expect(points).toHaveText('1');
      await page.getByTestId('draft-discard-keep').click();
      await expect(draftBoard).toHaveCount(0);
      await expect(name).toHaveValue('編集中');
      await expect(points).toHaveText('1');
      await expect(settings).toHaveCount(0);
      await openSettings();
      await expect(settings).toBeVisible();
      // Escape belongs only to the opened Settings, not to the pending map drawing.
      await page.keyboard.press('Escape');
      await expect(settings).toHaveCount(0);
      await expect(draftBoard).toHaveCount(0);
      await expect(points).toHaveText('1');
      await openSettings();
      await page.getByTestId('settings-tab-project').click();
      await page.getByLabel(PROJECT_FIELD_STRINGS.projectName, { exact: true }).fill('配色はそのまま');
      await page.getByTestId('settings-save').click();
      await expect(settings).toHaveCount(0);
      await expect(name).toHaveValue('編集中');
      await expect(fill).toHaveValue('#102030');
      await expect(points).toHaveText('1');
      await expect(page.getByTestId('app-can-undo')).toHaveText('1');
      return;
    }
    await openSettings();
    await page.getByTestId('settings-tab-project').click();
    await page.getByTestId('settings-palette-add').click();
    await expect(name).toHaveValue('編集中');
    const save = page.getByTestId('settings-save');
    await save.click();
    const consent = page.getByTestId('settings-property-consent');
    const undo = page.getByTestId('app-can-undo');
    if (at === 1150) {
      await expect(settings).toHaveCount(0);
      await expect(consent).toHaveCount(0);
      await expect(page.getByTestId('draft-discard-confirm')).toBeVisible();
      await expect(name).toHaveValue('編集中');
      await expect(undo).toHaveText('1');
      return;
    }
    const keep = page.getByTestId('settings-property-keep');
    await expect(keep).toBeFocused();
    await expect(undo).toHaveText('0');
    await expect(fill).toHaveValue('#102030');
    await expect(name).toHaveValue('編集中');
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('settings-cancel')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(keep).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(consent).toHaveCount(0);
    await expect(settings).toBeVisible();
    await expect(save).toBeFocused();
    await expect(page.getByTestId('settings-palette-remove-0')).toBeVisible();
    await expect(name).toHaveValue('編集中');
    await expect(undo).toHaveText('0');
    await save.click();
    await page.getByTestId('settings-property-discard').click();
    await expect(settings).toHaveCount(0);
    await expect(name).toHaveValue('leaf-b');
    await expect(fill).toHaveValue('#000000');
    await expect(undo).toHaveText('1');
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect(fill).toHaveValue('#102030');
    await expect(undo).toHaveText('0');
  } finally {
    await app.close();
  }
});
