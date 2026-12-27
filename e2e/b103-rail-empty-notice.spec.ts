import { expect, test } from '@playwright/test';

import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';
import { formatYear } from '../src/ui/timeline/time-display';

import { commitOneFace, launchApp, loadSyntheticAnchors, railView } from './helpers';

for (const [width, height] of [[800, 600], [1280, 800]] as const) {
  test(`B103: 錨の線は 0 年だけの案内に重ならない（${width}×${height}）`, async () => {
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize({ width, height });
      const notice = page.getByTestId('anchor-lane-empty');
      const canvas = page.getByTestId('anchor-lane');
      await expect(notice).toHaveAttribute('data-kind', 'no-selection');
      await commitOneFace(page);
      await expect(page.getByTestId('sidebar-panel-properties')).toBeVisible();
      await expect(notice).toHaveAttribute('data-kind', 'only-origin');
      await expect(canvas).toHaveAccessibleName(RAIL_STRINGS.laneEmptyOnlyOrigin(formatYear(0)));

      // 線を隠すと、Chromium は案内の文字のアンチエイリアス方式を変える（灰色から、色の付いた方式へ）。線が
      // 文字の箇所を通るかどうかだけを比べたいので、文字は両方の画像で透明にする。背景の箱は残る。
      await page.addStyleTag({ content: '.rail__lane-empty { color: transparent !important }' });
      const checkNotice = async (state: string): Promise<void> => {
        const clip = await notice.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const x = Math.ceil(r.left + parseFloat(getComputedStyle(el).paddingLeft));
          const y = Math.ceil(r.top);
          return { x, y, width: Math.floor(r.right) - x, height: Math.floor(r.bottom) - y };
        });
        expect(clip.width).toBeGreaterThan(32);
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-testid'), clip)).toBe('anchor-lane');
        const painted = await page.screenshot({ clip });
        const hideInk = await page.addStyleTag({ content: '.rail__lane-canvas { visibility: hidden }' });
        const inkHidden = await page.screenshot({ clip });
        await hideInk.evaluate((el) => { el.parentNode?.removeChild(el); });
        expect.soft(painted.equals(inkHidden), state).toBe(true);
      };

      await checkNotice('property');
      await page.getByTestId('sidebar-tab-list').click();
      await expect(page.getByTestId('sidebar-tab-list')).toHaveAttribute('aria-pressed', 'true');
      await checkNotice('list');

      // 案内が載った箇所も押せて、左端の 0 年の錨にも戻れる。
      const lane = (await canvas.boundingBox())!;
      await page.mouse.click(lane.x + 64, lane.y + lane.height / 2);
      await expect.poll(async () => (await railView(page)).currentYear).toBeGreaterThan(0);
      await page.mouse.click(lane.x + 1, lane.y + lane.height / 2);
      await expect.poll(async () => (await railView(page)).currentYear).toBe(0);

      await loadSyntheticAnchors(page, 5, { asAggregateChild: false });
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('feature-list-item-syn-anchor-child').click();
      await expect(notice).toHaveCount(0);
      await expect(canvas).toHaveAccessibleName(RAIL_STRINGS.laneLabel);
    } finally {
      await app.close();
    }
  });
}
