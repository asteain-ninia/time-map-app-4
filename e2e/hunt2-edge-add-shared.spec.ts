// 2 回目のバグ調査（2026-11-08）の 1-7: 隣と共有している辺の中点を自分の側へドラッグする。以前: 吸着半径と
// 同じ 50px の先読み範囲内では、押した位置へ戻されて何も記録されず、メッセージも出なかった。今: 離した位置に
// 頂点が追加される。B71 以降は隣の側へドラッグしても追加され、隣の輪郭にも同じ頂点が入る。

import { test, expect } from '@playwright/test';

import {
  addInputLayerBox,
  armAddAreaTool,
  armVertexTool,
  committedVertices,
  drawFace,
  launchApp,
  worldToClient,
} from './helpers';

test.describe('隣と共有している辺の中点を引く（バグ狩り 2026-11-08 の 2 回目 1-7）', () => {
  test('自分の側へ 10〜40px 引くと頂点が足され、隣の側へ引いても頂点が足される（B71）', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await armAddAreaTool(page);
      const b = await addInputLayerBox(page);
      const cx = b.x + b.width / 2 - 150;
      const cy = b.y + b.height / 2;
      const H = 30; // 辺は 60px。中点から角まで 30px で、先読みの窓（50px）の中に入る。
      const a = await drawFace(page, [[cx - H, cy - H], [cx + H, cy - H], [cx + H, cy + H], [cx - H, cy + H]], { name: '甲' });
      await armAddAreaTool(page);
      await page.mouse.move(cx + H + 1, cy - H + 1);
      await page.mouse.click(cx + H + 1, cy - H + 1);
      await page.mouse.click(cx + H + 120, cy - H);
      await page.mouse.click(cx + H + 120, cy + H);
      await page.mouse.move(cx + H + 1, cy + H - 1);
      await page.mouse.click(cx + H + 1, cy + H - 1);
      await page.getByTestId('add-complete').click();
      await page.getByTestId('add-name').fill('乙');
      await page.getByTestId('add-save').click();
      await expect(page.getByTestId('add-property-form')).toHaveCount(0, { timeout: 20_000 });
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId(`feature-list-item-${a}`).click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(a);

      /** 甲の右の辺（乙と共有）の中点を押して dx だけ横へ引き、頂点の数の増えを返す。 */
      const dragMidpoint = async (dx: number): Promise<number> => {
        await armVertexTool(page);
        const vs = [...(await committedVertices(page, a)).values()];
        const maxLon = Math.max(...vs.map((v) => v.lon));
        const side = vs.filter((v) => Math.abs(v.lon - maxLon) < 1e-6);
        expect(side).toHaveLength(2);
        const mid = await worldToClient(page, { lon: side[0]!.lon, lat: (side[0]!.lat + side[1]!.lat) / 2 });
        const before = vs.length;
        await page.mouse.move(mid.x, mid.y);
        await page.mouse.down();
        await page.mouse.move(mid.x + dx / 3, mid.y, { steps: 3 });
        await page.mouse.move(mid.x + dx, mid.y, { steps: 5 });
        await page.mouse.up();
        await expect.poll(async () => (await committedVertices(page, a)).size).toBe(before + 1);
        return (await committedVertices(page, a)).size - before;
      };

      for (const dx of [-10, -25, -40]) {
        expect(await dragMidpoint(dx), `自分の側へ ${String(dx)}px`).toBe(1);
        await page.getByTestId('statusbar').click();
        await page.keyboard.press('Control+z');
        await expect.poll(async () => (await committedVertices(page, a)).size).toBe(4);
      }

      // 隣の側へ引いても足される（B71。共有辺は隣でも曲がる）。
      expect(await dragMidpoint(25), '隣の側へ 25px').toBe(1);
      await expect(page.getByTestId('statusbar-result')).not.toContainText('辺に頂点を追加しませんでした');
    } finally {
      await app.close();
    }
  });
});
