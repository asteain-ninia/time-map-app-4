// 使用済み共有頂点の予告を、実Electronのポインタ移動と押下で確かめる。
import { expect, test } from '@playwright/test';

import { ADD_STRINGS } from '../src/ui/add/strings';
import { addInputLayerBox, armAddAreaTool, drawFace, launchApp, squareCorners } from './helpers';

test('面の同じ角への再吸着は押す前から断り、Ctrlでその点だけ吸着を外せる', async () => {
  const { app, page } = await launchApp();
  try {
    await armAddAreaTool(page);
    const b = await addInputLayerBox(page);
    const corners = squareCorners(b.x + b.width / 2, b.y + b.height / 2, 55);
    await drawFace(page, corners, { name: 'A国' });
    await armAddAreaTool(page);

    const [left, top] = corners[0]!;
    const next = page.getByTestId('option-bar-next-step');
    const count = page.getByTestId('add-vertex-count');
    await page.mouse.move(left - 2, top - 2);
    await expect(next).toHaveText(ADD_STRINGS.snapPreview('A国'));
    await page.mouse.click(left - 2, top - 2);
    await expect(count).toHaveText('1');

    await page.mouse.move(left - 4, top - 4);
    await expect(next).toHaveText(ADD_STRINGS.snapAlreadyUsed);
    await page.mouse.click(left - 4, top - 4);
    await expect(count).toHaveText('1');
    await expect(next).toHaveText(ADD_STRINGS.snapAlreadyUsed);

    await page.keyboard.down('Control');
    try {
      await page.mouse.move(left - 5, top - 4);
      await expect(next).not.toHaveText(ADD_STRINGS.snapAlreadyUsed);
      await expect(next).not.toHaveText(ADD_STRINGS.snapPreview('A国'));
      await page.mouse.click(left - 5, top - 4);
      await expect(count).toHaveText('2');
    } finally {
      await page.keyboard.up('Control');
    }
    await page.mouse.move(left - 4, top - 4);
    await expect(next).toHaveText(ADD_STRINGS.snapAlreadyUsed);
  } finally {
    await app.close();
  }
});
