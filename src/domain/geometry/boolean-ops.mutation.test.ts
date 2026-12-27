// 変異検査（boolean-ops.ts）で、既存の検査で検出できていなかった判定を固定する。結果の片の有無や
// 包含だけでなく、頂点列そのものを比べる。先頭の頂点を落とす、閉じ頂点を残す、原点の符号を
// 替えるといった変異は、包含だけでは検出できないためである。

import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import {
  BOOLEAN_OP_STATUS,
  cutWithBoundary,
  difference,
  differenceWithClipBoundary,
  differenceWithCollapsedTrimTriangle,
  intersection,
  isOk,
  multiPolygonFromRing,
  overlapIsBelowGrid,
  settledDifference,
  settledIntersection,
  union,
} from './boolean-ops';
import { toCell } from './quantize';
import { EMPTY_MULTI_POLYGON, type GeoMultiPolygon } from './types';

const c = createCoordinate;
const cell = 1e-7;
const rect = (x: number, y: number, w: number, h: number) => [
  c(x, y),
  c(x + w, y),
  c(x + w, y + h),
  c(x, y + h),
];
const far = multiPolygonFromRing([c(100, 100), c(101, 100), c(101, 101)]);

function ok(r: ReturnType<typeof union>): GeoMultiPolygon {
  if (!isOk(r)) throw new Error(`expected ok, got rejection: ${JSON.stringify(r)}`);
  return r.result;
}

describe('boolean-ops 変異検査: 結果の頂点列そのもの', () => {
  it('重なる矩形の和・差・共通部分は、頂点列まで決まる', () => {
    expect(ok(union(multiPolygonFromRing(rect(0, 0, 10, 10)), multiPolygonFromRing(rect(5, 5, 10, 10))))).toEqual([
      [[c(0, 0), c(10, 0), c(10, 5), c(15, 5), c(15, 15), c(5, 15), c(5, 10), c(0, 10)]],
    ]);
    expect(ok(union(multiPolygonFromRing(rect(0, 0, 10, 10)), multiPolygonFromRing(rect(50, 50, 10, 10))))).toEqual([
      [rect(0, 0, 10, 10)],
      [rect(50, 50, 10, 10)],
    ]);
    expect(ok(difference(multiPolygonFromRing(rect(0, 0, 30, 30)), multiPolygonFromRing(rect(10, 10, 10, 10))))).toEqual([
      [rect(0, 0, 30, 30), [c(10, 10), c(10, 20), c(20, 20), c(20, 10)]],
    ]);
    expect(ok(intersection(multiPolygonFromRing(rect(0, 0, 20, 20)), multiPolygonFromRing(rect(10, 10, 20, 20))))).toEqual([
      [rect(10, 10, 10, 10)],
    ]);
  });

  it('空の入力は演算ごとに決まった答えを返す', () => {
    const a = multiPolygonFromRing(rect(1, 2, 3, 4));
    expect(ok(union(EMPTY_MULTI_POLYGON, a))).toEqual([a[0]]);
    expect(ok(union(a, EMPTY_MULTI_POLYGON))).toEqual([a[0]]);
    expect(ok(union(EMPTY_MULTI_POLYGON, EMPTY_MULTI_POLYGON))).toEqual([]);
    expect(ok(difference(EMPTY_MULTI_POLYGON, a))).toEqual([]);
    expect(ok(difference(a, EMPTY_MULTI_POLYGON))).toEqual([a[0]]);
    expect(ok(intersection(EMPTY_MULTI_POLYGON, a))).toEqual([]);
    expect(ok(intersection(a, EMPTY_MULTI_POLYGON))).toEqual([]);
  });

  it('外周が空の片や頂点1つ・2つの片は、相手の形を変えない', () => {
    const a = multiPolygonFromRing(rect(20, 20, 5, 5));
    const emptyOuter: GeoMultiPolygon = [[[], rect(0, 0, 5, 5)]];
    expect(ok(union(emptyOuter, a))).toEqual([a[0]]);
    expect(ok(union(a, emptyOuter))).toEqual([a[0]]);
    expect(ok(union([[[c(0, 0)]]], a))).toEqual([a[0]]);
    expect(ok(union(a, [[[c(0, 0)]]]))).toEqual([a[0]]);
    expect(ok(union([[[c(0, 0), c(1, 0)]]], a))).toEqual([a[0]]);
    expect(ok(difference([[[c(0, 0)]]], a))).toEqual([]);
    expect(ok(union([[]], a))).toEqual([a[0]]);
    expect(ok(union(a, [[]]))).toEqual([a[0]]);
  });
});

