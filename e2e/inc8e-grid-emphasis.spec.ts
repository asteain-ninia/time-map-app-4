// G-12: 緯経線グリッドの強調（赤道・0 度・180 度）を表示の設定から切り替える。「表示 ▾」を開いて外す、の 2 手で届く。
//
// 見え方は地図のキャンバスの画素で確かめる（強調の赤 #cc3333 の画素が消える／戻る）。

import { test, expect, type Page } from '@playwright/test';

import { enterEditMode, launchApp } from './helpers';
import { PROJECT_FIELD_STRINGS } from '../src/ui/settings/strings';

/** 地図のキャンバスで、強調の赤（#cc3333 付近）に当たる画素の数。 */
async function emphasisRedPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    let total = 0;
    for (const canvas of Array.from(document.querySelectorAll('canvas'))) {
      const ctx = canvas.getContext('2d');
      if (ctx === null || canvas.width === 0 || canvas.height === 0) continue;
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i]!;
        const g = data[i + 1]!;
        const b = data[i + 2]!;
        if (r > 170 && g < 90 && b < 90 && Math.abs(g - b) < 30) total += 1;
      }
    }
    return total;
  });
}

test.describe('G-12: 緯経線グリッドの強調', () => {
  test('「表示 ▾」から赤道・0度・180度の強調を外し、戻せる（保存ファイルに入らない）', async () => {
    const { app, page } = await launchApp();
    try {
      // 起動直後はグリッドが出ていて、強調の赤い線が描かれている。
      await expect(page.getByTestId('grid-toggle')).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => emphasisRedPixels(page)).toBeGreaterThan(50);
      const identity = page.getByTestId('app-identity');
      const identityBefore = await identity.textContent();

      // 1 手目: 表示 ▾ を開く。2 手目: 強調を外す。
      await page.getByTestId('option-display-button').click();
      const toggle = page.getByTestId('display-filter-grid-emphasis');
      await expect(toggle).toBeChecked();
      await toggle.uncheck();
      await expect(toggle).not.toBeChecked();
      await expect.poll(async () => emphasisRedPixels(page)).toBeLessThan(5);

      // 戻せる。
      await toggle.check();
      await expect.poll(async () => emphasisRedPixels(page)).toBeGreaterThan(50);

      // 見え方の切り替えなので、未保存の印は立たない。
      await expect(identity).toHaveText(identityBefore ?? '');
    } finally {
      await app.close();
    }
  });
});

/** 強調色に設定したマゼンタの画素。 */
async function emphasisMagentaPixels(page: Page): Promise<number> {
  return page.getByTestId('map-canvas-mount').locator('canvas').first().evaluate(el => {
    const canvas = el as HTMLCanvasElement;
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i]! > 200 && data[i + 1]! < 80 && data[i + 2]! > 200) count++;
    }
    return count;
  });
}

test('B1335: 通常線を消しても強調色は残り、強調線の不透明度を0にすると消える', async () => {
  const { app, page } = await launchApp();
  try {
    await enterEditMode(page);
    const openSettings = async (): Promise<void> => {
      await page.getByTestId('menu-tools').click();
      await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
      await page.getByTestId('settings-tab-project').click();
    };
    await expect.poll(() => emphasisMagentaPixels(page)).toBeLessThan(5);
    await openSettings();
    await expect(page.getByLabel(PROJECT_FIELD_STRINGS.gridEmphasisColor)).toHaveValue('#cc3333');
    await expect(page.getByLabel(PROJECT_FIELD_STRINGS.gridEmphasisOpacity)).toHaveValue('1');
    await page.getByLabel(PROJECT_FIELD_STRINGS.gridEmphasisColor).fill('#ff00ff');
    await page.getByLabel(PROJECT_FIELD_STRINGS.gridOpacity).press('Home');
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
    await expect.poll(() => emphasisMagentaPixels(page)).toBeGreaterThan(50);
    await openSettings();
    await expect(page.getByLabel(PROJECT_FIELD_STRINGS.gridOpacity)).toHaveValue('0');
    await page.getByLabel(PROJECT_FIELD_STRINGS.gridEmphasisOpacity).press('Home');
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
    await expect.poll(() => emphasisMagentaPixels(page)).toBeLessThan(5);
    await openSettings();
    await expect(page.getByLabel(PROJECT_FIELD_STRINGS.gridEmphasisColor)).toHaveValue('#ff00ff');
    await page.getByLabel(PROJECT_FIELD_STRINGS.gridEmphasisOpacity).press('End');
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
    await expect.poll(() => emphasisMagentaPixels(page)).toBeGreaterThan(50);
  } finally {
    await app.close();
  }
});
