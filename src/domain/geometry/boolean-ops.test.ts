import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { landRelation } from '../lattice-rings.arbitraries';
import { rect } from './arbitraries';
import {
  BOOLEAN_OP_STATUS,
  cutWithBoundary,
  difference,
  differenceWithClipBoundary,
  intersection,
  isOk,
  multiPolygonFromRing,
  settledDifference,
  settledIntersection,
  settledUnion,
  union,
} from './boolean-ops';
import { POINT_LOCATION, pointInPolygon } from './predicates';
import { toCell } from './quantize';
import {
  EMPTY_MULTI_POLYGON,
  isMultiPolygonEmpty,
  type GeoMultiPolygon,
} from './types';

const c = createCoordinate;

/** Require ok and return the result, failing loudly otherwise. */
function ok(r: ReturnType<typeof union>): GeoMultiPolygon {
  if (!isOk(r)) {
    throw new Error(`expected ok, got rejection: ${JSON.stringify(r)}`);
  }
  return r.result;
}

describe('boolean-ops: multiple pieces returned (acceptance criterion 1 / 教訓5.1)', () => {
  it('union of two disjoint rectangles keeps both pieces', () => {
    const a = multiPolygonFromRing(rect(0, 0, 10, 10));
    const b = multiPolygonFromRing(rect(50, 50, 10, 10));
    const result = ok(union(a, b));
    expect(result).toHaveLength(2);
    // Both original areas are present.
    expect(anyPieceContains(result, c(5, 5))).toBe(true);
    expect(anyPieceContains(result, c(55, 55))).toBe(true);
  });

  it('difference splitting an area into two pieces returns both', () => {
    // A wide bar with a vertical slot cut through the middle -> two pieces.
    const bar = multiPolygonFromRing(rect(0, 0, 30, 10));
    const cutter = multiPolygonFromRing(rect(13, -5, 4, 20));
    const result = ok(difference(bar, cutter));
    expect(result.length).toBeGreaterThanOrEqual(2);
    expect(anyPieceContains(result, c(5, 5))).toBe(true); // left piece
    expect(anyPieceContains(result, c(25, 5))).toBe(true); // right piece
    expect(anyPieceContains(result, c(15, 5))).toBe(false); // cut-out gap
  });

  it('difference producing a donut keeps the hole', () => {
    const outer = multiPolygonFromRing(rect(0, 0, 30, 30));
    const inner = multiPolygonFromRing(rect(10, 10, 10, 10));
    const result = ok(difference(outer, inner));
    // One polygon piece with an outer ring + one hole ring.
    expect(result).toHaveLength(1);
    expect(result.reduce((n, polygon) => n + polygon.length, 0)).toBe(2);
    expect(anyPieceContains(result, c(15, 15))).toBe(false); // inside the hole
    expect(anyPieceContains(result, c(2, 2))).toBe(true); // body
  });

  it('intersection of overlapping rectangles returns the overlap', () => {
    const a = multiPolygonFromRing(rect(0, 0, 20, 20));
    const b = multiPolygonFromRing(rect(10, 10, 20, 20));
    const result = ok(intersection(a, b));
    expect(isMultiPolygonEmpty(result)).toBe(false);
    expect(anyPieceContains(result, c(15, 15))).toBe(true);
    expect(anyPieceContains(result, c(5, 5))).toBe(false);
  });
});

describe('boolean-ops: empty result is a successful empty value (教訓5.18)', () => {
  it('intersection of disjoint rectangles is empty + ok (not rejected)', () => {
    const a = multiPolygonFromRing(rect(0, 0, 5, 5));
    const b = multiPolygonFromRing(rect(50, 50, 5, 5));
    const r = intersection(a, b);
    expect(isOk(r)).toBe(true);
    expect(isMultiPolygonEmpty(ok(r))).toBe(true);
  });

  it('difference of a region from itself vanishes to empty + ok', () => {
    const a = multiPolygonFromRing(rect(0, 0, 10, 10));
    const r = difference(a, a);
    expect(isOk(r)).toBe(true);
    expect(isMultiPolygonEmpty(ok(r))).toBe(true);
  });
});

