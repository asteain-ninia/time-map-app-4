import { expect, test } from '@playwright/test';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { RESULT_STRINGS } from '../src/ui/shell/command-result';
import { APP_STRINGS } from '../src/ui/shell/strings';
import { armAddAreaTool, addInputLayerBox, commitSquareFace, committedVertices, DEFAULT_FACE_HALF, drawFace, enterEditMode, jumpToYear, launchApp, projectStats, squareCorners } from './helpers';

test('B423: 全年削除で確定できる穴の下書きが失われる前に聞く', async () => {
  const { app, page } = await launchApp();
  page.setDefaultTimeout(5000);
  try {
    await jumpToYear(page, 1500);
    const committedName = '削除する面';
    await armAddAreaTool(page);
    const box = await addInputLayerBox(page);
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const faceId = await drawFace(page, squareCorners(cx, cy, DEFAULT_FACE_HALF), { name: committedName });
    await enterEditMode(page);
    await page.getByTestId('tool-edit.drill').click();
    await page.mouse.click(cx, cy);
    for (const [dx, dy] of [[-40, -40], [40, -40], [0, 40]] as const) await page.mouse.click(cx + dx, cy + dy);
    await expect(page.getByTestId('drill-vertex-count')).toHaveText('3');
    await expect(page.getByTestId('drill-confirm')).toBeEnabled();
    await expect(page.getByTestId('app-active-feature')).toHaveText(faceId);

    await page.getByTestId('sidebar-tab-properties').click();
    const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
    await expect(name).toHaveValue(committedName);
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
    const result = page.getByTestId('statusbar-result');
    await expect.soft(result).toHaveText(RESULT_STRINGS.deleted(committedName) + '×', { timeout: 2000 });
    await expect.soft(result).toHaveAttribute('data-tone', 'success', { timeout: 2000 });
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+z');
    await expect.poll(() => committedVertices(page, faceId)).toEqual(beforeVertices);

    // 同じ面をもう一度掴んで、今度は年を動かして手放す。普通の知らせは出る。
    await page.mouse.click(cx, cy);
    await expect(page.getByTestId('option-bar-target')).toContainText(committedName);
    await jumpToYear(page, 1000);
    await expect(result).toContainText(APP_STRINGS.toolTargetGoneByTime);
    await expect(result).not.toContainText(RESULT_STRINGS.deleted(committedName));
  } finally {
    await app.close();
  }
});

test('B423: 先の素性確認が開いているときは全年削除を理由付きで断る', async () => {
  const { app, page } = await launchApp();
  try {
    await jumpToYear(page, 1500);
    await armAddAreaTool(page);
    const box = await addInputLayerBox(page);
    const cx = Math.round(box.x + box.width / 2);
    const cy = Math.round(box.y + box.height / 2);
    const a = await commitSquareFace(page, cx - 145, cy, 65, { name: '甲' });
    const b = await commitSquareFace(page, cx + 145, cy, 65, { name: '乙' });
    await enterEditMode(page);
    await page.getByTestId('sidebar-tab-list').click();
    for (const id of [a, b]) await page.getByTestId(`ledger-mark-${id}`).check();

    await page.getByTestId('tool-edit.drill').click();
    await page.mouse.click(cx - 145, cy);
    for (const [dx, dy] of [[-20, -20], [20, -20], [0, 20]] as const) {
      await page.mouse.click(cx - 145 + dx, cy + dy);
    }
    const count = page.getByTestId('drill-vertex-count');
    await expect(count).toHaveText('3');
    await expect(page.getByTestId('drill-confirm')).toBeEnabled();
    await expect(page.getByTestId('app-active-feature')).toHaveText(a);
    await page.getByTestId('sidebar-tab-properties').click();
    const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
    await name.fill('未確定の名前');
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId(`feature-list-item-${a}`).click({ button: 'right' });
    await page.locator('[data-item-kind="bulkKindLabel"]').click();
    await page.getByTestId('bulk-kind-input').fill('州');
    await page.getByTestId('bulk-kind-confirm').click();
    const property = page.getByTestId('draft-discard-confirm');
    await expect(property).toBeVisible();
    const before = await projectStats(page);
    const vertices = await committedVertices(page, a);

    await page.getByTestId('menu-edit').click();
    await page.getByTestId('menu-items-edit').locator('[data-command="edit.delete"]').click();
    await page.getByTestId('delete-impact-confirm').click();
    await expect(page.getByTestId('drill-draft-discard-confirm')).toBeVisible();
    await page.getByTestId('drill-draft-discard-yes').click();
    await expect(page.getByTestId('statusbar-result')).toContainText(PROPERTY_STRINGS.draftDiscardConfirmAlreadyOpen);
    await expect(property).toBeVisible();
    await expect(count).toHaveText('3');
    expect(await projectStats(page)).toEqual(before);
    expect(await committedVertices(page, a)).toEqual(vertices);
    await page.getByTestId('draft-discard-keep').click();
    await page.getByTestId('sidebar-tab-properties').click();
    await expect(name).toHaveValue('未確定の名前');
  } finally {
    await app.close();
  }
});
