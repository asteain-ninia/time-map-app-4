import { expect, test } from '@playwright/test';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { commitOneFace, committedVertices, enterEditMode, jumpToYear, launchApp, projectStats } from './helpers';

test('B423: 全年削除で確定できる穴の下書きが失われる前に聞く', async () => {
  const { app, page } = await launchApp();
  page.setDefaultTimeout(5000);
  try {
    await jumpToYear(page, 1500);
    const { faceId, cx, cy } = await commitOneFace(page);
    await enterEditMode(page);
    await page.getByTestId('tool-edit.drill').click();
    await page.mouse.click(cx, cy);
    for (const [dx, dy] of [[-40, -40], [40, -40], [0, 40]] as const) await page.mouse.click(cx + dx, cy + dy);
    await expect(page.getByTestId('drill-vertex-count')).toHaveText('3');
    await expect(page.getByTestId('drill-confirm')).toBeEnabled();
    await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);

    await page.getByTestId('sidebar-tab-properties').click();
    const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
    await name.fill('未確定の名前');
    const before = await projectStats(page);
    const beforeVertices = await committedVertices(page, faceId);
    const openDelete = async () => {
      await page.getByTestId('menu-edit').click();
      await page.getByTestId('menu-items-edit').locator('[data-command="edit.delete"]').click();
      await expect(page.getByTestId('delete-impact')).toBeVisible({ timeout: 3500 });
    };
    await openDelete();
    await page.getByTestId('delete-impact-cancel').click();
    expect(await projectStats(page)).toEqual(before);
    expect(await committedVertices(page, faceId)).toEqual(beforeVertices);
    await expect(name).toHaveValue('未確定の名前');
    await expect(page.getByTestId('drill-vertex-count')).toHaveText('3');

    await openDelete();
    await page.getByTestId('delete-impact-confirm').click();
    const tool = page.getByTestId('drill-draft-discard-confirm');
    const property = page.getByTestId('draft-discard-confirm');
    const count = page.getByTestId('drill-vertex-count');
    const unchanged = async () => {
      expect(await projectStats(page)).toEqual(before);
      expect(await committedVertices(page, faceId)).toEqual(beforeVertices);
      await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);
      await expect(name).toHaveValue('未確定の名前');
      await expect(count).toHaveText('3');
    };
    await expect(tool).toBeVisible();
    await expect(property).toHaveCount(0);
    await page.getByTestId('drill-draft-discard-no').click();
    await expect(tool).toHaveCount(0);
    await unchanged();

    await openDelete();
    await page.getByTestId('delete-impact-confirm').click();
    await page.getByTestId('drill-draft-discard-yes').click();
    await expect(property).toBeVisible();
    await expect(tool).toHaveCount(0);
    await unchanged();
    await page.getByTestId('draft-discard-keep').click();
    await expect(property).toHaveCount(0);
    await unchanged();

    await openDelete();
    await page.getByTestId('delete-impact-confirm').click();
    await page.getByTestId('drill-draft-discard-yes').click();
    await page.getByTestId('draft-discard-drop').click();
    await expect(property).toHaveCount(0);
    await expect.poll(() => committedVertices(page, faceId)).toEqual(new Map());
    await expect(count).not.toHaveText('3');
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect.poll(() => committedVertices(page, faceId)).toEqual(beforeVertices);
  } finally {
    await app.close();
  }
});