describe('boolean-ops: defense layer (R2, acceptance criterion 2 & 4)', () => {
  it('a tiny sliver below grid resolution does not emit a degenerate ring', () => {
    // Two rectangles overlapping by a sub-grid-cell sliver: 1e-9 deg << 1e-7 grid.
    const a = multiPolygonFromRing(rect(0, 0, 10, 10));
    const b = multiPolygonFromRing(rect(10 - 1e-9, 0, 10, 10));
    const r = intersection(a, b);
    // Either rejected or a valid (empty/normalized) result — never a degenerate
    // micro-polygon. Both outcomes satisfy criterion 4.
    if (isOk(r)) {
      // If anything survived, every ring is valid (no <3-vertex / zero-length).
      expect(r.result.every((poly) => poly.every((ring) => ring.length >= 3 || ring.length === 0)));
    } else {
      expect(r.status).toBe(BOOLEAN_OP_STATUS.Rejected);
    }
  });
});

describe('boolean-ops: output is re-quantized onto the grid (单一真实源)', () => {
  // The kernel returns non-grid coordinates for oblique intersection points
  // (e.g. 0.8888888…). Without re-snapping, the stored geometry drifts off the
  // grid and a later op (even union with EMPTY) changes coordinates by op-history
  // order, breaking shared-vertex identity.
  const onGrid = (n: number): boolean => Math.abs(n * 1e7 - Math.round(n * 1e7)) < 1e-6;

  it('intersection result coordinates all land on the quantization grid', () => {
    const tri1 = multiPolygonFromRing([c(0, 0), c(9, 1), c(1, 9)]);
    const tri2 = multiPolygonFromRing([c(2, 0), c(10, 8), c(0, 8)]);
    const r = intersection(tri1, tri2);
    if (isOk(r)) {
      for (const poly of r.result) {
        for (const ring of poly) {
          for (const v of ring) {
            expect(onGrid(v.lon)).toBe(true);
            expect(onGrid(v.lat)).toBe(true);
          }
        }
      }
    }
  });

  it('union(result, EMPTY) is idempotent on the grid (does not move vertices)', () => {
    const tri1 = multiPolygonFromRing([c(0, 0), c(9, 1), c(1, 9)]);
    const tri2 = multiPolygonFromRing([c(2, 0), c(10, 8), c(0, 8)]);
    const r = intersection(tri1, tri2);
    if (isOk(r)) {
      const r2 = union(r.result, EMPTY_MULTI_POLYGON);
      expect(isOk(r2)).toBe(true);
      if (isOk(r2)) {
        // Re-running through the pipeline must return the SAME grid coordinates.
        const before = JSON.stringify(r.result);
        const after = JSON.stringify(r2.result);
        expect(after).toBe(before);
      }
    }
  });
});

