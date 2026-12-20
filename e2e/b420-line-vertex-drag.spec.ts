// FR-32: 実際に線を描き、頂点の道具で同じ線の隣の頂点まで引く。
import { test, expect } from '@playwright/test';

import { addInputLayerBox, armVertexTool, committedVertices, drawFace, launchApp, leaveViewMode } from './helpers';

test('B420: 線の隣り合う頂点が重なる移動は確定しない', async () => {
  const { app, page } = await launchApp();
  try {
    await leaveViewMode(page);
    await page.getByTestId('tool-add.line').click();
    const box = await addInputLayerBox(page);
    const cx = Math.round(box.x + box.width / 2);
    const cy = Math.round(box.y + box.height / 2);
    const from = cx - 80;
    const id = await drawFace(page, [[from, cy], [cx, cy], [cx + 80, cy]], { name: '水路' });
    await armVertexTool(page);
    const before = await committedVertices(page, id);
    expect(before.size).toBe(3);
    const drag = async (x: number, y: number): Promise<void> => {
      await page.mouse.move(from, cy);
      await page.mouse.down();
      await page.mouse.move(x, y, { steps: 4 });
      await page.mouse.up();
    };

    await drag(cx, cy);
    await expect(page.getByTestId('statusbar-result')).toContainText('線に長さ 0 の辺ができる');
    expect(await committedVertices(page, id)).toEqual(before);

    await drag(cx - 30, cy + 30);
    await expect.poll(() => committedVertices(page, id)).not.toEqual(before);
    await page.keyboard.press('Control+z');
    await expect.poll(() => committedVertices(page, id)).toEqual(before);
  } finally {
    await app.close();
  }
});
