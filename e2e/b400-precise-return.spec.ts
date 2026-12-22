import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';
import { PROJECT_FIELD_STRINGS, SETTINGS_STRINGS } from '../src/ui/settings/strings';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { enterEditMode, jumpToYear, launchApp, loadProject, worldToClient } from './helpers';

test('B400: 月の戻り先を保ったまま範囲だけ広げ直せる', async () => {
    const face = leafTile('b', -20, -20, 40, 40);
    const path = test.info().outputPath('time-during-deselect.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({
      manifest: serialize({
        ...buildEmptyProject(),
        histories: [history('b', [{ year: 1150, features: [face.feature], vertices: face.vertices }])],
      }),
      baseMapImage: new Uint8Array(),
    }));
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1150);
      await enterEditMode(page);
      await page.getByTestId('tool-edit.knife').click();
      const clickMap = async (lon: number, lat: number) => {
        const point = await worldToClient(page, { lon, lat });
        await page.mouse.click(point.x, point.y);
      };
      await clickMap(0, 0);
      await clickMap(-14, -10);
      const count = page.getByTestId('knife-point-count');
      const points = 1;
      await expect(count).toHaveText(String(points));
      const selected = page.getByTestId('app-active-feature');
      await expect(selected).toHaveText('b');
      await page.getByTestId('sidebar-tab-properties').click();
      const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
      await name.fill('編集中の名');
      await expect(name).toHaveValue('編集中の名');
      const jumpMonth = async (month: number) => {
        if (!await page.getByTestId('rail-ymd-panel').isVisible()) await page.getByTestId('rail-ymd-button').click();
        const field = page.getByLabel(RAIL_STRINGS.jumpFieldMonthLabel(RAIL_STRINGS.jumpFieldTitle), { exact: true });
        if (await field.isDisabled()) await page.getByLabel(RAIL_STRINGS.jumpFieldMonthUnsetLabel(RAIL_STRINGS.jumpFieldTitle), { exact: true }).click();
        await field.fill(String(month));
        await page.getByTestId('rail-jump').click();
        await expect(page.getByTestId('timeline-current')).toHaveText(`1150年${month}月`);
      };
      {
        await jumpMonth(6);
        if (await page.getByTestId('knife-confirm-cut').count() === 0) await clickMap(0, 0);
        await clickMap(-14, -10);
        await expect(count).toHaveText('1');
      }

      const timeline = page.getByTestId('timeline-current');
      const prompt = page.getByTestId('draft-discard-confirm');
      const keep = page.getByTestId('draft-discard-keep');
      const settings = page.getByTestId('settings-dialog');
      const openSettings = async () => {
        await page.getByTestId('menu-tools').click();
        await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
      };
      await page.getByTestId('menu-edit').click();
      await page.getByTestId('menu-items-edit').locator('[data-command="edit.deselect"]').click();
      await expect(prompt).toBeVisible();
      await expect(timeline).toHaveText('1150年6月');
      await jumpToYear(page, 1200);
      await expect(timeline).toHaveText('1200年');
      await expect(prompt).toBeVisible();
      await openSettings();
      await expect(settings).toBeVisible();
      await page.getByTestId('settings-tab-project').click();
      await page.getByLabel(PROJECT_FIELD_STRINGS.timelineMaxYear, { exact: true }).fill('1150');
      await page.getByTestId('settings-save').click();
      await expect(settings).toHaveCount(0);
      await expect(timeline).toHaveText('1150年');
      await expect(prompt).toBeVisible();
      await expect(keep).toBeDisabled();
      await expect(page.getByTestId('draft-discard-keep-reason')).toContainText(PROPERTY_STRINGS.draftDiscardKeepOutsideTimeline);
      await openSettings();
      await expect(settings).toBeVisible();
      await page.getByTestId('settings-tab-project').click();
      const max = page.getByLabel(PROJECT_FIELD_STRINGS.timelineMaxYear, { exact: true });
      const undoBefore = await page.getByTestId('app-can-undo').textContent();
      await expect(max).toHaveValue('1150');
      await page.getByTestId('settings-palette-add').click();
      await page.getByTestId('settings-save').click();
      await expect(page.getByTestId('settings-property-consent-notice')).toHaveText(
        SETTINGS_STRINGS.finishPropertyConfirmationBeforePaletteSave,
      );
      await expect(max).toHaveValue('1150');
      await expect(page.getByTestId('settings-palette-remove-0')).toBeVisible();
      await expect(page.getByTestId('app-can-undo')).toHaveText(undoBefore!);
      await expect(keep).toBeDisabled();
      await expect(name).toHaveValue('編集中の名');
      await max.fill('1200');
      await page.getByTestId('settings-save').click();
      await expect(page.getByTestId('settings-property-consent-notice')).toHaveText(
        SETTINGS_STRINGS.finishPropertyConfirmationBeforePaletteSave,
      );
      await expect(settings).toBeVisible();
      await expect(prompt).toBeVisible();
      await expect(keep).toBeDisabled();
      await expect(name).toHaveValue('編集中の名');
      await page.getByTestId('settings-palette-remove-0').click();
      await page.getByTestId('settings-save').click();
      await expect(settings).toHaveCount(0);
      await expect(keep).toBeEnabled();
      await keep.click();
      await expect(prompt).toHaveCount(0);
      await expect(timeline).toHaveText('1150年6月');
      await expect(name).toHaveValue('編集中の名');
    } finally {
      await app.close();
    }
});