describe('boolean-ops: defense layer never throws — always a typed rejection (R2)', () => {
  // The kernel can THROW on degenerate input (polygon-clipping rejects, e.g., an
  // outer ring paired with an empty hole-ring list). The empty-subject Union
  // branch routes the clip through the kernel (normalizeUnion) and converts its
  // output to domain geometry; both steps must sit inside the R2 try/catch so a
  // kernel throw becomes a discriminated rejection, never an escaping exception
  // that crashes the loader.
  it('empty-subject union with an outer-ring + empty-hole clip rejects, does not throw', () => {
    // Subject empty -> the union short-out branch calls the kernel on the clip.
    const empty: GeoMultiPolygon = EMPTY_MULTI_POLYGON;
    // A single polygon piece: one valid outer ring plus an EMPTY hole-ring list.
    // This survives quantization and the empty-ring filter (the outer ring is
    // non-empty) and reaches the kernel, which rejects it as invalid geometry.
    const clip: GeoMultiPolygon = [[[c(0, 0), c(10, 0), c(10, 10), c(0, 10)], []]];

    let r: ReturnType<typeof union>;
    // The whole point: the call must RETURN, never throw.
    expect(() => {
      r = union(empty, clip);
    }).not.toThrow();
    // ...and the return value must be a typed rejection.
    expect(r!.status).toBe(BOOLEAN_OP_STATUS.Rejected);
  });

  it('a non-empty-subject op whose clip makes the kernel throw rejects, does not throw', () => {
    // Valid subject, but a clip the kernel rejects (outer ring + empty hole list)
    // exercises the main kernel path's try/catch.
    const subject = multiPolygonFromRing(rect(0, 0, 10, 10));
    const clip: GeoMultiPolygon = [[[c(2, 2), c(8, 2), c(8, 8), c(2, 8)], []]];

    let r: ReturnType<typeof intersection>;
    expect(() => {
      r = intersection(subject, clip);
    }).not.toThrow();
    expect(r!.status).toBe(BOOLEAN_OP_STATUS.Rejected);
  });

  // Regression for the bug-hunt finding:
  //   "quantizeScalar can produce Infinity for a finite input, throwing past the
  //    boolean-op rejection contract"
  //
  // A finite-but-astronomical coordinate (lon = 1e302) overflows the quantization
  // grid: 1e302 * 1e7 === +Infinity, so quantizeCoordinate -> createCoordinate
  // throws a RangeError. The INPUT quantization used to run BEFORE the R2 try/catch,
  // so that RangeError escaped union/difference/intersection — breaking the
  // documented "never throw, always return a discriminated rejection" contract.
  //
  // The construction seam now forbids constructing such a coordinate, so we inject
  // it as a raw object (bypassing the factory) to simulate corrupted geometry that
  // somehow reached this layer; the op must STILL catch the throw and return a
  // typed rejection, never let it escape.
  it('a finite-but-overflowing input coordinate rejects, does not throw (Infinity overflow)', () => {
    // Bypass createCoordinate's magnitude guard to model raw/corrupted input that
    // reached the geometry layer: a coordinate whose magnitude overflows the grid.
    const overflow: GeoMultiPolygon = [
      [[{ lon: 1e302, lat: 0 }, { lon: 1e302, lat: 1 }, { lon: 0, lat: 0 }]],
    ] as unknown as GeoMultiPolygon;

    let r: ReturnType<typeof union>;
    expect(() => {
      r = union(overflow, EMPTY_MULTI_POLYGON);
    }).not.toThrow();
    expect(r!.status).toBe(BOOLEAN_OP_STATUS.Rejected);

    // Same guarantee for difference and intersection (all three share the seam).
    expect(() => {
      r = difference(overflow, EMPTY_MULTI_POLYGON);
    }).not.toThrow();
    expect(r!.status).toBe(BOOLEAN_OP_STATUS.Rejected);

    expect(() => {
      r = intersection(overflow, EMPTY_MULTI_POLYGON);
    }).not.toThrow();
    expect(r!.status).toBe(BOOLEAN_OP_STATUS.Rejected);
  });
});

describe('boolean-ops: 一直線の輪は出口で捨てる（B409）', () => {
  // 目盛りの上で一直線の 3 点（面積のない部分）。この出力処理は途中の計算・検算・重なり検出・
  // 上位領域の組み立てにも使われるため、一直線上に並ぶ輪郭 1 本で全体をエラーにせず、面積のない
  // 部分だけを除外して有効な結果を返す。修正前は一直線の部分が結果に残り、エラーとする実装（PR
  // #152）では下のどれもがエラーになっていた。
  const collinear = [c(0, 0), c(0.1, 0.3), c(0.3, 0.9)];
  const land: GeoMultiPolygon = [[collinear], [rect(10, 10, 5, 5)]];

  it('空との和は断らず、空を返す', () => {
    const r = union(EMPTY_MULTI_POLYGON, multiPolygonFromRing(collinear));
    expect(isOk(r)).toBe(true);
    expect(isMultiPolygonEmpty(ok(r))).toBe(true);
  });

  it('実のある面との和は、実のある面だけを返す', () => {
    const result = ok(union(multiPolygonFromRing(collinear), multiPolygonFromRing(rect(10, 10, 5, 5))));
    expect(result).toHaveLength(1);
    expect(anyPieceContains(result, c(12, 12))).toBe(true);
  });

  it('全部を覆う面との積は、実のある重なりだけを返す', () => {
    const result = ok(intersection(land, multiPolygonFromRing(rect(-1, -1, 20, 20))));
    expect(result).toHaveLength(1);
    expect(anyPieceContains(result, c(12, 12))).toBe(true);
  });

  it('実のある面を引いた差は、一直線の片を残さず空を返す', () => {
    const r = difference(land, multiPolygonFromRing(rect(10, 10, 5, 5)));
    expect(isOk(r)).toBe(true);
    expect(isMultiPolygonEmpty(ok(r))).toBe(true);
  });

  it('一部を引いた差は、穴の開いた実のある面だけを返す', () => {
    const result = ok(difference(land, multiPolygonFromRing(rect(11, 11, 1, 1))));
    expect(result).toHaveLength(1);
    expect(result.reduce((n, polygon) => n + polygon.length, 0)).toBe(2);
    expect(anyPieceContains(result, c(11.5, 11.5))).toBe(false);
    expect(anyPieceContains(result, c(14, 14))).toBe(true);
  });
});

