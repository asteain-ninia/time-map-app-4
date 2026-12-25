import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { rect } from './arbitraries';
import {
  POINT_LOCATION,
  SEGMENT_RELATION,
  locatePointInMultiPolygon,
  pointInPolygon,
  ringHasZeroLengthEdge,
  ringHasNoArea,
  ringIsCollinear,
  ringSelfCrossingCount,
  ringSelfIntersects,
  ringZeroLengthEdgeCount,
  ringEdgeRunsOnSide,
  ringLiesWithinRing,
  ringStrictlyContains,
  segmentsIntersect,
} from './predicates';
import { QUANTIZE_SCALE } from './quantize';
import type { GeoMultiPolygon, GeoPolygon } from './types';

const c = createCoordinate;

describe('pointInPolygon (acceptance criterion 3, holes + boundary)', () => {
  // 20x20 square with a central 4x4 hole.
  const outer = rect(0, 0, 20, 20);
  const hole = rect(8, 8, 4, 4);
  const polygon: GeoPolygon = [outer, hole];

  it('interior point is inside', () => {
    expect(pointInPolygon(c(2, 2), polygon)).toBe(POINT_LOCATION.Inside);
  });

  it('exterior point is outside', () => {
    expect(pointInPolygon(c(-5, -5), polygon)).toBe(POINT_LOCATION.Outside);
  });

  it('point inside the hole is outside', () => {
    expect(pointInPolygon(c(10, 10), polygon)).toBe(POINT_LOCATION.Outside);
  });

  it('point on the outer edge is boundary (explicit convention)', () => {
    expect(pointInPolygon(c(0, 5), polygon)).toBe(POINT_LOCATION.Boundary);
  });

  it('point on the hole edge is boundary', () => {
    expect(pointInPolygon(c(8, 10), polygon)).toBe(POINT_LOCATION.Boundary);
  });

  it('point on a vertex is boundary', () => {
    expect(pointInPolygon(c(0, 0), polygon)).toBe(POINT_LOCATION.Boundary);
  });
});

describe('locatePointInMultiPolygon（多角形の集まりに対する点の分類）', () => {
  // 穴のある四角と、その右に辺で接する四角（x = 20 の辺を共有）と、離れた四角。
  const holed: GeoPolygon = [rect(0, 0, 20, 20), rect(8, 8, 4, 4)];
  const touching: GeoPolygon = [rect(20, 0, 10, 20)];
  const apart: GeoPolygon = [rect(50, 0, 10, 10)];
  const mp: GeoMultiPolygon = [holed, touching, apart];

  it('どれか 1 つの多角形の内側なら内側（先頭の多角形でなくてもよい）', () => {
    expect(locatePointInMultiPolygon(c(2, 2), mp)).toBe(POINT_LOCATION.Inside);
    expect(locatePointInMultiPolygon(c(25, 5), mp)).toBe(POINT_LOCATION.Inside);
    expect(locatePointInMultiPolygon(c(55, 5), mp)).toBe(POINT_LOCATION.Inside);
  });

  it('内側が無く、どれかの縁の上なら縁（2 つの多角形が共有する辺・穴の縁も）', () => {
    expect(locatePointInMultiPolygon(c(0, 5), mp)).toBe(POINT_LOCATION.Boundary);
    expect(locatePointInMultiPolygon(c(20, 5), mp)).toBe(POINT_LOCATION.Boundary);
    expect(locatePointInMultiPolygon(c(8, 10), mp)).toBe(POINT_LOCATION.Boundary);
    expect(locatePointInMultiPolygon(c(60, 10), mp)).toBe(POINT_LOCATION.Boundary);
  });

  it('ある多角形の縁の上でも、別の多角形の内側なら内側（並びによらない）', () => {
    const cover: GeoPolygon = [rect(15, -5, 10, 30)];
    expect(locatePointInMultiPolygon(c(20, 5), [holed, cover])).toBe(POINT_LOCATION.Inside);
    expect(locatePointInMultiPolygon(c(20, 5), [cover, holed])).toBe(POINT_LOCATION.Inside);
  });

  it('どの多角形の内側でも縁の上でもなければ外（穴の中・空の集まりも）', () => {
    expect(locatePointInMultiPolygon(c(40, 5), mp)).toBe(POINT_LOCATION.Outside);
    expect(locatePointInMultiPolygon(c(10, 10), mp)).toBe(POINT_LOCATION.Outside);
    expect(locatePointInMultiPolygon(c(1, 1), [])).toBe(POINT_LOCATION.Outside);
  });
});