describe('boolean-ops 変異検査: 一直線の輪の除去', () => {
  it('再量子化で一直線につぶれた細い三角形の片は捨て、実のある片だけを返す', () => {
    const thin = multiPolygonFromRing([c(0, 5), c(10, 5), c(5, 5 + 0.4 * cell)]);
    expect(ok(intersection(multiPolygonFromRing(rect(0, 0, 10, 10)), thin))).toEqual([]);
    const subject: GeoMultiPolygon = [[rect(0, 0, 10, 10)], [rect(20, 0, 10, 10)]];
    const clip: GeoMultiPolygon = [[thin[0]![0]!], [rect(22, 2, 4, 4)]];
    expect(ok(intersection(subject, clip))).toEqual([[rect(22, 2, 4, 4)]]);
  });

  it('再量子化で一直線につぶれた細い穴は捨て、外周だけを返す', () => {
    const thinHole = multiPolygonFromRing([c(2, 5), c(8, 5), c(5, 5 + 0.4 * cell)]);
    expect(ok(difference(multiPolygonFromRing(rect(0, 0, 10, 10)), thinHole))).toEqual([
      [rect(0, 0, 10, 10)],
    ]);
  });
});

describe('boolean-ops 変異検査: 折り返しの先端', () => {
  const notch = multiPolygonFromRing([
    c(0, 0), c(10, 0), c(10, 10), c(5.0000001, 10), c(5, 5), c(5, 10),
  ]);

  it('外周の切り込みの先端は、和では落とし、差と共通部分では残す（頂点列まで）', () => {
    expect(ok(union(notch, far))[0]).toEqual([
      [c(0, 0), c(10, 0), c(10, 10), c(5.0000001, 10), c(5, 10)],
    ]);
    const kept = [[c(0, 0), c(10, 0), c(10, 10), c(5.0000001, 10), c(5, 5), c(5, 10)]];
    expect(ok(difference(notch, far))).toEqual([kept]);
    expect(ok(intersection(notch, multiPolygonFromRing(rect(-1, -1, 20, 20))))).toEqual([kept]);
  });

  it('穴の切り込みの先端は、外周と逆に、和では残し、差では落とす', () => {
    const holeNotch: GeoMultiPolygon = [
      [rect(0, 0, 20, 20), [c(5, 5), c(5, 15), c(10, 15), c(10, 10), c(10.0000001, 15), c(15, 15), c(15, 5)]],
    ];
    expect(ok(union(holeNotch, far))[0]).toEqual(holeNotch[0]);
    expect(ok(difference(holeNotch, far))).toEqual([
      [rect(0, 0, 20, 20), [c(5, 5), c(5, 15), c(10, 15), c(10.0000001, 15), c(15, 15), c(15, 5)]],
    ]);
  });

  it('切り込みが複数ある輪では、和で全部の先端を落とし、差では全部残す', () => {
    const dbl = multiPolygonFromRing([
      c(0, 0), c(20, 0), c(20, 10), c(15.0000001, 10), c(15, 5), c(15, 10),
      c(5.0000001, 10), c(5, 5), c(5, 10), c(0, 10),
    ]);
    expect(ok(union(dbl, far))[0]).toEqual([
      [c(0, 0), c(20, 0), c(20, 10), c(15.0000001, 10), c(15, 10), c(5.0000001, 10), c(5, 10), c(0, 10)],
    ]);
    expect(ok(difference(dbl, far))).toEqual([dbl[0]]);
    const combPts = [c(0, 0), c(70, 0), c(70, 10)];
    for (let x = 60; x >= 10; x -= 10) combPts.push(c(x + 0.0000001, 10), c(x, 5), c(x, 10));
    combPts.push(c(0, 10));
    const comb = ok(union(multiPolygonFromRing(combPts), far))[0]![0]!;
    expect(comb).toHaveLength(16);
    for (let x = 60; x >= 10; x -= 10) expect(comb).not.toContainEqual(c(x, 5));
  });

  it('耳の面積が格子半分しかない先端も、土地が減る向きの差では落とし、和では残す', () => {
    const u = (x: number, y: number) => c(x / 1e7, y / 1e7);
    const ear = multiPolygonFromRing([u(0, 0), u(101, 1), u(101, 100), u(0, 100), u(100, 1)]);
    expect(ok(union(ear, far))[0]).toEqual(ear[0]);
    expect(ok(difference(ear, far))).toEqual([[[u(101, 1), u(101, 100), u(0, 100), u(100, 1)]]]);
  });

  it('頂点3つの輪の先端は落とさない', () => {
    const tri = multiPolygonFromRing([c(5, 10), c(5, 5), c(5.0000001, 10)]);
    expect(ok(union(tri, far))[0]).toEqual([[c(5, 5), c(5.0000001, 10), c(5, 10)]]);
  });
});