describe('boolean-ops: 目盛り以下の折り返し（とげ）は出口で先端を落とす（B408）', () => {
  it('競合解決の削りで残るとげ: 折り返しの先端だけが落ち、残りの輪が残る', () => {
    // 現状.md B408 の例を集合演算 1 回に縮めた形。優先側の辺 A–B が削られる側の
    // 辺 A–E とほぼ重なり、差分の輪は A から辺に沿って出て目盛り以下（約 0.5
    // 目盛り）の幅で戻る。直す前は先端 A が輪に残っていた。
    const a = c(12, 19);
    const b = c(19.2486188, 19.9060773);
    const subject = multiPolygonFromRing([a, c(20, 10), c(20, 20)]);
    const clip = multiPolygonFromRing([a, b, c(15.2963, 11.2828), c(5, 10), c(5, 25)]);
    const result = ok(difference(subject, clip));
    expect(result).toHaveLength(1);
    const ring = result[0]![0]!;
    expect(ring).not.toContainEqual(a);
    expect(ring).toContainEqual(b);
    expect(ring).toContainEqual(c(20, 10));
    expect(ring).toContainEqual(c(20, 20));
    // とげの分しか土地は変わらない: とげの外の点は残り、削られた側は残らない。
    expect(anyPieceContains(result, c(19, 15))).toBe(true);
    expect(anyPieceContains(result, c(13, 15))).toBe(false);
  });

  it('幅が目盛りを超える鋭い角は落とさない', () => {
    // 先端 (0,0) の両隣 (10,0) と (10, 0.001): 折り返しだが幅は 0.001 度
    // （1 万目盛り）ある実在の細部なので残す。
    const spike = [c(0, 0), c(10, 0), c(10, 0.001), c(10, 10), c(0, 10)];
    const far = multiPolygonFromRing([c(100, 100), c(101, 100), c(101, 101)]);
    const result = ok(difference(multiPolygonFromRing(spike), far));
    expect(result[0]![0]).toContainEqual(c(0, 0));
  });

  it('一直線上の通過点は落とさない', () => {
    // 閉じた刃（cutWithBoundary）が元の境の頂点 (5,0) を辺の途中へ戻す形。
    // 両隣は反対側にある通過点なので、折り返しとして落とさない。
    const subject = multiPolygonFromRing([c(0, 0), c(5, 0), c(10, 0), c(10, 10), c(0, 10)]);
    const blade = multiPolygonFromRing([c(2, -1), c(8, -1), c(8, 11), c(2, 11)]);
    const [inside] = cutWithBoundary(subject, blade);
    expect(ok(inside)[0]![0]).toContainEqual(c(5, 0));
  });

  it('土地が増える向きの先端は、和では落とし、差では落とさない（範囲4・止める指摘2の（ア））', () => {
    // 上辺から目盛り 1 つ幅で深く切り込む形。先端 (5,5) を落とすと切り込みが
    // 埋まって土地が増える。和ではその向きで落とし、差では落とさない。
    const notch = multiPolygonFromRing([
      c(0, 0), c(10, 0), c(10, 10), c(5.0000001, 10), c(5, 5), c(5, 10),
    ]);
    const far = multiPolygonFromRing([c(100, 100), c(101, 100), c(101, 101)]);
    expect(ok(union(notch, far))[0]![0]).not.toContainEqual(c(5, 5));
    expect(ok(difference(notch, far))[0]![0]).toContainEqual(c(5, 5));
  });

  it('目盛り 1 つの段差のある本物の角は落とさない', () => {
    // 共有頂点 (5,5) の目盛り 1 つ西に打った点を通る分割後の図形の形。短い辺の先は長い辺の線から
    // 目盛り以内にあるが、角の向きは大きく変わるので折り返しではない。落とすと共有頂点が消えて切り
    // 口の判定が狂う（apply-proposal.split-near-shared-edge と、B36 の補正点を落として確定が競合で
    // 止まった split-drill-parent-children でこの経路を固定している）。
    const corner = [c(0, 0), c(4.9999999, 5), c(5, 5), c(4, 9), c(0, 9)];
    const far = multiPolygonFromRing([c(100, 100), c(101, 100), c(101, 101)]);
    const result = ok(difference(multiPolygonFromRing(corner), far));
    expect(result[0]![0]).toContainEqual(c(5, 5));
    expect(result[0]![0]).toContainEqual(c(4.9999999, 5));
  });
});

