// B505: 詳細表示のウィンドウは、見出しと名前の行が 1 行のまま延びて、長い名前で横に広がっていた。修復の画面は、
// 区切りの無い長い名前が一覧からはみ出して横スクロールバーが表示されていた。幅の上限と、中身が枠に収まることを
// 実寸で確認する。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';

import { launchApp, loadProject } from './helpers';

const NAMES = {
  短い名前: '国',
  '日本語 40 字': '東方辺境諸侯領連合王国及び北部高原自治都市同盟共同統治地域特別行政管区第七番区画',
  '区切りの無い英数字 80 字': 'Abcdefghij'.repeat(8),
} as const;

const SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 700 },
  { width: 800, height: 600 },
] as const;

/** 中身の上限 520px と左右の余白 16px ずつ。中身が窓より高いときの、縦のスクロールバーの幅は数えない。 */
const MAX_WIDTH = 552;

/** a と b の面を 1 枚ずつ持つファイル。`overlapping` なら重なり、開くと修復を聞かれる。 */
function writeProject(name: string, overlapping: boolean): string {
  const tiles = [leafTile('a', 0, 0, 10, 10), leafTile('b', overlapping ? 5 : 20, 0, 10, 10)];
  const path = test.info().outputPath('long-names.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({
    manifest: serialize({
      ...buildEmptyProject(),
      histories: tiles.map(({ feature, vertices }) => {
        const named = { ...feature, attributes: { ...feature.attributes, name: `${name}${feature.id}` } };
        return history(feature.id, [{ year: 0, features: [named], vertices }]);
      }),
    }),
    baseMapImage: new Uint8Array(),
  }));
  return path;
}

async function expectFits(page: Page): Promise<void> {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    const where = `${String(size.width)}x${String(size.height)}`;
    const fit = await page.locator('.draggable-panel').evaluate((el) => {
      const box = el.getBoundingClientRect();
      const body = el.querySelector<HTMLElement>('.draggable-panel__body')!;
      const parts = Array.from(el.querySelectorAll<HTMLElement>('*'));
      return {
        width: Math.round(box.width) - (body.offsetWidth - body.clientWidth),
        inWindow: box.left >= 0 && box.right <= window.innerWidth,
        outside: parts
          .filter((c) => c.getBoundingClientRect().right > box.right + 0.5)
          .map((c) => c.getAttribute('data-testid') ?? c.className),
        // 横に巻き取る部品（送り棒が出る）が無い。
        scrolled: parts.filter((c) => c.clientWidth > 0 && c.scrollWidth > c.clientWidth).map((c) => c.className),
      };
    });
    expect(fit.width, where).toBeLessThanOrEqual(MAX_WIDTH);
    expect({ ...fit, width: 0 }, where).toEqual({ width: 0, inWindow: true, outside: [], scrolled: [] });
  }
}

for (const [label, name] of Object.entries(NAMES)) {
  test(`B505: 詳細表示の窓と修復の画面は、名前が長くても決まった幅に収まる（${label}）`, async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await page.setViewportSize(SIZES[0]);
      expect(await loadProject(page, writeProject(name, false))).toBe('loaded');
      await page.getByTestId('feature-list-item-b').click();
      await page.getByTestId('open-detail-button').click();
      await expect(page.locator('.draggable-panel__title')).toContainText(`${name}b`);
      await expectFits(page);
      await page.locator('.draggable-panel__close').click();
      await expect(page.locator('.draggable-panel')).toHaveCount(0);

      await page.setViewportSize(SIZES[0]);
      const loading = loadProject(page, writeProject(name, true));
      await expect(page.getByTestId('repair-dialog')).toContainText(`${name}b`);
      await expectFits(page);
      await page.getByTestId('repair-abort').click();
      expect(await loading).toBe('not-loaded');
    } finally {
      await app.close();
    }
  });
}