describe('boolean-ops 変異検査: 境界の頂点を戻す差', () => {
  it('cutWithBoundary は内側と外側の両方に元の境界の頂点を残す', () => {
    const subject = multiPolygonFromRing([
      c(0, 0), c(1, 0), c(5, 0), c(9, 0), c(10, 0),
      c(10, 10), c(9, 10), c(5, 10), c(1, 10), c(0, 10),
    ]);
    const blade = multiPolygonFromRing(rect(2, -1, 6, 12));
    const [inside, outside] = cutWithBoundary(subject, blade);
    expect(ok(inside)).toEqual([[[c(2, 0), c(5, 0), c(8, 0), c(8, 10), c(5, 10), c(2, 10)]]]);
    expect(ok(outside)).toEqual([
      [[c(0, 0), c(1, 0), c(2, 0), c(2, 10), c(1, 10), c(0, 10)]],
      [[c(8, 0), c(9, 0), c(10, 0), c(10, 10), c(9, 10), c(8, 10)]],
    ]);
  });

  it('許可した元頂点は経度を360度ずらした写しでも戻り、別の経度の点では戻らない', () => {
    const a = multiPolygonFromRing([c(1, -2), c(17, -2), c(17, 12), c(1, 12)]);
    const q = multiPolygonFromRing([
      c(0, 0), c(8, 4.015625), c(16, 8.03125), c(32, 16.0625), c(32, 24), c(0, 24),
    ]);
    const restored = [
      [[c(1, -2), c(17, -2), c(17, 8.5332031), c(16, 8.03125), c(1, 0.5019531)]],
    ];
    expect(ok(differenceWithClipBoundary(a, q, [c(16 + 360, 8.03125)]))).toEqual(restored);
    expect(ok(differenceWithClipBoundary(a, q, [c(16 - 360, 8.03125)]))).toEqual(restored);
    const normal = [[[c(1, -2), c(17, -2), c(17, 8.5332031), c(1, 0.5019531)]]];
    expect(ok(differenceWithClipBoundary(a, q, [c(20, 8.03125)]))).toEqual(normal);
    expect(ok(differenceWithClipBoundary(a, q, [c(16, 9)]))).toEqual(normal);
  });
});

describe('boolean-ops 変異検査: つぶれた三角形の救済（B463）', () => {
  // 引く側の斜めの辺が角の近くを通り、残る三角形 (0,0)・(1目盛り,0)・(0,2/7目盛り) は再量子化で頂点
  // 2 つにつぶれる。通常の差演算は拒否し、救済処理付きの差演算だけがその片を破棄して結果を返す。
  const clip = multiPolygonFromRing([
    c(8 * cell, -2 * cell), c(-6 * cell, 2 * cell), c(-6 * cell, 20), c(20, 20), c(20, -2 * cell),
  ]);
  const subject: GeoMultiPolygon = [[rect(0, 0, 10, 10)], [rect(20, 0, 10, 10)]];

  it('つぶれた三角形が1片だけなら捨てて、実のある片を返す', () => {
    expect(difference(subject, clip).status).toBe(BOOLEAN_OP_STATUS.Rejected);
    expect(ok(differenceWithCollapsedTrimTriangle(subject, clip))).toEqual([[rect(20, 0, 10, 10)]]);
  });

  it('つぶれた三角形しか残らない場合は救済しない', () => {
    const only: GeoMultiPolygon = [[rect(0, 0, 10, 10)]];
    expect(differenceWithCollapsedTrimTriangle(only, clip).status).toBe(BOOLEAN_OP_STATUS.Rejected);
  });

  it('つぶれた三角形が2片ある場合は救済しない', () => {
    const clip2 = multiPolygonFromRing([
      c(20 + 8 * cell, -2 * cell), c(20 - 6 * cell, 2 * cell), c(20 - 6 * cell, 20),
      c(40, 20), c(40, -2 * cell),
    ]);
    const both: GeoMultiPolygon = [clip[0]!, clip2[0]!];
    const three: GeoMultiPolygon = [[rect(0, 0, 10, 10)], [rect(20, 0, 10, 10)], [rect(50, 0, 10, 10)]];
    expect(differenceWithCollapsedTrimTriangle(three, both).status).toBe(BOOLEAN_OP_STATUS.Rejected);
  });
});

