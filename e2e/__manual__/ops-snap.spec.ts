// マニュアルの操作の章「吸着」の録画（型は `ops-draw.spec.ts`。部品は `ops.ts`）。
//
// 録り直しは 2 行:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/ops-snap.spec.ts
//
// 筋書き:
//   準備（録画の外）: ops-base を開き、1950 年を表示し、地図をチェコの南の境に寄せる。
//   録画: 鍵を開ける → ［▱ 面］→ 上の帯の［吸着］を開いて設定（吸着する・頂点・許容 12）を見せて閉じる →
//         チェコの南の境の頂点 4 つを西から順に、ポインタを乗せて「「チェコ」の頂点に合わせます」が出てから押す →
//         南の空いた陸に 2 点 → ［閉じて確定］→ 名前と種別を打って［保存］→ ［◇ 頂点］で、共有した頂点の 1 つを
//         北へ引く（新しい面とチェコが一緒に動く。同じ 1950 年）→ 選びを外す。
//   検査（録画の後）: 名前を付けて保存して読み直し、新しい面がチェコの境の頂点 4 つを同じ id で使い（共有頂点）、
//         引いた頂点は 1950 年に北へ動いて、両方の面がその id を引き続け、ほかの 3 つは動かず、1949 年の姿は
//         始まりと同じで、データ整合性チェックの食い違いが 0。

import { expect } from '@playwright/test';

import { timePointYear } from '../../src/domain/time/time-point';
import { ADD_STRINGS } from '../../src/ui/add/strings';
import { verticesAt } from '../../src/ui/live-lookup';
import { CZECH, OPS_SAMPLE_ID, OPS_YEAR, featureVertexIds, openOpsBase, renamedVertexId, saveAsForCheck, vertexIdNear } from './ops';
import { pickTool } from './edit-steps';
import { recordScenario } from './recorder';
import { expectSampleFileClean, featuresAtTime, readSavedSample, timeDigest } from './sample';
import { unlockEditing } from './steps';
import { whenText } from './when';

/** チェコの南の境の頂点（Natural Earth 1:110m。西から東へ並ぶ、隣どうしの 4 つ）。 */
const BORDER = [
  { lon: 14.901, lat: 48.964 },
  { lon: 15.253, lat: 49.039 },
  { lon: 16.03, lat: 48.734 },
  { lon: 16.499, lat: 48.786 },
] as const;
/** 南の空いた陸の 2 点（東から西へ）。 */
const SOUTH = [
  { lon: 16.45, lat: 48.2 },
  { lon: 14.9, lat: 48.3 },
] as const;
/** 後で引く共有頂点（境の 2 つ目。両隣より北にある）と、引く量（画素。北へ）。 */
const MOVE = BORDER[1];
const MOVE_BY = { x: 0, y: -30 } as const;
const NAME = '南の州';
const KIND = '州';
/** 地図の寄せ方（チェコの南の境が真ん中に来る。縮尺は最大の 50）。 */
const VIEW = { center: { lon: 15.7, lat: 48.9 }, zoom: 50 } as const;
const SNAP_PREVIEW = ADD_STRINGS.snapPreview('チェコ');

