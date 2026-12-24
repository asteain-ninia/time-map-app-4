import { expect, test, type Page } from '@playwright/test';
import { armAddAreaTool, commitSquareFace, enterAddMode, launchApp, placeVertices } from './helpers';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { APP_STRINGS } from '../src/ui/shell/strings';

async function panX(page: Page): Promise<number> {
  return Number(await page.getByTestId('map-input-layer').getAttribute('data-pan-x'));
}
for (const tool of ['area', 'line'] as const) {
  test(`B385: 両方の下書きを捨てると、一覧で選んだ非表示地物へ視点を合わせる (${tool})`, async () => {
    const { app, page } = await launchApp();
    try {
      const map = page.getByTestId('map-input-layer');
      const box = (await map.boundingBox())!;
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const target = await commitSquareFace(page, x - 140, y, 28, { name: 'Target' });
      const other = await commitSquareFace(page, x + 140, y, 28, { name: 'Other' });
      const active = page.getByTestId('app-active-feature');
      await expect(active).toHaveText(other);
      await page.getByTestId('option-display-button').click();
      await page.getByTestId('display-filter-kind-area').uncheck();
      await page.getByTestId('option-display-button').click();
      if (tool === 'area') await armAddAreaTool(page);
      else {
        await enterAddMode(page);
        await page.getByTestId('tool-add.line').click();
      }
      await placeVertices(page, [[x - 35, y + 70], [x, y + 40], [x + 35, y + 70]]);
      await expect(page.getByTestId('add-vertex-count')).toHaveText('3');
      await page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel).fill('Unsaved');
      const before = await panX(page);
      await page.getByTestId(`feature-list-item-${target}`).click();
      await expect(page.getByTestId('add-draft-discard-confirm')).toBeVisible();
      await expect(page.getByTestId('draft-discard-confirm')).toBeHidden();
      await page.getByTestId('add-draft-discard-yes').click();
      await expect(page.getByTestId('draft-discard-confirm')).toBeVisible();
      await expect(active).toHaveText(other);
      expect(await panX(page)).toBe(before);
      await page.getByTestId('draft-discard-confirm-confirm').click();
      await expect(active).toHaveText(target);
      // 選択も視点も、両方を捨てるまで変えない。選んだ隠し地物の通知もそのときに出す。
      await expect.poll(async () => (await panX(page)) - before).toBeLessThan(-1);
      await expect(page.getByTestId('statusbar-result')).toContainText(APP_STRINGS.hiddenButDrawn('Target'));
    } finally { await app.close(); }
  });
}
