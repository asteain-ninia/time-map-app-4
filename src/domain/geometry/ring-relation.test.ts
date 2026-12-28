import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { GRID_SKEWS, landRelation, makeGenerator, type Point } from '../lattice-rings.arbitraries';
import { rect } from './arbitraries';
import { isMultiPolygonValid } from './invariants';
import { pointInPolygon, POINT_LOCATION } from './predicates';
import { QUANTIZE_SCALE } from './quantize';
import {
  landsOverlap,
  RING_CONTAINMENT,
  ringContainment,
  ringLiesWithinRing,
  ringStrictlyContains,
  sharesEdgeOnSameSide,
  shiftCellRing,
  toCellRing,
  type CellRing,
} from './ring-relation';
import type { GeoRing } from './types';

const c = createCoordinate;
const CELL = 1 / QUANTIZE_SCALE;
const overlap = (a: GeoRing, b: GeoRing): boolean => landsOverlap([toCellRing(a)], [toCellRing(b)]);

describe('ringStrictlyContains (boundary-robust nesting — U06 holes / U26 re-parenting)', () => {
  const outer = rect(0, 0, 20, 20);

  it('a fully-interior inner ring is contained', () => {
    expect(ringStrictlyContains(outer, rect(5, 5, 10, 10))).toBe(true);
  });

  it('an inner ring whose vertices are all outside is not contained', () => {
    expect(ringStrictlyContains(outer, rect(30, 30, 5, 5))).toBe(false);
  });

  // Regression for the split re-parenting bug: a probe over only inner[0] is
  // fragile because, after a split, a seam vertex of a genuinely-nested enclave/
  // hole frequently lands exactly ON the candidate's shared boundary, where
  // pointInPolygon returns Boundary (not Inside). A lone inner[0] probe would
  // then report "not contained" and nestRingsByContainment would mis-promote the
  // ring to a top-level territory (FR-91). The robust predicate must still see
  // the ring as contained because it has real interior strictly inside.
  it('an inner ring nested but with its FIRST vertex ON the outer boundary is contained', () => {
    // inner[0] == (0,5) sits exactly on the outer's left edge (a seam vertex);
    // the rest of the ring lies strictly inside the outer. pointInPolygon(inner[0])
    // is Boundary, so the old inner[0]-only probe wrongly returned false.
    const inner = [c(0, 5), c(10, 5), c(10, 15), c(0, 15)];
    expect(pointInPolygon(inner[0]!, [outer])).toBe(POINT_LOCATION.Boundary);
    expect(ringStrictlyContains(outer, inner)).toBe(true);
  });

  it('an inner ring sharing an entire edge with the outer (all-on-boundary-on-one-side) is still contained', () => {
    // Two vertices ride the outer's left edge; the ring still has real interior
    // strictly inside, so it is contained despite the shared seam edge.
    const inner = [c(0, 4), c(0, 16), c(8, 16), c(8, 4)];
    expect(ringStrictlyContains(outer, inner)).toBe(true);
  });

  it('a degenerate ring lying entirely ON the outer boundary is NOT contained (no real interior)', () => {
    // A sliver collapsed onto the outer's left edge has zero interior inside.
    const degenerate = [c(0, 4), c(0, 8), c(0, 12)];
    expect(ringStrictlyContains(outer, degenerate)).toBe(false);
  });

  it('an inner ring that dips out through a concave notch is NOT contained', () => {
    // C-shaped (concave) outer with a notch cut into its right side; an inner ring
    // straddles the notch mouth so an edge stretch runs outside the outer solid.
    const notched = [
      c(0, 0),
      c(20, 0),
      c(20, 8),
      c(12, 10),
      c(20, 12),
      c(20, 20),
      c(0, 20),
    ];
    const straddling = rect(10, 9, 6, 2); // crosses the notch mouth into empty space
    expect(ringStrictlyContains(notched, straddling)).toBe(false);
  });
});