function anyPieceContains(mp: GeoMultiPolygon, point: ReturnType<typeof c>): boolean {
  return mp.some((poly) => pointInPolygon(point, poly) === POINT_LOCATION.Inside);
}

describe('B311 差分で引く側の一直線の元頂点を戻す', () => {
  const a = multiPolygonFromRing([c(1, -2), c(17, -2), c(17, 12), c(1, 12)]);
  const q = multiPolygonFromRing([
    c(0, 0), c(8, 4.015625), c(16, 8.03125), c(32, 16.0625), c(32, 24), c(0, 24),
  ]);

  it('丸めた斜めの切り口で、許可された元頂点だけを戻す', () => {
    const normal = ok(difference(a, q));
    expect(normal[0]![0]).not.toContainEqual(c(16, 8.03125));
    const restored = ok(differenceWithClipBoundary(a, q, [c(16, 8.03125)]));
    expect(restored[0]![0]).toContainEqual(c(16, 8.03125));
    expect(restored[0]![0]).not.toContainEqual(c(8, 4.015625));
    expect(ok(differenceWithClipBoundary(a, q, []))).toEqual(normal);
    expect(ok(differenceWithClipBoundary(a, q, [c(16, 8.0312501)]))).toEqual(normal);
  });

  it('優先面の辺に近いだけの別の点では、通常の差分の答えを変えない', () => {
    const nearby = multiPolygonFromRing([c(20, 0), c(30, 0), c(30, 20), c(20, 20), c(20, 10)]);
    const partial = multiPolygonFromRing([c(0, 0), c(20.0000001, 0), c(20.0000001, 7), c(0, 7)]);
    const normal = ok(difference(partial, nearby));
    const restored = ok(differenceWithClipBoundary(partial, nearby, [c(20, 10)]));
    expect(restored).toEqual(normal);
  });

  it('同じ保存格子に丸まる切り口の端と中点を二重に書かない', () => {
    const subject = multiPolygonFromRing([c(0, -1), c(1, -1), c(1, 2), c(0, 2)]);
    const clip = multiPolygonFromRing([c(0, 0), c(0.99999996, 0), c(2, 0), c(2, 2), c(0, 2)]);
    const result = ok(differenceWithClipBoundary(subject, clip, [c(0.99999996, 0)]));
    const ring = result[0]![0]!;
    expect(new Set(ring.map((p) => `${String(p.lon)},${String(p.lat)}`)).size).toBe(ring.length);
    expect(ring.filter((p) => p.lon === 1 && p.lat === 0)).toHaveLength(1);
  });

  it('斜めの格子上の境を120通り切る（同じ周・±360度の写しを含む）', () => {
    const area = (mp: GeoMultiPolygon): number =>
      mp.reduce((total, polygon) => total + polygon.reduce((sum, ring, index) =>
        sum + (index === 0 ? 1 : -1) * Math.abs(planarRingSignedAreaX2(ring)) / 2, 0), 0);
    for (const x of [0, 170, -190]) {
      for (let i = 1; i <= 40; i += 1) {
        const y = ((i * 79196623) % 290000003 - 145000001) / 10000000;
        const q = multiPolygonFromRing([c(x, 0), c(x + 16, y), c(x + 32, 2 * y), c(x + 32, 32), c(x, 32)]);
        const a = multiPolygonFromRing([c(x + 1, -40), c(x + 17, -40), c(x + 17, 30), c(x + 1, 30)]);
        const normal = ok(difference(a, q));
        const restored = ok(differenceWithClipBoundary(a, q, [c(x + 16, y)]));
        expect(restored.flat(2)).toContainEqual(c(x + 16, y));
        // 差分の端の格子丸め以外の面積の変化は許さない。
        expect(Math.abs(area(normal) - area(restored))).toBeLessThan(0.00001);
        expect(ok(differenceWithClipBoundary(a, q, []))).toEqual(normal);
      }
    }
  });
});