describe('predicates are robust against float residue / vertex order (Codex反例)', () => {
  // (.2,.4) is exactly on the segment (.1,.1)-(.3,.7); the naive float cross
  // product returns ~6.9e-18 (not 0) AND flips sign when a,b are swapped, which
  // made the result orientation-dependent. With the robust orientation it must be
  // boundary for BOTH vertex orders of a ring sharing that edge.
  it('a collinear grid point is classified boundary regardless of ring winding', () => {
    const ringCCW = [c(0.1, 0.1), c(0.3, 0.7), c(0.0, 0.7)];
    const ringCW = [c(0.0, 0.7), c(0.3, 0.7), c(0.1, 0.1)];
    const p = c(0.2, 0.4);
    expect(pointInPolygon(p, [ringCCW])).toBe(POINT_LOCATION.Boundary);
    expect(pointInPolygon(p, [ringCW])).toBe(POINT_LOCATION.Boundary);
  });

  it('a segment passing through (.2,.4) on (.1,.1)-(.3,.7) is not reported disjoint', () => {
    // A short segment that touches the line exactly at the on-line point.
    const r = segmentsIntersect(c(0.2, 0.4), c(0.5, 0.4), c(0.1, 0.1), c(0.3, 0.7));
    expect(r.relation).not.toBe(SEGMENT_RELATION.Disjoint);
  });
});