describe('ringLiesWithinRing（面積の無い輪が外周の中に居るか、B409）', () => {
  it('外周の境界上に乗る一直線の輪は、中に居ると読む', () => {
    // ringStrictlyContains は実のある内側が無いので偽だが、面積の無い穴を
    // 捨ててよいかの判定では「はみ出していない」ことが要る。
    const onBoundary = [c(0, 4), c(0, 8), c(0, 12)];
    expect(ringLiesWithinRing(rect(0, 0, 20, 20), onBoundary)).toBe(true);
    expect(ringStrictlyContains(rect(0, 0, 20, 20), onBoundary)).toBe(false);
  });

  it('凹んだ外周の切り欠きをまたぐ一直線の輪は、中に居ないと読む', () => {
    // 頂点も辺の中点も全部内側だが、辺の途中が切り欠き（2 < x < 3）の外を
    // 通る。頂点と中点だけを見る判定では見落とす形。
    const notched = [
      c(0, 0), c(10, 0), c(10, 10), c(3, 10), c(3, 2), c(2, 2), c(2, 10), c(0, 10),
    ];
    const straddling = [c(1, 5), c(6, 5), c(9, 5)];
    expect(ringLiesWithinRing(notched, straddling)).toBe(false);
  });

  it('外周の外に離れた輪は、中に居ないと読む', () => {
    expect(ringLiesWithinRing(rect(0, 0, 10, 10), [c(20, 20), c(21, 23), c(23, 29)])).toBe(false);
  });
});

describe('ringContainment・landsOverlap（輪の縁を接点で割って、どちら側を通るかを見る）', () => {
  const lShape = [c(0, 0), c(10, 0), c(10, 4), c(4, 4), c(4, 10), c(0, 10)];

  it('両端が相手の縁の上にあって凹みの外を通る辺を持つ輪は、収まっていない', () => {
    const chord = [c(2, 2), c(8, 4), c(4, 8)];
    expect(ringContainment(toCellRing(lShape), toCellRing(chord))).toBe(RING_CONTAINMENT.Outside);
  });

  it('交差する輪と、丸ごと外にある輪を区別する', () => {
    const square = toCellRing(rect(0, 0, 10, 10));
    expect(ringContainment(square, toCellRing(rect(5, 5, 10, 10)))).toBe(RING_CONTAINMENT.Crosses);
    expect(ringContainment(square, toCellRing(rect(20, 20, 5, 5)))).toBe(RING_CONTAINMENT.Outside);
    expect(ringContainment(square, square)).toBe(RING_CONTAINMENT.Within);
  });

  it('頂点が全部相手の縁の上にあって相手を横切る輪は、重なっている', () => {
    expect(overlap(rect(0, 0, 10, 10), [c(5, 0), c(10, 5), c(0, 5)])).toBe(true);
    expect(overlap([c(5, 0), c(10, 5), c(0, 5)], rect(0, 0, 10, 10))).toBe(true);
  });

  it('許容の幅を持たない: 1 目盛りだけのはみ出しと重なりも見つける', () => {
    const square = rect(0, 0, 10, 10);
    const outBy = (cells: number): GeoRing => [c(2, 2), c(10 + cells * CELL, 5), c(2, 8)];
    expect(ringLiesWithinRing(square, outBy(0))).toBe(true);
    expect(ringLiesWithinRing(square, outBy(1))).toBe(false);
    const besideBy = (cells: number): GeoRing => [c(10 - cells * CELL, 5), c(15, 2), c(15, 8)];
    expect(overlap(square, besideBy(0))).toBe(false);
    expect(overlap(square, besideBy(1))).toBe(true);
    // 相手の縁の上の 2 点を結ぶ辺が、1 目盛りより浅く内側を通る。
    const dented = [c(0, 0), c(10, 0), c(10, 10), c(5, 10 + CELL), c(0, 10)];
    expect(overlap(dented, [c(0, 10), c(10, 10), c(5, 20)])).toBe(true);
  });

  it('1 周以上ずれた位置の経度でも、目盛りの整数のまま比べられる', () => {
    const turn = 360 * QUANTIZE_SCALE;
    const west = toCellRing([c(170.1, 0.3), c(179.7, 3.3), c(170.1, 6.3)]);
    const east = toCellRing([c(179.7, 3.3), c(170.1, 6.3), c(179.7, 9.3)]);
    for (const turns of [-2, -1, 0, 1, 2]) {
      const [a, b] = [shiftCellRing(west, turns * turn), shiftCellRing(east, turns * turn)];
      expect(landsOverlap([a], [b])).toBe(false);
      expect(landsOverlap([a], [a])).toBe(true);
      expect(landsOverlap([a], [shiftCellRing(b, -1)])).toBe(true);
    }
  });
});

/** `a` と `h` が辺の一部を共有するか。穴が外周と辺を共有する多角形は、{@link landsOverlap} の注記のとおり正解と違うことがある。 */
function sharesRun(a: readonly Point[], h: readonly Point[]): boolean {
  return a.some((p, i) => {
    const q = a[(i + 1) % a.length] ?? p;
    const side = (z: Point): number => (q[0] - p[0]) * (z[1] - p[1]) - (q[1] - p[1]) * (z[0] - p[0]);
    const k = p[0] === q[0] ? 1 : 0;
    return h.some((r, j) => {
      const s = h[(j + 1) % h.length] ?? r;
      if (side(r) !== 0 || side(s) !== 0) return false;
      return Math.min(Math.max(p[k], q[k]), Math.max(r[k], s[k])) > Math.max(Math.min(p[k], q[k]), Math.min(r[k], s[k]));
    });
  });
}

