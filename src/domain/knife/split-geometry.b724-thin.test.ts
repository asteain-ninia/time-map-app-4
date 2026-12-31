// B724: 斜めの海岸線に沿って土地の外を囲んだだけの線を、丸め誤差で生じた極細の断片によって分割と
// 判定しない。
import { describe, expect, it } from 'vitest';
import { createCoordinate as c } from '../coordinate';
import { withLeafShape } from '../feature';
import { createShape, createTerritoryRing } from '../ring';
import { createVertexStore } from '../vertex';
import { createClosedKnifeLine, createOpenKnifeLine } from './knife-line';
import { checkSplittable, prepareSplit, SPLIT_CHECK_STATUS, type SplitSide } from './split-geometry';
import { squareLeaf } from './fixtures';

const COAST = [[-55, 45], [-162, 30.8997], [-162, 60], [-55, 60]] as const;
const CAP = [[-162, 30.8997], [-55, 45], [65, 60], [150, 60]] as const;
const B724 = [[-74.3339941, 42.4521952], [-136.7765334, 34.2236107], [-104.0022, 26.5522]] as const;
const wrap = (x: number): number => x > 180 ? x - 360 : x < -180 ? x + 360 : x;

function target(world: boolean, shift = 0, island = false) {
  const { feature, store } = squareLeaf('base', (world ? CAP : COAST).map(([x, y]) => c(wrap(x + shift), y)));
  const first = feature.shape.rings[0]!;
  const rings = [world ? createTerritoryRing(first.id, first.vertexIds, undefined, 'north') : first];
  const vertices = [...store.byId.values()];
  if (island) {
    const extra = squareLeaf('island', [[-104, 29], [-103.99, 29], [-103.99, 29.01], [-104, 29.01]].map(([x, y]) => c(wrap(x! + shift), y!)));
    rings.push(...extra.feature.shape.rings);
    vertices.push(...extra.store.byId.values());
  }
  return { feature: withLeafShape(feature, createShape(rings)), store: createVertexStore(vertices) };
}

const coastCut = (delta = 0, shift = 0, reverse = false) => {
  const points = B724.map(([x, y], i) => c(wrap(x + shift), y + (i < 2 ? delta : 0)));
  return createClosedKnifeLine(reverse ? [...points].reverse() : points);
};
const closed = (points: readonly (readonly [number, number])[]) => createClosedKnifeLine(points.map(([x, y]) => c(x, y)));

const expectRefused = (t: ReturnType<typeof target>, line: ReturnType<typeof closed>) => {
  expect(checkSplittable(t.feature, t.store, line)).toMatchObject({ status: SPLIT_CHECK_STATUS.NotSplittable, reason: 'too-thin' });
  expect(prepareSplit(t.feature, t.store, line).result).toBeUndefined();
};
function split(t: ReturnType<typeof target>, line: ReturnType<typeof closed>): readonly SplitSide[] {
  const check = checkSplittable(t.feature, t.store, line);
  expect(check.status).toBe(SPLIT_CHECK_STATUS.Splittable);
  const result = prepareSplit(t.feature, t.store, line).result;
  expect(result).toBeDefined();
  if (check.status !== SPLIT_CHECK_STATUS.Splittable || result === undefined) throw new Error('分割できない');
  expect(result.pieces).toEqual(check.pieces);
  return result.pieces!;
}

const STRIPS = [
  ['横・1目盛り', [[-100, 50], [-99, 50], [-99, 50.0000001], [-100, 50.0000001]]],
  // 格子の整数で (3,4) 方向、平行な辺までの外積は 5、辺長は 5 なので幅はちょうど 1。
  ['斜め・1目盛り', [[-100, 50], [-99.97, 50.04], [-99.9699999, 50.0400003], [-99.9999999, 50.0000003]]],
  ['斜め・2目盛り', [[-100, 50], [-99.97, 50.04], [-99.9699998, 50.0400006], [-99.9999998, 50.0000006]]],
] as const;
const BELOW = [[-100, 50], [-99.97, 50.04], [-99.97, 50.0400001], [-100, 50.0000001]] as const;

