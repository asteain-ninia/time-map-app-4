// B890: 白紙に置いた点で、実際の右欄の見た目と地図の掴める範囲を一緒に確かめる。
import { expect, test } from '@playwright/test';
import { STYLE_STRINGS } from '../src/ui/property/messages';
import {
  addInputLayerBox, committedVertices, enterAddMode, enterEditMode, launchApp,
  openPropertySection, worldToClient,
} from './helpers';

test('B890: 小さい星は中心の8px、大きな四角は角の外側からも選べる', async () => {
  const { app, page } = await launchApp();
  try {
    await enterAddMode(page);
    await page.getByTestId('tool-add.point').click();
    const box = await addInputLayerBox(page);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByTestId('add-vertex-count')).toHaveText('1');
    await page.getByTestId('add-complete').click();
    await page.getByTestId('add-save').click();
    await expect(page.getByTestId('add-property-form')).toHaveCount(0);

    const active = page.getByTestId('app-active-feature');
    await expect(active).not.toHaveText('');
    const id = ((await active.textContent()) ?? '').trim();
    const vertices = [...(await committedVertices(page, id)).values()];
    expect(vertices).toHaveLength(1);
    const point = vertices[0]!;
    await enterEditMode(page);
    const select = page.getByTestId('tool-edit.select');
    if ((await select.getAttribute('aria-pressed')) !== 'true') await select.click();
    const tap = async (dx: number, dy: number): Promise<void> => {
      const centre = await worldToClient(page, point);
      await page.mouse.click(centre.x + dx, centre.y + dy);
    };
    await tap(0, 0);
    await expect(active).toHaveText(id);
    await page.getByTestId('sidebar-tab-properties').click();
    await openPropertySection(page, 'style-section');
    const icon = page.getByLabel(STYLE_STRINGS.pointIconLabel, { exact: true });
    const size = page.getByLabel(STYLE_STRINGS.pointSizeLabel, { exact: true });
    await expect(icon).toHaveValue('circle');
    await expect(size).toHaveValue('medium');
    await icon.selectOption('star');
    await size.selectOption('small');
    await page.getByTestId('save-button').click();
    // 9px は小さい星の外。7px は輪郭に触れなくても中心円の内側である。
    await tap(0, 9);
    await expect(active).toHaveText('');
    await tap(0, 7);
    await expect(active).toHaveText(id);
    await openPropertySection(page, 'style-section');
    await expect(icon).toHaveValue('star');
    await expect(size).toHaveValue('small');
    await icon.selectOption('square');
    await size.selectOption('large');
    await page.getByTestId('save-button').click();
    // (10,8) は中心の8px円と半径8pxの丸(+3px)の外、四角の右辺の2px外である。
    await tap(18, 18);
    await expect(active).toHaveText('');
    await tap(10, 8);
    await expect(active).toHaveText(id);
  } finally {
    await app.close();
  }
});