describe('segmentsIntersect (acceptance criterion 3 / FR-26 / 教訓5.38)', () => {
  it('proper crossing reports a point', () => {
    const r = segmentsIntersect(c(0, 0), c(10, 10), c(0, 10), c(10, 0));
    expect(r.relation).toBe(SEGMENT_RELATION.Proper);
    expect(r.point).toEqual(c(5, 5));
  });

  it('disjoint segments do not intersect', () => {
    expect(segmentsIntersect(c(0, 0), c(1, 1), c(5, 5), c(6, 6)).relation).toBe(
      SEGMENT_RELATION.Disjoint,
    );
  });

  it('endpoint touch is distinguished from a proper crossing', () => {
    const r = segmentsIntersect(c(0, 0), c(5, 5), c(5, 5), c(10, 0));
    expect(r.relation).toBe(SEGMENT_RELATION.Endpoint);
    expect(r.point).toEqual(c(5, 5));
  });

  it('ほぼ平行に交わる 2 本でも、交点は有限で両方の線分の箱の中にある（素朴な分母は 0 に丸まる）', () => {
    // 4 つの向きの符号は厳密に互い違い（本当に交わっている）だが、交点の式の分母を浮動小数でそのまま
    // 計算すると 0 になる組。直す前は交点が無限大になり、量子化が RangeError を投げた。
    const p1 = c(1.999995107238579, 1.3000066052279182);
    const p2 = c(0.3349851975199296, 3.547769983348095);
    const p3 = c(2, 1.3);
    const p4 = c(0, 4);
    const tol = 1e-7; // 量子化の格子 1 つ
    // 入力の倍精度の値から分数で厳密に求めて格子へ丸めた交点。
    expect(segmentsIntersect(p1, p2, p3, p4).point).toEqual(c(1.4598481, 2.0292051));
    // 引数の順を入れ替えた呼び方も同じ性質を満たす。
    const calls = [
      [p1, p2, p3, p4],
      [p3, p4, p1, p2],
      [p2, p1, p4, p3],
    ] as const;
    for (const [a1, a2, b1, b2] of calls) {
      const r = segmentsIntersect(a1, a2, b1, b2);
      expect(r.relation).toBe(SEGMENT_RELATION.Proper);
      const pt = r.point!;
      // 比は厳密に求めるので、どちらの線分の上で測っても同じ格子の点になる。
      expect(pt).toEqual(segmentsIntersect(p1, p2, p3, p4).point);
      for (const [a, b] of [[p1, p2], [p3, p4]] as const) {
        expect(pt.lon).toBeGreaterThanOrEqual(Math.min(a.lon, b.lon) - tol);
        expect(pt.lon).toBeLessThanOrEqual(Math.max(a.lon, b.lon) + tol);
        expect(pt.lat).toBeGreaterThanOrEqual(Math.min(a.lat, b.lat) - tol);
        expect(pt.lat).toBeLessThanOrEqual(Math.max(a.lat, b.lat) + tol);
      }
    }
  });

  it('格子の上の 4 点がほぼ平行に交わるとき、交点は厳密な位置に出て、引数の順で変わらない', () => {
    // 向きの値（orient2d）は符号だけが厳密で、大きさは丸めを含む。その比で交点を求めると経度が
    // 28.15 や 28.69 になり、座標の差の積で割る素朴な式でも 26.975 になる（GPT の審査の例）。
    // 入力の倍精度の値から厳密に求めた交点は、経度 26.9624162。
    const a1 = c(9.3, -5.321);
    const a2 = c(49.7, -4.109);
    const b1 = c(1.3, -5.561);
    const b2 = c(60, -3.8);
    const r = segmentsIntersect(a1, a2, b1, b2);
    expect(r.relation).toBe(SEGMENT_RELATION.Proper);
    expect(r.point).toEqual(c(26.9624162, -4.7911275));
    expect(segmentsIntersect(b1, b2, a1, a2).point).toEqual(r.point);
    expect(segmentsIntersect(a2, a1, b2, b1).point).toEqual(r.point);
    expect(segmentsIntersect(b2, b1, a1, a2).point).toEqual(r.point);
  });

  it('交点が格子の境目の近くに来ても、線分の向きや順で格子 1 つぶん変わらない', () => {
    // 期待値は、入力の倍精度の値から分数で厳密に求めて格子へ丸めたもの（GPT の審査の例）。
    const cases = [
      { a: [c(0, 0), c(0.0000415, 0)], b: [c(0, -1 / 128), c(0.0000415, 829 / 128)], at: c(0, 0) },
      { a: [c(-1, 0), c(1.0000001, 0)], b: [c(-1, -1), c(1.0000001, 1)], at: c(1e-7, 0) },
    ] as const;
    for (const { a, b, at } of cases) {
      expect(segmentsIntersect(a[0], a[1], b[0], b[1]).point).toEqual(at);
      expect(segmentsIntersect(a[1], a[0], b[0], b[1]).point).toEqual(at);
      expect(segmentsIntersect(b[0], b[1], a[0], a[1]).point).toEqual(at);
      expect(segmentsIntersect(b[1], b[0], a[1], a[0]).point).toEqual(at);
    }
  });

  it('向きの計算が桁落ちで符号を誤るほど小さい線分でも、例外にならず、交差としない', () => {
    // orient2d は積が非正規化数になると符号を保証しない。下の 2 組は、向きの符号だけを見ると交差に
    // 見えるが、厳密には平行（1 組目）・同じ側（2 組目）である（GPT の審査の例）。
    const u = 2 ** -52;
    const s = 2 ** -537;
    const m = Number.MIN_VALUE;
    const parallel = [
      c((1.25 - u) * s, (3.25 + 2 * u) * s),
      c((0.25 + 3 * u) * s, (1.25 - 6 * u) * s),
      c((-1.25 + 8 * u) * s, (-1.75 - 16 * u) * s),
      c((-0.25 + 4 * u) * s, (0.25 - 8 * u) * s),
    ] as const;
    const sameSide = [
      c(29.5 + 16 * u, 12 * m),
      c(14.5 - 8 * u, 6 * m),
      c(2 - 3 * u, m),
      c(32 - 16 * u, 13 * m),
    ] as const;
    for (const [q1, q2, q3, q4] of [parallel, sameSide]) {
      expect(segmentsIntersect(q1, q2, q3, q4).relation).not.toBe(SEGMENT_RELATION.Proper);
    }
  });

  it('collinear overlap is its own case', () => {
    const r = segmentsIntersect(c(0, 0), c(10, 0), c(5, 0), c(15, 0));
    expect(r.relation).toBe(SEGMENT_RELATION.Collinear);
    expect(r.point).toBeUndefined();
  });

  it('collinear end-to-end touch is an endpoint, not an overlap', () => {
    const r = segmentsIntersect(c(0, 0), c(5, 0), c(5, 0), c(10, 0));
    expect(r.relation).toBe(SEGMENT_RELATION.Endpoint);
  });
});

