// B740: 最初の案内を開いたまま面を描いても、右サイドバーの［保存］を押せる。名前などを入力する欄が出ている間と、
// 地物を選んでいる間は案内を出さない。表示・非表示の規則は `src/ui/app-first-run-guide-yields-b740.test.tsx` が
// 固定し、ここは実際のウィンドウでマウスから押せることを確かめる（jsdom は部品の重なりを測れない）。
import { expect, test } from '@playwright/test';

import { addInputLayerBox, armAddAreaTool, launchApp, placeVertices, resizeWindow, squareCorners } from './helpers';

for (const size of [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
]) {
  test(`B740: ${String(size.width)}×${String(size.height)} で、最初の案内を開いたまま面を描いて［保存］を押せる`, async () => {
    const { app, page } = await launchApp({ keepFirstRunGuide: true });
    try {
      await resizeWindow(app, page, size.width, size.height);
      const guide = page.getByTestId('first-run-guide');
      await expect(guide).toBeVisible();

      await armAddAreaTool(page);
      const map = await addInputLayerBox(page);
      await placeVertices(page, squareCorners(map.x + map.width / 2, map.y + map.height / 2, 40));
      // 描いている間は、案内は出たまま。
      await expect(guide).toBeVisible();
      await page.getByTestId('add-complete').click();

      const save = page.getByTestId('add-save');
      await expect(save).toBeVisible();
      await expect(guide).toHaveCount(0);
      await save.click({ timeout: 5_000 });
      await expect(page.getByTestId('add-property-form')).toHaveCount(0);
      await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);

      // 保存すると新しい地物が選択されるので、まだ出ない。Esc で選択を外すとまた出て、もう一度の Esc で閉じる。
      await expect(guide).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-active-feature')).toHaveText('');
      await expect(guide).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(guide).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
