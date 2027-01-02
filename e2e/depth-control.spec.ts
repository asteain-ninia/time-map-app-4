// 表示する階層の深さ（FR-42）を、上の帯の「深さ ▾」から実際に変更できることを確認する。親と、離れた子を作ると、親は
// 集約地物になり、直轄領ができる（FR-36/FR-37）。深さ 0 では集約地物を 1 つにまとめて表示し、深さ 1 では下位領域
// （直轄領と子）を描画する。描画した地物の数は `window.__E2E__.getDrawnFeatureCount()` で取得する。地図の描画と同じ
// 処理を通るため、深さの変更が描画に反映されなければ数は変わらない。

import { test, expect, type Page } from '@playwright/test';

import {
  addInputLayerBox,
  armAddAreaTool,
  commitFace,
  drawFace,
  launchApp,
  openDepthOptions,
  squareCorners,
} from './helpers';
import { drawnFeatureCount } from './map-observations';

/** 深さを 0 → 1 に上げる（オプションバーの「深さ ▾」を開いて操作する）。 */
async function raiseDepthToOne(page: Page): Promise<void> {
  await openDepthOptions(page);
  // Assert the slider exists with the data-derived bounds (min 0 .. max = live forest max depth).
  // Then raise N 0→1 DETERMINISTICALLY via the control's ＋ (the SAME store.setGlobalDepth the
  // slider drives), avoiding an offscreen-keyboard race on the native range input.
  const slider = page.getByTestId('global-depth-slider');
  await expect(slider).toBeVisible();
  await expect(slider).toHaveAttribute('min', '0');
  await expect(page.getByTestId('global-depth-readout')).toContainText('深さ: 0');
  await page.getByRole('button', { name: '深さを上げる' }).click();
  await expect(page.getByTestId('global-depth-readout')).toContainText('深さ: 1');
}

test.describe('FR-42 — 階層深度スライダーで描画地物数が変化する', () => {
  test('N=0 で集約が丸められ、深度を上げると子へ展開される', async () => {
    const { app, page } = await launchApp();
    try {
      // Wait for the live render hook to be published (onMapMount).
      await expect
        .poll(async () =>
          page.evaluate(
            () => typeof (window as unknown as { __E2E__?: unknown }).__E2E__,
          ),
        )
        .toBe('object');

      await armAddAreaTool(page);
      const a = await addInputLayerBox(page);
      const cx = a.x + a.width / 2;
      const cy = a.y + a.height / 2;

      // PARENT face — a square on the LEFT half; committed first as a selectable parent.
      const parentCorners = squareCorners(cx - 180, cy, 60);
      await drawFace(page, parentCorners);

      // CHILD face — a DISJOINT square on the RIGHT half, parented to the parent. This
      // promotes the parent to a 集約 (FR-36) and auto-generates a 直轄領 for the parent's
      // original footprint (FR-37, disjoint difference). The 集約 now has 2 children.
      const ccx = cx + 100;
      const ccy = cy;
      const childCorners = squareCorners(ccx, ccy, 60);
      // 上位領域は唯一の実 option (index 0 = 親なし)。
      await commitFace(page, childCorners, { parentIndex: 1 });

      // 選択を解除してから計測する。選択中の地物とその親までの経路は表示条件に関わらず必ず
      // 描画されるため（設計書 §D.6）、確定直後の子を選択したまま計測すると N=0 でも子が 1 つ
      // 余分に描画され、FR-42 の折りたたみ自体を検証できない。
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('app-active-feature')).toHaveText('');

      // N=0 (default): the top-level 集約 is rolled up; its children are omitted.
      const beforeCount = await drawnFeatureCount(page);

      // Operate the depth control: N 0 → 1.
      await raiseDepthToOne(page);

      // N=1: the 集約 expands into its children (直轄領 + child) → strictly more features.
      const afterCount = await drawnFeatureCount(page);
      expect(afterCount).toBeGreaterThan(beforeCount);
    } finally {
      await app.close();
    }
  });
});