describe('ringSelfIntersects (acceptance criterion 3)', () => {
  it('a simple rectangle does not self-intersect', () => {
    expect(ringSelfIntersects(rect(0, 0, 10, 10))).toBe(false);
  });

  it('a bowtie self-intersects', () => {
    const bowtie = [c(0, 0), c(10, 10), c(10, 0), c(0, 10)];
    expect(ringSelfIntersects(bowtie)).toBe(true);
  });

  it('a triangle does not self-intersect', () => {
    expect(ringSelfIntersects([c(0, 0), c(10, 0), c(5, 10)])).toBe(false);
  });
});

describe('ringIsCollinear（全部の点が 1 本の直線の上か）', () => {
  it('3 点未満の環と、全部が同じ点の環は真', () => {
    expect(ringIsCollinear([])).toBe(true);
    expect(ringIsCollinear([c(0, 0), c(1, 2)])).toBe(true);
    expect(ringIsCollinear([c(1, 1), c(1, 1), c(1, 1), c(1, 1)])).toBe(true);
  });

  it('先頭に同じ点が続いても、最初の違う点を通る直線で見る', () => {
    expect(ringIsCollinear([c(1, 1), c(1, 1), c(2, 3), c(3, 5)])).toBe(true);
    expect(ringIsCollinear([c(1, 1), c(1, 1), c(2, 3), c(3, 6)])).toBe(false);
  });

  it('対称な蝶結びは面積が 0 でも一直線ではない', () => {
    expect(ringIsCollinear([c(0, 0), c(2, 2), c(2, 0), c(0, 2)])).toBe(false);
  });

  it('目盛りの上の点は、倍精度の値がわずかに外れていても目盛りの整数で一直線と読む', () => {
    // 0.1 * 0.9 と 0.3 * 0.3 は倍精度では等しくない。
    expect(ringIsCollinear([c(0, 0), c(0.1, 0.3), c(0.3, 0.9)])).toBe(true);
    expect(ringIsCollinear([c(179.7, 0.1), c(180, 0.4), c(180.3, 0.7), c(180.9, 1.3)])).toBe(true);
    expect(ringIsCollinear([c(0, 0), c(0.1, 0.3), c(0.3, 0.9000001)])).toBe(false);
  });

  it('目盛りの外の点を含む環は、倍精度の値でちょうど一直線のときだけ真（目盛りへ丸めない）', () => {
    // 2 倍・4 倍は丸めが入らないので、ちょうど一直線。
    const x = 5.484861736115301;
    const y = 3.9874383531946225;
    expect(ringIsCollinear([c(x, y), c(2 * x, 2 * y), c(4 * x, 4 * y)])).toBe(true);
    // 目盛りへ丸めれば一直線だが、保存される値は外れている。
    expect(ringIsCollinear([c(0, 0), c(1, 1), c(2, 2.00000001)])).toBe(false);
  });

  it('目盛りの上の環では、目盛りの整数の外積（BigInt）と同じ答えになる。点の順番にも依らない', () => {
    const cellRing = fc.array(
      fc.tuple(fc.integer({ min: -6, max: 6 }), fc.integer({ min: -6, max: 6 })),
      { minLength: 3, maxLength: 6 },
    );
    fc.assert(
      fc.property(
        cellRing,
        fc.integer({ min: -1_900_000_000, max: 1_900_000_000 }),
        fc.integer({ min: -850_000_000, max: 850_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (steps, lon0, lat0, unit) => {
          const cells = steps.map(([i, j]) => ({ x: BigInt(lon0 + i * unit), y: BigInt(lat0 + j * unit) }));
          const a = cells[0]!;
          const b = cells.find((p) => p.x !== a.x || p.y !== a.y);
          const expected = b === undefined ||
            cells.every((p) => (b.x - a.x) * (p.y - a.y) === (b.y - a.y) * (p.x - a.x));
          const ring = cells.map((p) => c(Number(p.x) / QUANTIZE_SCALE, Number(p.y) / QUANTIZE_SCALE));
          expect(ringIsCollinear(ring)).toBe(expected);
          expect(ringIsCollinear([...ring].reverse())).toBe(expected);
        },
      ),
      { numRuns: 2000 },
    );
  });
});

describe('ringHasNoArea（保存の座標で目盛りの上かを決める。面の追加と確定の関門で共用）', () => {
  it('保存の座標が全部目盛りの上なら、測る座標が ±360 の丸めで目盛りから外れていても寄せて読む', () => {
    const saved = [c(-179.7, 0.1), c(-180, 0.4), c(179.7, 0.7)];
    // 連続の経度へ戻した形。180.3 は目盛りの上だが、-179.7 + 360 の倍精度の値は目盛りから外れる。
    const measured = [c(-179.7 + 360, 0.1), c(180, 0.4), c(179.7, 0.7)];
    expect(ringHasNoArea(saved, measured)).toBe(true);
    // 1 目盛り外れた形は面積がある。
    expect(ringHasNoArea(saved, [c(-179.7 + 360, 0.1), c(180, 0.4), c(179.7, 0.7000001)])).toBe(false);
  });

  it('保存の座標に目盛りの外の点があれば、測る座標を目盛りへ丸めて一直線とは言わない', () => {
    const saved = [c(0, 0), c(0.1, 0.30000004), c(0.3, 0.9)];
    expect(ringHasNoArea(saved, saved)).toBe(false);
    // 倍精度の値でちょうど一直線なら面積が無い。
    const exact = [c(0, 0), c(0.30000004, 0.60000008), c(0.60000008, 1.20000016)];
    expect(ringHasNoArea(exact, exact)).toBe(true);
  });

  it('面積のある輪は、保存の座標が目盛りの上でも外でも偽', () => {
    const square = [c(0, 0), c(10, 0), c(10, 10), c(0, 10)];
    expect(ringHasNoArea(square, square)).toBe(false);
    const offGrid = [c(0, 0), c(10.00000004, 0), c(10, 10), c(0, 10)];
    expect(ringHasNoArea(offGrid, offGrid)).toBe(false);
  });
});

describe('ringHasZeroLengthEdge (acceptance criterion 3, shared quantization)', () => {
  it('false for a valid ring', () => {
    expect(ringHasZeroLengthEdge(rect(0, 0, 10, 10))).toBe(false);
  });

  it('true when consecutive vertices coincide after quantization', () => {
    const ring = [c(0, 0), c(0 + 1e-12, 0), c(10, 0), c(10, 10)];
    expect(ringHasZeroLengthEdge(ring)).toBe(true);
  });

  it('true when the implicit closing edge is zero length (first == last)', () => {
    const ring = [c(0, 0), c(10, 0), c(10, 10), c(0 + 1e-12, 0 - 1e-12)];
    expect(ringHasZeroLengthEdge(ring)).toBe(true);
  });
});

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

describe('ringEdgeRunsOnSide（相手に触れる 2 点のあいだの辺が、相手の内側・外側を通るか）', () => {
  const TOLERANCE = 0.1 / QUANTIZE_SCALE;
  const lShape = [c(0, 0), c(10, 0), c(10, 4), c(4, 4), c(4, 10), c(0, 10)];

  it('両端が相手の縁の上にあって凹みの外を通る辺を、外側を通ると読む', () => {
    const chord = [c(2, 2), c(8, 4), c(4, 8)];
    expect(ringEdgeRunsOnSide(chord, lShape, POINT_LOCATION.Outside, TOLERANCE)).toBe(true);
  });

  it('両端が相手の縁の上にあって相手を横切る辺を、内側を通ると読む', () => {
    const square = rect(0, 0, 10, 10);
    const inscribed = [c(5, 0), c(10, 5), c(0, 5)];
    expect(ringEdgeRunsOnSide(inscribed, square, POINT_LOCATION.Inside, TOLERANCE)).toBe(true);
    // 逆向き: 四角の辺は、内接する三角形の内側を通らない。
    expect(ringEdgeRunsOnSide(square, inscribed, POINT_LOCATION.Inside, TOLERANCE)).toBe(false);
  });

  it('相手に 1 点も触れない辺は数えない（頂点の内外は呼ぶ側が見る）', () => {
    const inner = rect(2, 2, 4, 4);
    const outer = rect(0, 0, 10, 10);
    expect(ringEdgeRunsOnSide(inner, outer, POINT_LOCATION.Inside, TOLERANCE)).toBe(false);
    expect(ringEdgeRunsOnSide(rect(20, 20, 30, 30), outer, POINT_LOCATION.Outside, TOLERANCE)).toBe(false);
  });

  it('端数の斜めの辺を共有して接するだけの輪は、内側も外側も通らない', () => {
    // 共有する辺の中点は、倍精度の丸めで辺からわずかに外れる。許容が無いと答えが座標で変わる。
    for (let k = 0; k < 200; k += 1) {
      const a = c(1.13 + k * 0.0371, 0.07 + k * 0.0113);
      const b = c(a.lon + 1.7 + k * 0.013, a.lat + 2.9 + k * 0.007);
      const left = c(a.lon - 3.1, b.lat + 1.3);
      const right = c(b.lon + 2.3, a.lat - 0.9);
      const one = [a, b, left];
      const other = [b, a, right];
      for (const side of [POINT_LOCATION.Inside, POINT_LOCATION.Outside] as const) {
        expect(ringEdgeRunsOnSide([a, b], one, side, TOLERANCE)).toBe(false);
      }
      expect(ringEdgeRunsOnSide(one, other, POINT_LOCATION.Inside, TOLERANCE)).toBe(false);
      expect(ringEdgeRunsOnSide(other, one, POINT_LOCATION.Inside, TOLERANCE)).toBe(false);
    }
  });
});

describe('傷の数（確定の関門が前後を比べるのに使う）', () => {
  it('交差の数: 単純な輪は 0、蝶結びは 1、交差が 2 か所なら 2', () => {
    expect(ringSelfCrossingCount(rect(0, 0, 10, 10))).toBe(0);
    expect(ringSelfCrossingCount([c(0, 0), c(10, 10), c(10, 0), c(0, 10)])).toBe(1);
    // ジグザグの帯を折り返して 2 か所で交わる。
    expect(
      ringSelfCrossingCount([c(0, 0), c(4, 2), c(8, 0), c(8, 4), c(4, 2.5), c(4.5, -1), c(3.5, -1), c(0, 4)]),
    ).toBeGreaterThanOrEqual(2);
  });

  it('数と真偽は同じ判定（0 より大きいことと真が一致する）', () => {
    const rings = [
      rect(0, 0, 10, 10),
      [c(0, 0), c(10, 10), c(10, 0), c(0, 10)],
      [c(0, 0), c(10, 0), c(5, 10)],
      [c(0, 0), c(10, 0), c(10, 10), c(10, 0), c(0, 10)],
    ];
    for (const ring of rings) {
      expect(ringSelfCrossingCount(ring) > 0).toBe(ringSelfIntersects(ring));
      expect(ringZeroLengthEdgeCount(ring) > 0).toBe(ringHasZeroLengthEdge(ring));
    }
  });

  it('長さ 0 の辺の数: 閉じる辺も数える', () => {
    expect(ringZeroLengthEdgeCount(rect(0, 0, 10, 10))).toBe(0);
    expect(ringZeroLengthEdgeCount([c(0, 0), c(0, 0), c(10, 0), c(5, 10), c(5, 10), c(0, 0)])).toBe(3);
  });
});
