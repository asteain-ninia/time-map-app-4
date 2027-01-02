// マニュアル動画のテスト（録画基盤の確認）: 鍵を開ける → 地図で面を選ぶ → ［◇ 頂点］で頂点を
// ドラッグする → 年を 1500 年へ移す → 右の欄で名前を変えて保存。どれも実入力で操作する（`recorder.ts`
// の注釈）。

import { expect } from '@playwright/test';

import { PROPERTY_STRINGS } from '../../src/ui/property/messages';
import { SYNTHETIC_MOVE_IDS } from '../../src/ui/e2e/synthetic-project';
import { committedVertices, jumpControls, jumpToYear, leafReport, loadSyntheticAggregateMove } from '../helpers';
import { recordScenario } from './recorder';

/** 合成データの「西の国」の南西の隅（`buildSyntheticAggregateMoveProject` の `west0`）。 */
const WEST_CORNER = { lon: -60, lat: -10 } as const;
const WEST_CORNER_ID = 'mv-west0';
/** 「西の国」の内側の点。 */
const INSIDE_WEST = { lon: -52, lat: -5 } as const;
const NEW_NAME = '西の王国';

recordScenario('trial-vertex-year-rename', {
  prepare: async (page) => {
    await loadSyntheticAggregateMove(page);
    await jumpToYear(page, 1000);
  },
  act: async (ctx) => {
    const { page } = ctx;
    // 鍵を開ける（読むだけ → 直せる）
    await ctx.click(page.getByTestId('mode-view'));
    await expect(page.getByTestId('mode-view')).toHaveAttribute('aria-pressed', 'false');

    // 西の国の上でホイールを回して寄る
    await ctx.glide(await ctx.mapPoint(INSIDE_WEST));
    for (let i = 0; i < 4; i += 1) {
      await page.mouse.wheel(0, -240);
      await ctx.pause(250);
    }
    await ctx.pause(400);

    // 面を押して選ぶ
    await ctx.click(await ctx.mapPoint(INSIDE_WEST));
    await expect(page.getByTestId('app-active-feature')).toHaveText(SYNTHETIC_MOVE_IDS.westLand);

    // ［◇ 頂点］を持って、南西の隅を引く
    await ctx.click(page.getByTestId('tool-edit.vertex'));
    const corner = await ctx.mapPoint(WEST_CORNER);
    await ctx.drag(corner, { x: corner.x - 60, y: corner.y + 45 }, { ms: 2000 });

    // 年を 1500 年へ（時間軸の年の欄に打って［ジャンプ］）
    const jump = jumpControls(page);
    await ctx.type(jump.year, '1500');
    await ctx.click(jump.go);
    await expect(page.getByTestId('timeline-current')).toHaveText('1500年');
    await ctx.pause(800);

    // 右の欄で名前を変えて保存
    const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel, { exact: true });
    await ctx.scrollUntilVisible(name, page.getByTestId('property-panel-body'));
    await ctx.type(name, NEW_NAME);
    await ctx.click(page.getByTestId('save-button'));
    await expect(page.getByTestId('save-message')).toHaveCount(0);
  },
  verify: async (page) => {
    await expect(page.getByTestId('timeline-current')).toHaveText('1500年');
    const report = await leafReport(page, { names: [NEW_NAME] });
    expect(report.entries.map((e) => e.id)).toEqual([SYNTHETIC_MOVE_IDS.westLand]);
    // 頂点を動かすと新しい番号になる（技術方針 §6.13）。元の番号は形から消え、合成データに無い番号が 1 つ入る。
    const vertices = await committedVertices(page, SYNTHETIC_MOVE_IDS.westLand);
    expect([...vertices.keys()], '引いた頂点の元の番号').not.toContain(WEST_CORNER_ID);
    const added = [...vertices].filter(([id]) => !id.startsWith('mv-'));
    expect(added, '引いた頂点が 1500 年の形にある').toHaveLength(1);
    const moved = added[0]![1];
    // 左へ 60px・下へ 45px ドラッグした（拡大後の縮尺はおよそ 6px/度）。元の位置から 3
    // 度以上離れている。
    expect(moved.lon).toBeLessThan(WEST_CORNER.lon - 3);
    expect(moved.lat).toBeLessThan(WEST_CORNER.lat - 3);
  },
});