describe('輪の関係 == 土地の重なりで決めた正解（固定した種の乱数の形。B635・B636・B637）', () => {
  const FRAME: readonly Point[] = [[-20, -20], [40, -20], [40, 40], [-20, 40]];
  const PLACES = [{ name: '整数の座標', place: (p: Point): Point => p }, ...GRID_SKEWS];

  it.each(PLACES)('$name', ({ place }) => {
    const g = makeGenerator(20261226);
    const geo = (ring: readonly Point[]): GeoRing => ring.map((p) => c(...place(p)));
    const mismatches: string[] = [];
    const seen: Record<string, number> = {};
    const check = (what: string, got: boolean, truth: boolean, rings: unknown): void => {
      seen[`${what} ${truth ? 'はい' : 'いいえ'}`] = (seen[`${what} ${truth ? 'はい' : 'いいえ'}`] ?? 0) + 1;
      if (got !== truth) mismatches.push(`${what}: 答え=${got} 正解=${truth} ${JSON.stringify(rings)}`);
    };
    for (let i = 0; i < 1500; i += 1) {
      const a = g.freeRing();
      const b = g.rnd() < 0.85 ? g.derivedRing(a) : g.freeRing();
      const land = landRelation([a], [b]);
      check('片どうしが重なる', !isMultiPolygonValid([[geo(a)], [geo(b)]]), land.shared, [a, b]);
      check('穴どうしが重なる', !isMultiPolygonValid([[geo(FRAME), geo(a), geo(b)]]), land.shared, [a, b]);
      check('収まる', ringLiesWithinRing(geo(a), geo(b)), !land.onlyB, [a, b]);
      check('内側を持って収まる', ringStrictlyContains(geo(a), geo(b)), !land.onlyB && land.onlyA, [a, b]);

      const hole = g.derivedRing(a);
      const other = g.derivedRing(g.rnd() < 0.7 ? hole : a);
      if (landRelation([hole], [a]).onlyA || sharesRun(a, hole)) continue;
      const holed = landRelation([a, hole], [other]);
      check('穴のある片と重なる', !isMultiPolygonValid([[geo(a), geo(hole)], [geo(other)]]), holed.shared, [a, hole, other]);
      check('穴のある片と重なる', !isMultiPolygonValid([[geo(other)], [geo(a), geo(hole)]]), holed.shared, [other, a, hole]);
    }
    expect(mismatches).toEqual([]);
    // 乱数の形が片寄っていないこと（どちらの答えも十分に出ている）。
    expect(Object.keys(seen)).toHaveLength(10);
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(10);
  });
});

describe('細長い輪の向き（面積の 2 倍が倍精度の丸めに埋もれる形）', () => {
  // 目盛りで測った面積の 2 倍がちょうど 1 の三角形。積はどちらも 1e16 ほどで、倍精度で引くと 0 になる。
  const sliver: GeoRing = [c(0, 0), c(10, 9.9999999), c(10.0000001, 10)];

  it('同じ形の 2 枚は、頂点の回る向きと始まりの頂点によらず重なる', () => {
    const copies = [0, 1, 2].flatMap((k) => {
      const turned = [...sliver.slice(k), ...sliver.slice(0, k)];
      return [turned, [...turned].reverse()];
    });
    for (const a of copies) for (const b of copies) expect(overlap(a, b)).toBe(true);
    expect(isMultiPolygonValid([[sliver], [sliver]])).toBe(false);
  });

  it('辺が 100 度を超える輪でも、同じ形の 2 枚は重なる', () => {
    // 目盛りの整数が隣り合うフィボナッチ数なので、面積の 2 倍はちょうど 1。
    const long: GeoRing = [c(0, 0), c(113.490317, 70.1408733), c(70.1408733, 43.3494437)];
    for (const a of [long, [...long].reverse()]) {
      for (const b of [long, [...long].reverse()]) expect(overlap(a, b)).toBe(true);
    }
  });

  it('長い辺を共有して反対側にある三角形とは重ならない', () => {
    const across: GeoRing = [c(0, 0), c(10, 9.9999999), c(10, 0)];
    for (const a of [sliver, [...sliver].reverse()]) {
      for (const b of [across, [...across].reverse()]) expect(overlap(a, b)).toBe(false);
    }
  });
});