describe.each([false, true])('B724 一周の輪あり=%s', (world) => {
  it.each([0, 280])('海岸線に沿った端数だけを断る（経度ずらし=%d）', (shift) => {
    const t = target(world, shift);
    expectRefused(t, coastCut(0, shift));
    expectRefused(t, coastCut(0, shift, true));
  });

  it('海側へ1目盛り離した対照はもともと分割できない', () => {
    const t = target(world);
    expect(checkSplittable(t.feature, t.store, coastCut(-1e-7))).toMatchObject({ status: SPLIT_CHECK_STATUS.NotSplittable, reason: 'does-not-pierce' });
  });

  it.each([0, 280])('陸側へ1〜2目盛り寄せた片は分割できる（経度ずらし=%d）', (shift) => {
    for (const delta of [1e-7, 2e-7]) expect(split(target(world, shift), coastCut(delta, shift))).toHaveLength(2);
  });

  it.each(STRIPS)('%sの幅を保った片を許す', (_description, points) => {
    const sides = split(target(world), closed(points));
    expect(sides[0]!.area[0]![0]).toHaveLength(4);
  });

  it('斜めに幅0.6目盛りの片だけでは分割しない', () => {
    expectRefused(target(world), closed(BELOW));
  });

  it('同じ側に普通の飛び地があれば、極細の片を勝手に落とさない', () => {
    const sides = split(target(world, 0, true), coastCut());
    expect(sides[0]!.area).toHaveLength(2);
    expect(sides[0]!.area.map(poly => poly[0]!.length).sort()).toEqual([3, 4]);
  });
});

it('閉じた線の外側だけが1目盛り未満でも分割しない', () => {
  const t = squareLeaf('outside', [c(0, 0), c(1, 1), c(1, 2), c(0, 2)]);
  expectRefused(t, closed([[-1, -0.9999999], [2, 2.0000001], [2, 3], [-1, 3]]));
});

it('開いた分断線の従来の判定には適用しない', () => {
  const t = squareLeaf('open', [c(0, 0), c(1, 1), c(1, 2), c(0, 2)]);
  expect(checkSplittable(t.feature, t.store, createOpenKnifeLine([c(-1, -0.9999999), c(2, 2.0000001)])).status).toBe(SPLIT_CHECK_STATUS.Splittable);
});

it.each([false, true])('離れた極細片が2つあっても有効な1片とは読まない（一周の輪=%s）', (world) => {
  const a = squareLeaf('a', [c(0, 0), c(1, 1), c(1, 2), c(0, 1)]);
  const b = squareLeaf('b', [c(3, 3), c(4, 4), c(4, 5), c(3, 4)]);
  const rings = [...a.feature.shape.rings, ...b.feature.shape.rings];
  const vertices = [...a.store.byId.values(), ...b.store.byId.values()];
  if (world) {
    const cap = squareLeaf('top', [c(0, 60), c(120, 60), c(-120, 60)]);
    const r = cap.feature.shape.rings[0]!;
    rings.push(createTerritoryRing(r.id, r.vertexIds, undefined, 'north'));
    vertices.push(...cap.store.byId.values());
  }
  const t = { feature: withLeafShape(a.feature, createShape(rings)), store: createVertexStore(vertices) };
  const clip = (width: number) => closed([[-1, -2], [5, 4], [5, 5 + width], [-1, -1 + width]]);
  expectRefused(t, clip(1e-7));
  expect(split(t, clip(2e-7))[0]!.area).toHaveLength(2);
});

it('複数の外周を持つ面を開いた分断線で分ける従来の経路にも適用しない', () => {
  const a = squareLeaf('a', [c(0, 0), c(1, 1), c(1, 2), c(0, 1)]);
  const b = squareLeaf('b', [c(3, 6), c(4, 6), c(4, 7), c(3, 7)]);
  const t = {
    feature: withLeafShape(a.feature, createShape([...a.feature.shape.rings, ...b.feature.shape.rings])),
    store: createVertexStore([...a.store.byId.values(), ...b.store.byId.values()]),
  };
  const line = createOpenKnifeLine([c(-1, -0.9999999), c(2, 2.0000001)]);
  expect(checkSplittable(t.feature, t.store, line).status).toBe(SPLIT_CHECK_STATUS.Splittable);
  expect(prepareSplit(t.feature, t.store, line).result).toBeDefined();
});

describe('世界を一周する分断線にも、同じ決まりを使う', () => {
  /** 南側には、海岸線に沿った辺の丸めの分だけが残る線。`delta` だけ陸へ寄せる。 */
  const around = (delta: number) =>
    closed([[-136.7765334, 34.2236107 + delta], [-74.3339941, 42.4521952 + delta], [30, 20], [120, 10]]);

  it('海岸線に沿った端数だけが片側に残るなら断る', () => {
    expectRefused(target(true), around(0));
  });

  it('陸へ 1〜2 目盛り寄せるか、同じ側に普通の飛び地があれば分ける', () => {
    for (const delta of [1e-7, 2e-7]) expect(split(target(true), around(delta))).toHaveLength(2);
    expect(split(target(true, 0, true), around(0))[1]!.area.map((poly) => poly[0]!.length).sort()).toEqual([3, 4]);
  });
});