describe('boolean-ops 変異検査: 格子より細い重なりか', () => {
  const big = multiPolygonFromRing(rect(0, 0, 30, 30));
  const thinTri = multiPolygonFromRing([c(0, 5), c(10, 5), c(5, 5 + cell)]);

  it('高さ1目盛りの細い三角形だけの重なりは、格子より細い', () => {
    expect(overlapIsBelowGrid(multiPolygonFromRing(rect(0, 0, 10, 10)), thinTri, thinTri)).toBe(true);
    const twoThin: GeoMultiPolygon = [
      thinTri[0]!,
      [[c(20, 5), c(30, 5), c(25, 5 + cell)]],
    ];
    expect(overlapIsBelowGrid(big, twoThin, twoThin)).toBe(true);
    expect(overlapIsBelowGrid(big, multiPolygonFromRing(rect(50, 50, 5, 5)), EMPTY_MULTI_POLYGON)).toBe(true);
  });

  it('高さ2目盛りの三角形、実のある重なり、細い片と実のある片の混在は、細くない', () => {
    const tri2 = multiPolygonFromRing([c(0, 5), c(10, 5), c(5, 5 + 2 * cell)]);
    expect(overlapIsBelowGrid(multiPolygonFromRing(rect(0, 0, 10, 10)), tri2, tri2)).toBe(false);
    const fat = multiPolygonFromRing(rect(5, 5, 5, 5));
    expect(overlapIsBelowGrid(big, big, fat)).toBe(false);
    const mixed: GeoMultiPolygon = [thinTri[0]!, [rect(20, 20, 5, 5)]];
    expect(overlapIsBelowGrid(big, big, mixed)).toBe(false);
    const strip = multiPolygonFromRing(rect(5, 0, cell, 10));
    expect(overlapIsBelowGrid(multiPolygonFromRing(rect(0, 0, 10, 10)), strip, strip)).toBe(false);
  });

  it('数でない座標や空の穴がある入力では、細いとは言わない', () => {
    const broken = [[[{ lon: Number.NaN, lat: 0 }, c(1, 0), c(1, 1)]]] as unknown as GeoMultiPolygon;
    expect(overlapIsBelowGrid(broken, thinTri, thinTri)).toBe(false);
    expect(overlapIsBelowGrid(thinTri, broken, thinTri)).toBe(false);
    const emptyHole: GeoMultiPolygon = [[rect(0, 0, 10, 10), []]];
    expect(overlapIsBelowGrid(emptyHole, thinTri, thinTri)).toBe(false);
    expect(overlapIsBelowGrid(thinTri, emptyHole, thinTri)).toBe(false);
  });
});