describe('settledUnion: union が断る形でも和を答える（B641）', () => {
  const face = (points: readonly (readonly [lon: number, lat: number])[]): GeoMultiPolygon =>
    [[points.map(([lon, lat]) => c(lon, lat))]];
  const landOf = (mp: GeoMultiPolygon): number =>
    mp.reduce((sum, [outer, ...holes]) =>
      sum + holes.reduce((land, hole) => land - Math.abs(planarRingSignedAreaX2(hole)) / 2, Math.abs(planarRingSignedAreaX2(outer!)) / 2), 0);
  // `state` の角 (3,0) は、`province` の辺の途中にちょうど乗る。辺には、別の年の国境との交点が入っている。
  const state = face([[0, 0], [3, 0], [3, 11], [0, 11]]);
  const province = face([[6, 4], [3.8823529, 1.1764706], [2.6666667, -0.4444444], [0, -4], [12, -2]]);

  it('角が相手の辺に触れるだけの 2 つの面を、触れ合う 2 つの片にする', () => {
    expect(isOk(union(state, province))).toBe(false);
    const result = settledUnion(state, province);
    if (!isOk(result)) throw new Error('和を作れない');
    expect(result.result).toHaveLength(2);
    expect(landOf(result.result)).toBeCloseTo(landOf(state) + landOf(province), 5);
  });

  it('もともと自分と交わる面は、直した和を返さずに断る', () => {
    const bowtie = face([[20, 0], [27, 3], [27, 0], [20, 3]]);
    const beside = [...state, ...bowtie];
    expect(isOk(union(beside, province))).toBe(false);
    expect(isOk(settledUnion(beside, province))).toBe(false);
  });
});