recordScenario('ops-snap', {
  prepare: async (page, files) => {
    await openOpsBase(page, files, { view: VIEW });
  },
  act: async (ctx) => {
    const { page } = ctx;
    ctx.mark('始まりの姿');
    await ctx.pause(1500);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    await pickTool(ctx, 'add.area', { label: '面の道具' });
    await expect(page.getByTestId('add-input-layer')).toBeVisible();
    await ctx.pause(800);

    // 上の帯の［吸着］を開いて、吸着が入っていること（吸着する・頂点・許容 12）を見せて閉じる。
    const snapButton = page.getByTestId('option-snap-button');
    const snapPanel = page.getByTestId('option-snap-panel');
    await ctx.click(snapButton, { label: '吸着の設定を開く' });
    await expect(snapPanel).toBeVisible();
    await expect(page.getByTestId('snap-enabled')).toBeChecked();
    await expect(page.getByTestId('snap-vertex')).toBeChecked();
    await expect(page.getByTestId('snap-tolerance')).toHaveValue('12');
    await ctx.pause(3000);
    await ctx.click(snapButton, { label: '吸着の設定を閉じる' });
    await expect(snapPanel).toBeHidden();
    await ctx.pause(800);

    // 境の 4 つは、ポインタを乗せて「「チェコ」の頂点に合わせます」が出てから押す。
    const nextStep = page.getByTestId('option-bar-next-step');
    const count = page.getByTestId('add-vertex-count');
    for (const [i, at] of BORDER.entries()) {
      const p = await ctx.mapPoint(at);
      await ctx.glide(p, i === 0 ? { label: '境の頂点に乗せて、合わせる先を見る' } : undefined);
      await expect(nextStep).toContainText(SNAP_PREVIEW);
      await ctx.pause(i === 0 ? 2000 : 900);
      await ctx.click(p, i === 0 ? { label: '境の頂点を順に押す' } : undefined);
      await expect(count).toHaveText(String(i + 1));
      await ctx.pause(500);
    }
    // 南の 2 点は空いた陸。
    for (const [i, at] of SOUTH.entries()) {
      await ctx.click(await ctx.mapPoint(at), i === 0 ? { label: '南の空いた陸を押す' } : undefined);
      await expect(count).toHaveText(String(BORDER.length + i + 1));
      await ctx.pause(500);
    }
    const complete = page.getByTestId('add-complete');
    await expect(complete).toHaveText(ADD_STRINGS.completeFace);
    await ctx.click(complete, { label: '閉じて確定' });
    const form = page.getByTestId('add-property-form');
    await expect(form).toBeVisible();
    await ctx.pause(600);
    await ctx.type(page.getByTestId('add-name'), NAME, { label: '名前と種別を打つ' });
    await ctx.type(page.getByTestId('add-kind-label'), KIND);
    await ctx.pause(400);
    await ctx.click(page.getByTestId('add-save'), { label: '保存' });
    await expect(form).toHaveCount(0);
    const active = page.getByTestId('app-active-feature');
    await expect(active).toHaveText(/\S/);
    await ctx.pause(1500);

    // 共有した頂点を引くと、新しい面とチェコが一緒に動く。
    await pickTool(ctx, 'edit.vertex', { label: '頂点の道具' });
    await ctx.pause(1500);
    const move = await ctx.mapPoint(MOVE);
    await ctx.drag(move, { x: move.x + MOVE_BY.x, y: move.y + MOVE_BY.y }, { label: '共有した頂点を引いて動かす' });
    await ctx.pause(2000);

    await ctx.press('Escape', { label: '選びを外す' });
    await expect(active).toHaveText('');
    await ctx.pause(1500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('timeline-current')).toHaveText(whenText(OPS_YEAR));
    await saveAsForCheck(page, files);
    const { report, saved, pristine } = readSavedSample(files, OPS_SAMPLE_ID);
    expectSampleFileClean(report);
    const added = featuresAtTime(saved, OPS_YEAR).find((f) => f.attributes.name === NAME);
    expect(added, '描いた面').toBeDefined();
    const addedVertices = featureVertexIds(saved, OPS_YEAR, added!.id);
    expect(addedVertices, '描いた面の頂点の数').toHaveLength(BORDER.length + SOUTH.length);
    const czechBefore = featureVertexIds(pristine, OPS_YEAR, CZECH);
    const czechAfter = featureVertexIds(saved, OPS_YEAR, CZECH);
    const czechVertices = new Set(czechAfter);
    // 動かした境界の頂点は新しい番号になり、チェコの頂点の並びの同じ位置に入る。ほかの頂点の並びは
    // 開始時と同じ。
    const moveId = vertexIdNear(pristine, OPS_YEAR, MOVE);
    const movedId = renamedVertexId(czechBefore, czechAfter, moveId);
    expect(czechAfter, 'チェコの頂点の並び').toEqual(czechBefore.map((id) => (id === moveId ? movedId : id)));
    // 境の 4 つは、描いた面とチェコが同じ頂点（同じ番号）を使っている。南の 2 点は新しい頂点。
    const borderIds = BORDER.map((at) => vertexIdNear(pristine, OPS_YEAR, at)).map((id) => (id === moveId ? movedId : id));
    for (const [i, id] of borderIds.entries()) {
      expect(czechVertices.has(id), `境の ${i + 1} つ目はチェコの頂点`).toBe(true);
      expect(addedVertices, `境の ${i + 1} つ目を共有している`).toContain(id);
    }
    expect(addedVertices.filter((id) => czechVertices.has(id)), '共有した頂点は境の 4 つだけ').toHaveLength(BORDER.length);
    // 引いた頂点は 1950 年に北へ動いた（30 画素 ÷ 50 画素/度 ＝ 0.6 度ほど）。ほかの 3 つは動いていない。
    const before = verticesAt(pristine, timePointYear(OPS_YEAR)).byId;
    const now = verticesAt(saved, timePointYear(OPS_YEAR)).byId;
    const coordOf = (m: typeof now, id: string) => [...m.values()].find((v) => String(v.id) === id)?.coordinate;
    const moved = coordOf(now, movedId);
    expect(moved?.lat ?? 0, '引いた頂点の緯度').toBeGreaterThan(MOVE.lat + 0.3);
    expect(Math.abs((moved?.lon ?? 0) - MOVE.lon), '引いた頂点の経度').toBeLessThan(0.2);
    for (const id of borderIds.filter((x) => x !== movedId)) {
      expect(coordOf(now, id), `動かしていない境の頂点 ${id}`).toEqual(coordOf(before, id));
    }
    // 1949 年の姿は始まりと同じ（頂点の座標も含めて比べる）。
    expect(timeDigest(saved, OPS_YEAR - 1), `${whenText(OPS_YEAR - 1)}の姿`).toBe(timeDigest(pristine, OPS_YEAR - 1));
  },
});