describe('boolean-ops 変異検査: 組み直す共通部分と差', () => {
  it('単純な形では頂点列まで決まり、空の入力にも答える', () => {
    const a = multiPolygonFromRing(rect(0, 0, 10, 10));
    const b = multiPolygonFromRing(rect(5, 5, 10, 10));
    expect(ok(settledIntersection(a, b))).toEqual([[rect(5, 5, 5, 5)]]);
    expect(ok(settledDifference(a, b))).toEqual([
      [[c(0, 0), c(10, 0), c(10, 5), c(5, 5), c(5, 10), c(0, 10)]],
    ]);
    expect(ok(settledIntersection(EMPTY_MULTI_POLYGON, EMPTY_MULTI_POLYGON))).toEqual([]);
    expect(ok(settledDifference(EMPTY_MULTI_POLYGON, a))).toEqual([]);
    expect(ok(settledDifference(a, EMPTY_MULTI_POLYGON))).toEqual([a[0]]);
    expect(ok(settledIntersection([[[]]], a))).toEqual([]);
  });

  it('数でない座標や空の穴では、例外にせず断る', () => {
    const a = multiPolygonFromRing(rect(0, 0, 10, 10));
    const broken = [[[{ lon: Number.NaN, lat: 0 }, c(1, 0), c(1, 1)]]] as unknown as GeoMultiPolygon;
    expect(settledDifference(broken, a).status).toBe(BOOLEAN_OP_STATUS.Rejected);
    expect(settledIntersection(a, broken).status).toBe(BOOLEAN_OP_STATUS.Rejected);
    const emptyHole: GeoMultiPolygon = [[rect(0, 0, 10, 10), []]];
    expect(settledIntersection(emptyHole, a).status).toBe(BOOLEAN_OP_STATUS.Rejected);
    expect(settledDifference(a, emptyHole).status).toBe(BOOLEAN_OP_STATUS.Rejected);
  });

  it('ほぼ平行な辺の組み直しは、進んだ跡の頂点を残さず同じ頂点列で終わる', () => {
    const face = (points: readonly (readonly [number, number])[]): GeoMultiPolygon => [
      [points.map(([x, y]) => c(x / 1e7, y / 1e7))],
    ];
    const a = face([
      [-88856485, -501053262], [-93931399, -496430817], [-106296922, -495075411],
      [-104577225, -504412720], [-102501671, -508010911], [-95586025, -510701396],
      [-92418423, -506603575],
    ]);
    const b = face([
      [-91731949, -498434166], [-93379515, -496933497], [-96601134, -496138183],
      [-93931398, -496430816], [-104630037, -495258121], [-105970440, -496848079],
      [-100673905, -504871225], [-96126911, -498050355], [-97623002, -509591438],
    ]);
    const result = ok(settledIntersection(a, b));
    expect(result.map((poly) => poly.map((ring) => ring.map((p) => [toCell(p.lon), toCell(p.lat)])))).toEqual([
      [[
        [-105970440, -496848079], [-100673905, -504871225], [-96126911, -498050355],
        [-97623002, -509591438], [-91731950, -498434168], [-92962056, -497313735],
        [-93379515, -496933497], [-96601134, -496138183], [-104630037, -495258121],
      ]],
    ]);
  });
});

describe('boolean-ops 変異検査: 耳の幅と面積', () => {
  const u = (x: number, y: number) => c(x / 1e7, y / 1e7);

  it('斜めの耳（幅が格子1つ以内）の先端は、土地が減る向きの差で落とし、和では残す', () => {
    const ear = multiPolygonFromRing([
      u(0, 0), u(1001, 1000), u(2000, 1000), u(2000, 2000), u(0, 2000), u(1000, 1000),
    ]);
    expect(ok(union(ear, far))[0]).toEqual(ear[0]);
    expect(ok(difference(ear, far))).toEqual([
      [[u(1001, 1000), u(2000, 1000), u(2000, 2000), u(0, 2000), u(1000, 1000)]],
    ]);
  });

  it('耳の幅が格子1つを超える先端は、差でも和でも落とさない', () => {
    const ear = multiPolygonFromRing([
      u(0, 0), u(1000, 1002), u(2000, 1002), u(2000, -1000), u(0, -1000), u(1000, 1000),
    ]);
    const kept = [[u(0, -1000), u(2000, -1000), u(2000, 1002), u(1000, 1002), u(0, 0), u(1000, 1000)]];
    expect(ok(difference(ear, far))).toEqual([kept]);
    expect(ok(union(ear, far))[0]).toEqual(kept);
  });

  it('落とすと輪の平均幅が格子以下になる先端は落とさない', () => {
    const quad = multiPolygonFromRing([u(0, 0), u(101, 1), u(101, 2), u(100, 1)]);
    expect(ok(difference(quad, far))).toEqual([quad[0]]);
    expect(ok(union(quad, far))[0]).toEqual(quad[0]);
  });

  it('通常の演算では、辺の途中の元の頂点を戻さない', () => {
    const subj = multiPolygonFromRing([c(0, 0), c(5, 0), c(10, 0), c(10, 10), c(5, 10), c(0, 10)]);
    expect(ok(union(subj, far))[0]).toEqual([[c(0, 0), c(10, 0), c(10, 10), c(0, 10)]]);
    expect(ok(difference(subj, far))).toEqual([[[c(0, 0), c(10, 0), c(10, 10), c(0, 10)]]]);
  });
});