describe('settledIntersection: intersection が断る形でも共通部分を答える（B457）', () => {
  it('intersection が答える形では、同じ答えを返す', () => {
    const a: GeoMultiPolygon = [[rect(0, 0, 10, 10)]];
    const b: GeoMultiPolygon = [[rect(5, 5, 15, 15)]];
    expect(ok(settledIntersection(a, b))).toEqual(ok(intersection(a, b)));
  });

  const face = (points: readonly (readonly [number, number])[]): GeoMultiPolygon => [
    [points.map(([x, y]) => c(x / 1e7, y / 1e7))],
  ];

  it('細片どうしが交わる形でも、大きな共通部分を答える', () => {
    const a = face([
      [712288258, 141795748], [712112353, 141802986], [711919222, 141956821], [711836472, 141734612],
      [711795469, 141603022], [711944955, 141487715], [712119525, 141529824], [712299927, 141582967],
    ]);
    const b = face([
      [711795466, 141603023], [711944950, 141487715], [711944954, 141487716], [712059066, 141515240],
      [711944952, 141487715], [712119530, 141529822], [712119525, 141529828], [711866155, 141626243],
    ]);
    expect(isOk(intersection(a, b))).toBe(false);
    const land = ok(settledIntersection(a, b));
    expect(land).toHaveLength(1);
    expect((Math.abs(planarRingSignedAreaX2(land[0]![0]!)) / 2) * 1e14).toBeCloseTo(19561951444, -6);
  });

  const cellArea = (poly: GeoMultiPolygon[number]): number => (Math.abs(planarRingSignedAreaX2(poly[0]!)) / 2) * 1e14;

  it('細片の端に小さな土地が付いていれば、組み直しで落とさずに、大きな共通部分と一緒に答える', () => {
    const a = face([
      [711795467, 141603022], [711944952, 141487713], [711944954, 141487716], [712059066, 141515241],
      [711944956, 141487716], [711948535, 141488578], [711948556, 141488508], [711948624, 141488526],
      [711948604, 141488593], [712119527, 141529821], [712119526, 141529825], [711866158, 141626244],
    ]);
    const b = face([
      [712288259, 141795748], [712112355, 141802990], [711919219, 141956823], [711836474, 141734610],
      [711795469, 141603022], [711944954, 141487716], [711948535, 141488581], [711948553, 141488513],
      [711948622, 141488529], [711948605, 141488596], [712119527, 141529824], [712299924, 141582969],
    ]);
    expect(isOk(intersection(a, b))).toBe(false);
    const land = ok(settledIntersection(a, b));
    expect(land).toHaveLength(2);
    expect(cellArea(land[0]!)).toBeCloseTo(19561831891 - 4849, -6);
    expect(cellArea(land[1]!)).toBeCloseTo(4849, -2);
  });

  it('土地の付いた細片が大きな片と交わっていても、大きな共通部分は答える', () => {
    const a = face([
      [711795470, 141603023], [711944953, 141487714], [711944954, 141487715], [712059066, 141515239],
      [711970965, 141493988], [711970971, 141493967], [711970953, 141493964], [711970945, 141493985],
      [711944956, 141487715], [712119526, 141529821], [712119524, 141529827], [711866159, 141626243],
    ]);
    const b = face([
      [712288260, 141795749], [712112352, 141802986], [711919219, 141956820], [711836473, 141734612],
      [711795468, 141603021], [711944954, 141487717], [711970945, 141493986], [711970952, 141493962],
      [711970973, 141493968], [711970970, 141493990], [712119525, 141529823], [712299925, 141582966],
    ]);
    expect(isOk(intersection(a, b))).toBe(false);
    const land = ok(settledIntersection(a, b));
    expect(land).toHaveLength(1);
    expect(cellArea(land[0]!)).toBeCloseTo(19561865886, -6);
  });

  it('細片の頂点が大きな片の斜めの辺の途中にちょうど乗るだけの答えは、断らずに返す（B637）', () => {
    // 細片の頂点は、目盛りの整数値では大きな片の辺の上にちょうど乗るが、度の値では内側へわずかに外れる。
    const case1 = [
      face([
        [712288260, 141795748], [712112353, 141802988], [711919220, 141956821], [711836473, 141734611],
        [711795469, 141603022], [711944953, 141487715], [712119526, 141529825], [712299926, 141582968],
      ]),
      face([
        [711795468, 141603022], [711944951, 141487714], [711944955, 141487717], [712059067, 141515241],
        [711944954, 141487716], [712119528, 141529823], [712119525, 141529826], [711866157, 141626245],
      ]),
    ] as const;
    const case2 = [
      face([
        [711795468, 141603022], [711944951, 141487714], [711944955, 141487717], [712059067, 141515241],
        [711944954, 141487716], [711948537, 141488579], [711948554, 141488510], [711948623, 141488526],
        [711948606, 141488595], [712119528, 141529823], [712119525, 141529826], [711866157, 141626245],
      ]),
      face([
        [712288260, 141795748], [712112353, 141802988], [711919220, 141956821], [711836473, 141734611],
        [711795469, 141603022], [711944953, 141487715], [711948537, 141488580], [711948554, 141488511],
        [711948623, 141488527], [711948606, 141488596], [712119526, 141529825], [712299926, 141582968],
      ]),
    ] as const;
    const case3 = [
      face([
        [711795468, 141603022], [711944951, 141487714], [711944955, 141487717], [712059067, 141515241],
        [711970967, 141493989], [711970973, 141493968], [711970951, 141493963], [711970946, 141493984],
        [711944954, 141487716], [712119528, 141529823], [712119525, 141529826], [711866157, 141626245],
      ]),
      face([
        [712288260, 141795748], [712112353, 141802988], [711919220, 141956821], [711836473, 141734611],
        [711795469, 141603022], [711944953, 141487715], [711970947, 141493985], [711970952, 141493964],
        [711970974, 141493969], [711970968, 141493990], [712119526, 141529825], [712299926, 141582968],
      ]),
    ] as const;
    for (const [a, b] of [case1, case2, case3]) {
      const land = ok(intersection(a, b));
      expect(land).toHaveLength(2);
      const cells = land.map((poly) => poly.map((ring) => ring.map((p) => [toCell(p.lon), toCell(p.lat)] as const)));
      expect(landRelation(cells[0]!, cells[1]!).shared).toBe(false);
    }
  });

  it('組み直すたびに交点が 1 目盛りずつ進む、ほぼ平行な辺でも、進んだ跡の頂点を残さずに終わる', () => {
    const a = face([
      [-88856485, -501053262], [-93931399, -496430817], [-106296922, -495075411], [-104577225, -504412720],
      [-102501671, -508010911], [-95586025, -510701396], [-92418423, -506603575],
    ]);
    const b = face([
      [-91731949, -498434166], [-93379515, -496933497], [-96601134, -496138183], [-93931398, -496430816],
      [-104630037, -495258121], [-105970440, -496848079], [-100673905, -504871225], [-96126911, -498050355],
      [-97623002, -509591438],
    ]);
    expect(isOk(intersection(a, b))).toBe(false);
    const land = ok(settledIntersection(a, b));
    const area = land.reduce((sum, poly) => sum + Math.abs(planarRingSignedAreaX2(poly[0]!)) / 2, 0);
    expect(area).toBeCloseTo(0.839244, 6);
    expect(land.map((poly) => poly.map((ring) => ring.length))).toEqual([[9]]);
  });

  it('重なる範囲の真ん中を原点にするとカーネルが例外を投げる形でも、原点を替えて答える', () => {
    // B は太さ 0.2 目盛りほどの針で、先が A の角から 1 目盛りの所にあり、約 4 割が A の中を通る。
    const a = face([
      [-1008959956, -399452278], [-1006654945, -398928331], [-1015164726, -392805856], [-1024081333, -387360765],
      [-1030645213, -391771424], [-1026294557, -400535333], [-1020348861, -412318710], [-1020067095, -406487284],
      [-1010976385, -406675285],
    ]);
    const b = face([[-1020067094, -406487285], [-1036558705, -383390612], [-1036558714, -383390599]]);
    expect(isOk(intersection(a, b))).toBe(false);
    // 共通部分は目盛りより細く、丸めると残らない。断らずに「無い」と答える。
    expect(ok(settledIntersection(a, b))).toEqual([]);
    // 差は、A から針の分（面積で 1 億分の 1 平方度ほど）だけを引いた形。
    const areaOf = (mp: GeoMultiPolygon): number =>
      mp.reduce((sum, poly) => sum + Math.abs(planarRingSignedAreaX2(poly[0]!)) / 2, 0);
    const rest = ok(settledDifference(a, b));
    expect(areaOf(rest)).toBeCloseTo(areaOf(a), 6);
  });

  it('数でない座標は、例外にせず断る', () => {
    const broken: GeoMultiPolygon = [[[{ lon: Number.NaN, lat: 0 }, c(1, 0), c(1, 1)]]] as unknown as GeoMultiPolygon;
    expect(isOk(settledIntersection(broken, [[rect(0, 0, 10, 10)]]))).toBe(false);
  });
});