describe('空の輪・頂点の少ない輪・面積の無い輪（M24 変異検査）', () => {
  const square = rect(0, 0, 10, 10);

  it('空の多角形・空の輪とは重ならない（渡す順によらない）', () => {
    const land = [toCellRing(square)];
    expect(landsOverlap([], land)).toBe(false);
    expect(landsOverlap(land, [])).toBe(false);
    expect(landsOverlap([toCellRing([])], land)).toBe(false);
    expect(landsOverlap(land, [toCellRing([])])).toBe(false);
  });

  it('頂点が 2 つしかない輪は、相手の中にあっても内側を持って収まらない', () => {
    expect(ringStrictlyContains(square, [c(2, 2), c(8, 8)])).toBe(false);
    expect(ringStrictlyContains([c(2, 2), c(8, 8)], square)).toBe(false);
  });

  it('面積の無い一直線の輪は、辺を共有していても同じ側に内側を持たない', () => {
    const flat = toCellRing([c(0, 0), c(5, 0), c(10, 0)]);
    const cellSquare = toCellRing(square);
    expect(sharesEdgeOnSameSide(flat, cellSquare)).toBe(false);
    expect(sharesEdgeOnSameSide(cellSquare, flat)).toBe(false);
  });
});

describe('接点を辺の始点からの距離で並べる（M24 変異検査）', () => {
  // 下辺が 3 つの塊に分かれた外周。内側の輪の辺は東の塊の角 (10, 0) から西へ進み、塊の下辺をなぞる
  // 区間と、塊と塊の間の外を通る区間を交互に通る。接点の並びが始点からの距離順でないと、外を通る
  // 区間がなぞる区間に紛れて見落とされる。
  const outer: [number, number][] = [
    [-30, 0], [-20, 0], [-20, 8], [-18, 8], [-18, 0], [0, 0],
    [0, 8], [10, 8], [10, 0], [20, 0], [20, 10], [-30, 10],
  ];
  const inner: [number, number][] = [[15, 5], [10, 0], [-30, 0], [-25, 5], [-25, 9], [15, 9]];

  it('西へ進む辺が塊の間の外を通れば、収まっていない', () => {
    const geo = (pts: [number, number][]): GeoRing => pts.map(([x, y]) => c(x, y));
    expect(ringContainment(toCellRing(geo(outer)), toCellRing(geo(inner)))).toBe(
      RING_CONTAINMENT.Outside,
    );
  });

  it('南へ進む辺でも同じ（全体を 90 度回した形）', () => {
    const geo = (pts: [number, number][]): GeoRing => pts.map(([x, y]) => c(y, -x));
    expect(ringContainment(toCellRing(geo(outer)), toCellRing(geo(inner)))).toBe(
      RING_CONTAINMENT.Outside,
    );
  });
});

describe('細長い輪の向き: 倍精度の面積が逆の符号になる形（M24 変異検査）', () => {
  // u と v は行列式が 1 の目盛りのベクトル。輪 0, u+v, 2u+2v, 2u, 2u+v の面積の
  // 2 倍はちょうど -2（時計回り）だが、倍精度の靴紐公式では +16 になる。誤差の
  // 上限より小さいので、BigInt で計算し直して初めて向きが分かる。
  const u: [number, number] = [131255692, 145725697];
  const v: [number, number] = [21742067, 24138975];
  const cellRing = (pts: [number, number][]): CellRing => {
    const cells = pts.map(([lon, lat]) => ({ lon, lat }));
    return {
      cells,
      box: {
        west: Math.min(...cells.map((p) => p.lon)),
        east: Math.max(...cells.map((p) => p.lon)),
        south: Math.min(...cells.map((p) => p.lat)),
        north: Math.max(...cells.map((p) => p.lat)),
      },
    };
  };

  it('辺 0 から u+v を同じ向きに共有し、内側が同じ側にある輪とは重なる', () => {
    const sliver = cellRing([
      [0, 0],
      [u[0] + v[0], u[1] + v[1]],
      [2 * u[0] + 2 * v[0], 2 * u[1] + 2 * v[1]],
      [2 * u[0], 2 * u[1]],
      [2 * u[0] + v[0], 2 * u[1] + v[1]],
    ]);
    const beside = cellRing([
      [0, 0],
      [u[0] + v[0], u[1] + v[1]],
      [1000000, 0],
    ]);
    expect(sharesEdgeOnSameSide(sliver, beside)).toBe(true);
  });
});