describe('boolean-ops 変異検査: 救済と組み直しの追加', () => {
  it('原点から離れた場所のつぶれた三角形も救済し、反対の角でも救済する', () => {
    const clipOff = multiPolygonFromRing([
      c(100 + 8 * cell, 50 - 2 * cell), c(100 - 6 * cell, 50 + 2 * cell),
      c(100 - 6 * cell, 70), c(120, 70), c(120, 50 - 2 * cell),
    ]);
    const subjOff: GeoMultiPolygon = [[rect(100, 50, 10, 10)], [rect(130, 50, 10, 10)]];
    expect(difference(subjOff, clipOff).status).toBe(BOOLEAN_OP_STATUS.Rejected);
    expect(ok(differenceWithCollapsedTrimTriangle(subjOff, clipOff))).toEqual([[rect(130, 50, 10, 10)]]);
    const clipTR = multiPolygonFromRing([
      c(10 - 8 * cell, 10 + 2 * cell), c(10 + 6 * cell, 10 - 2 * cell),
      c(10 + 6 * cell, -10), c(-10, -10), c(-10, 10 + 2 * cell),
    ]);
    const subjTR: GeoMultiPolygon = [[rect(0, 0, 10, 10)], [rect(20, 0, 10, 10)]];
    expect(difference(subjTR, clipTR).status).toBe(BOOLEAN_OP_STATUS.Rejected);
    expect(ok(differenceWithCollapsedTrimTriangle(subjTR, clipTR))).toEqual([[rect(20, 0, 10, 10)]]);
  });

  it('再量子化で一直線につぶれた片は、実のある片と一緒でも捨てる', () => {
    const subject = multiPolygonFromRing([c(5, 0), c(-95, 10), c(105, 10)]);
    const clip = multiPolygonFromRing([c(-100, -1), c(100, -1), c(100, 0), c(-100, cell)]);
    expect(ok(intersection(subject, clip))).toEqual([]);
    const subject2: GeoMultiPolygon = [subject[0]!, [rect(200, 0, 10, 10)]];
    const clip2: GeoMultiPolygon = [clip[0]!, [rect(200, 0, 10, 10)]];
    expect(ok(intersection(subject2, clip2))).toEqual([[rect(200, 0, 10, 10)]]);
  });

  it('組み直しは、経度と緯度を入れ替えた形でも同じ頂点列で終わる', () => {
    const face = (points: readonly (readonly [number, number])[]): GeoMultiPolygon => [
      [points.map(([x, y]) => c(x / 1e7, y / 1e7))],
    ];
    const swap = (mp: GeoMultiPolygon): GeoMultiPolygon =>
      mp.map((poly) => poly.map((ring) => ring.map((p) => c(p.lat, p.lon))));
    const a = face([
      [-88856485, -501053262], [-93931399, -496430817], [-106296922, -495075411],
      [-104577225, -504412720], [-102501671, -508010911], [-95586025, -510701396],
      [-92418423, -506603575],
    ]);
    const b = face([
      [-91731949, -498434166], [-93379515, -496933497], [-96601134, -496138183],
      [-93931398, -496430816], [-104630037, -495258121], [-105970440, -496848079],
      [-100673905, -504871225], [-96126911, -498050355], [-97623002, -509591438],
    ]);
    const result = ok(settledIntersection(swap(a), swap(b)));
    expect(result.map((poly) => poly.map((ring) => ring.map((p) => [toCell(p.lon), toCell(p.lat)])))).toEqual([
      [[
        [-509591438, -97623002], [-498050355, -96126911], [-504871225, -100673905],
        [-496848079, -105970440], [-495258121, -104630037], [-496138183, -96601134],
        [-496933497, -93379515], [-497313735, -92962056], [-498434168, -91731950],
      ]],
    ]);
  });
});

