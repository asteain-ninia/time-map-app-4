// マニュアルの操作の章「頂点の追加・移動・削除」の録画（型は `ops-draw.spec.ts`。部品は `ops.ts`）。
//
// 録り直しは 2 行:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/ops-vertex.spec.ts
//
// 筋書き:
//   準備（録画の外）: ops-base を開き、1950 年を表示し、地図をチェコの西の端に寄せる。
//   録画: 鍵を開ける → 地図でチェコを選ぶ → ［◇ 頂点］→ 西の頂点を引いて動かす → 南西の辺の中点を引いて
//         頂点を足す → 別の頂点を押して選び、Delete キー → 確認の板で［この頂点を削除］→ 選びを外す。
//   検査（録画の後）: 名前を付けて保存して読み直し、1950 年のチェコの形で、引いた頂点が西へ動き、辺の間に頂点が
//         1 つ増え、押した頂点が無くなっていて、データ整合性チェックの食い違いが 0。

import { expect } from '@playwright/test';

import { CZECH, OPS_SAMPLE_ID, OPS_YEAR, featureVertexIds, openOpsBase, renamedVertexId, saveAsForCheck, vertexIdNear } from './ops';
import { recordScenario } from './recorder';
import { expectSampleFileClean, readSavedSample, timeDigest } from './sample';
import { unlockEditing } from './steps';
import { whenText } from './when';
import { pickTool } from './edit-steps';
import { timePointYear } from '../../src/domain/time/time-point';
import { verticesAt } from '../../src/ui/live-lookup';

/** チェコの頂点（Natural Earth 1:110m の西の境）。 */
const MOVE = { lon: 12.415, lat: 49.969 } as const;
const EDGE_FROM = { lon: 13.031, lat: 49.307 } as const;
const EDGE_TO = { lon: 12.521, lat: 49.547 } as const;
const REMOVE = { lon: 12.967, lat: 50.484 } as const;
/** チェコの内側（プルゼニの辺り）。押してチェコを選ぶ。 */
const INSIDE = { lon: 13.3, lat: 49.8 } as const;
/** 引く量（画素）。どれも国の外へ向けて引く。 */
const MOVE_BY = { x: -50, y: 0 } as const;
const ADD_BY = { x: -30, y: 35 } as const;
const VIEW = { center: { lon: 13.5, lat: 49.8 }, zoom: 50 } as const;

recordScenario('ops-vertex', {
  prepare: async (page, files) => {
    await openOpsBase(page, files, { view: VIEW });
  },
  act: async (ctx) => {
    const { page } = ctx;
    const active = page.getByTestId('app-active-feature');
    ctx.mark('始まりの姿');
    await ctx.pause(1500);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    await ctx.click(await ctx.mapPoint(INSIDE), { label: '地図でチェコを選ぶ' });
    await expect(active).toHaveText(CZECH);
    await ctx.pause(1000);
    await pickTool(ctx, 'edit.vertex', { label: '頂点の道具' });
    await ctx.pause(1500);

    // 頂点を引いて動かす。
    const move = await ctx.mapPoint(MOVE);
    await ctx.drag(move, { x: move.x + MOVE_BY.x, y: move.y + MOVE_BY.y }, { label: '頂点を引いて動かす' });
    await ctx.pause(1500);

    // 辺の中点を引くと、そこに頂点が足される。
    const from = await ctx.mapPoint(EDGE_FROM);
    const to = await ctx.mapPoint(EDGE_TO);
    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    await ctx.glide(mid, { label: '辺の中点を引いて頂点を足す' });
    await ctx.pause(800);
    await ctx.drag(mid, { x: mid.x + ADD_BY.x, y: mid.y + ADD_BY.y });
    await ctx.pause(1500);

    // 頂点を押して選び、Delete キーで削除する。
    await ctx.click(await ctx.mapPoint(REMOVE), { label: '消す頂点を押して選ぶ' });
    await ctx.pause(1000);
    await ctx.press('Delete', { label: 'Delete キーで頂点を削除' });
    // 何が消えるかの確認が出る（頂点 1 個が消え、地物は残る）。
    const board = page.getByTestId('vertex-delete-impact');
    await expect(board).toBeVisible();
    await ctx.pause(3000);
    await ctx.click(page.getByTestId('vertex-delete-impact-confirm'), { label: 'この頂点を削除' });
    await expect(board).toHaveCount(0);
    await ctx.pause(1500);

    await ctx.press('Escape', { label: '選びを外す' });
    await ctx.pause(1500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(OPS_YEAR));
    await saveAsForCheck(page, files);
    const { report, saved, pristine } = readSavedSample(files, OPS_SAMPLE_ID);
    expectSampleFileClean(report);
    const before = featureVertexIds(pristine, OPS_YEAR, CZECH);
    const after = featureVertexIds(saved, OPS_YEAR, CZECH);
    const moveId = vertexIdNear(pristine, OPS_YEAR, MOVE);
    const fromId = vertexIdNear(pristine, OPS_YEAR, EDGE_FROM);
    const toId = vertexIdNear(pristine, OPS_YEAR, EDGE_TO);
    const removeId = vertexIdNear(pristine, OPS_YEAR, REMOVE);
    // 頂点の数は 1 つ足して 1 つ消したので同じ。消した頂点は無く、足した頂点が辺の両端の間にある。
    expect(after, 'チェコの頂点の数').toHaveLength(before.length);
    expect(after, '消した頂点').not.toContain(removeId);
    const i = after.indexOf(fromId);
    const j = after.indexOf(toId);
    expect(Math.abs(i - j), '辺の両端の間に 1 つ足された').toBe(2);
    const addedId = after[Math.min(i, j) + 1]!;
    expect(before, '足した頂点は新しい頂点').not.toContain(addedId);
    // 引いた頂点は西へ動いた（50 画素 ÷ 50 画素/度 ＝ 1 度ほど）。
    const now = verticesAt(saved, timePointYear(OPS_YEAR)).byId;
    const moved = [...now.values()].find((v) => String(v.id) === renamedVertexId(before, after, moveId));
    expect(moved?.coordinate.lon ?? 0, '引いた頂点の経度').toBeLessThan(MOVE.lon - 0.5);
    expect(Math.abs((moved?.coordinate.lat ?? 0) - MOVE.lat), '引いた頂点の緯度').toBeLessThan(0.2);
    // 前の年の姿は変わっていない（直したのは見ている 1950 年から。頂点の座標も含めて比べる）。
    expect(timeDigest(saved, OPS_YEAR - 1), `${whenText(OPS_YEAR - 1)}の姿`).toBe(timeDigest(pristine, OPS_YEAR - 1));
  },
});