describe('boolean-ops 変異検査: 耳の近くの頂点', () => {
  const u = (x: number, y: number) => c(x / 1e7, y / 1e7);

  it('耳の外接矩形の中に別の頂点があっても、耳の外なら先端を落とす', () => {
    const ear = multiPolygonFromRing([
      u(0, 0), u(1001, 1000), u(2000, 1000), u(2000, 2000), u(0, 2000), u(0, 500), u(1000, 1000),
    ]);
    expect(ok(union(ear, far))[0]).toEqual(ear[0]);
    expect(ok(difference(ear, far))).toEqual([
      [[u(1001, 1000), u(2000, 1000), u(2000, 2000), u(0, 2000), u(0, 500), u(1000, 1000)]],
    ]);
  });

  it('耳の辺の上に別の頂点が乗っていても、土地が減る向きでは先端を落とす', () => {
    const ear = multiPolygonFromRing([
      u(0, 0), u(1001, 1000), u(2000, 1000), u(2000, 2000), u(0, 2000), u(0, 1000), u(500, 500), u(1000, 1000),
    ]);
    const kept = [[u(0, 0), u(1001, 1000), u(2000, 1000), u(2000, 2000), u(0, 2000), u(0, 1000), u(500, 500)]];
    expect(ok(union(ear, far))[0]).toEqual(kept);
    expect(ok(difference(ear, far))).toEqual([
      [[u(1001, 1000), u(2000, 1000), u(2000, 2000), u(0, 2000), u(0, 1000), u(500, 500)]],
    ]);
  });

  it('組み直しで残る片の頂点数が、細い土地と小さい土地の両方で決まる', () => {
    const face = (points: readonly (readonly [number, number])[]): GeoMultiPolygon => [
      [points.map(([x, y]) => c(x / 1e7, y / 1e7))],
    ];
    const a2 = face([
      [711795467, 141603022], [711944952, 141487713], [711944954, 141487716],
      [712059066, 141515241], [711944956, 141487716], [711948535, 141488578],
      [711948556, 141488508], [711948624, 141488526], [711948604, 141488593],
      [712119527, 141529821], [712119526, 141529825], [711866158, 141626244],
    ]);
    const b2 = face([
      [712288259, 141795748], [712112355, 141802990], [711919219, 141956823],
      [711836474, 141734610], [711795469, 141603022], [711944954, 141487716],
      [711948535, 141488581], [711948553, 141488513], [711948622, 141488529],
      [711948605, 141488596], [712119527, 141529824], [712299924, 141582969],
    ]);
    expect(ok(settledIntersection(a2, b2)).map((poly) => poly.map((ring) => ring.length))).toEqual([[9], [8]]);
    const a3 = face([
      [711795470, 141603023], [711944953, 141487714], [711944954, 141487715],
      [712059066, 141515239], [711970965, 141493988], [711970971, 141493967],
      [711970953, 141493964], [711970945, 141493985], [711944956, 141487715],
      [712119526, 141529821], [712119524, 141529827], [711866159, 141626243],
    ]);
    const b3 = face([
      [712288260, 141795749], [712112352, 141802986], [711919219, 141956820],
      [711836473, 141734612], [711795468, 141603021], [711944954, 141487717],
      [711970945, 141493986], [711970952, 141493962], [711970973, 141493968],
      [711970970, 141493990], [712119525, 141529823], [712299925, 141582966],
    ]);
    expect(ok(settledIntersection(a3, b3)).map((poly) => poly.map((ring) => ring.length))).toEqual([[16]]);
  });
});

describe('boolean-ops 変異検査: 耳の幅が格子の2倍を超える先端', () => {
  it('幅が格子の2倍を超える耳の先端は落とさない', () => {
    const u = (x: number, y: number) => c(x / 1e7, y / 1e7);
    const ear = multiPolygonFromRing([
      u(0, 0), u(1000, 1004), u(2000, 1004), u(2000, -1000), u(0, -1000), u(1000, 1000),
    ]);
    const kept = [[u(0, -1000), u(2000, -1000), u(2000, 1004), u(1000, 1004), u(0, 0), u(1000, 1000)]];
    expect(ok(difference(ear, far))).toEqual([kept]);
    expect(ok(union(ear, far))[0]).toEqual(kept);
  });
});
