// Codex perf MED 修正の等価性確認。ringSelfIntersects / sharesEdgeOnSameSide の列挙を
// ソートスイープへ置き換えたが、ペアごとの厳密判定は不変であるはずである。ここで「旧ナイーブ
// 全対列挙のリファレンス実装」と結果が一致することをプロパティテストで検証し、列挙順だけが変わって
// 結果集合は不変であることを保証する。加えて、10 万頂点級の単純リングが実用時間で完走する性能
// テストを置き、「10万頂点で固まる」問題の再発を防ぐ。

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import {
  POINT_LOCATION,
  pointInPolygon,
  ringSelfIntersects,
  segmentsIntersect,
  SEGMENT_RELATION,
  type PointLocation,
} from './predicates';
import { checkMultiPolygonInvariants } from './invariants';
import { difference, differenceAndIntersection, intersection } from './boolean-ops';
import { ringLiesWithinRing, sharesEdgeOnSameSide, toCellRing } from './ring-relation';
import type { GeoMultiPolygon, GeoRing } from './types';

/** 向きの計算（`orient2d`）の回数。 */
const orient = vi.hoisted(() => ({ calls: 0 }));
vi.mock('robust-predicates', async (importActual) => {
  const actual = await importActual<typeof import('robust-predicates')>();
  return { ...actual, orient2d: (...args: Parameters<typeof actual.orient2d>) => {
    orient.calls += 1;
    return actual.orient2d(...args);
  } };
});

// --- reference (the pre-sweep naive scans, kept verbatim for comparison) -----

function naiveRingSelfIntersects(ring: GeoRing): boolean {
  const n = ring.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i += 1) {
    const a1 = ring[i];
    const a2 = ring[(i + 1) % n];
    if (a1 === undefined || a2 === undefined) continue;
    for (let j = i + 1; j < n; j += 1) {
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      const b1 = ring[j];
      const b2 = ring[(j + 1) % n];
      if (b1 === undefined || b2 === undefined) continue;
      const rel = segmentsIntersect(a1, a2, b1, b2).relation;
      if (adjacent) {
        if (rel === SEGMENT_RELATION.Collinear) return true;
        continue;
      }
      if (rel === SEGMENT_RELATION.Proper || rel === SEGMENT_RELATION.Collinear) return true;
      if (rel === SEGMENT_RELATION.Endpoint) return true;
    }
  }
  return false;
}

// Small integer coordinates provoke the interesting cases (collinear runs,
// endpoint touches, duplicate vertices) far more often than floats.
const smallCoordArb = fc.record({
  lon: fc.integer({ min: -6, max: 6 }),
  lat: fc.integer({ min: -6, max: 6 }),
});

const ringArb: fc.Arbitrary<GeoRing> = fc.array(smallCoordArb, {
  minLength: 3,
  maxLength: 12,
}) as fc.Arbitrary<GeoRing>;

describe('sort-and-sweep enumeration is result-equivalent to the naive all-pairs scan', () => {
  it('ringSelfIntersects(sweep) === naive reference for random small rings', () => {
    fc.assert(
      fc.property(ringArb, (ring) => {
        expect(ringSelfIntersects(ring)).toBe(naiveRingSelfIntersects(ring));
      }),
      { numRuns: 500 },
    );
  });

  it('sharesEdgeOnSameSide(sweep) === naive reference for random ring pairs', () => {
    const naive = (a: GeoRing, b: GeoRing): boolean => {
      // Reference: the naive all-pairs Collinear scan (winding logic identical).
      const areaX2 = (r: GeoRing): number => {
        let acc = 0;
        for (let i = 0; i < r.length; i += 1) {
          const p = r[i]!;
          const q = r[(i + 1) % r.length]!;
          acc += p.lon * q.lat - q.lon * p.lat;
        }
        return acc;
      };
      const wa = areaX2(a);
      const wb = areaX2(b);
      if (wa === 0 || wb === 0) return false;
      const sideA = wa > 0 ? 1 : -1;
      const sideB = wb > 0 ? 1 : -1;
      for (let i = 0; i < a.length; i += 1) {
        const a1 = a[i]!;
        const a2 = a[(i + 1) % a.length]!;
        for (let j = 0; j < b.length; j += 1) {
          const b1 = b[j]!;
          const b2 = b[(j + 1) % b.length]!;
          if (segmentsIntersect(a1, a2, b1, b2).relation !== SEGMENT_RELATION.Collinear) continue;
          const sameDir =
            (a2.lon - a1.lon) * (b2.lon - b1.lon) + (a2.lat - a1.lat) * (b2.lat - b1.lat) >= 0
              ? 1
              : -1;
          if (sideA === sideB * sameDir) return true;
        }
      }
      return false;
    };
    fc.assert(
      fc.property(ringArb, ringArb, (a, b) => {
        expect(sharesEdgeOnSameSide(toCellRing(a), toCellRing(b))).toBe(naive(a, b));
      }),
      { numRuns: 300 },
    );
  });
});

/** 辺を 1 本も飛ばさない点の内外の判定（小さい整数と、その二等分の座標なので、向きの式は丸めなしで計算できる）。 */
function naiveLocate(p: GeoRing[number], ring: GeoRing): PointLocation {
  let inside = false;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const side = (b.lon - a.lon) * (p.lat - a.lat) - (b.lat - a.lat) * (p.lon - a.lon);
    const inBox = (p.lon - a.lon) * (p.lon - b.lon) <= 0 && (p.lat - a.lat) * (p.lat - b.lat) <= 0;
    if (side === 0 && inBox) return POINT_LOCATION.Boundary;
    if (a.lat > p.lat !== b.lat > p.lat && (b.lat > a.lat ? side > 0 : side < 0)) inside = !inside;
  }
  return inside ? POINT_LOCATION.Inside : POINT_LOCATION.Outside;
}

describe('B490: 離れた辺を飛ばしても、点の内外と、輪が輪の中に収まるかの答えは変わらない', () => {
  const halfArb = fc.record({
    lon: fc.integer({ min: -14, max: 14 }).map((n) => n / 2),
    lat: fc.integer({ min: -14, max: 14 }).map((n) => n / 2),
  }) as fc.Arbitrary<GeoRing[number]>;

  it('点の内外は、全部の辺を調べた答えと同じ', () => {
    fc.assert(fc.property(ringArb, halfArb, (ring, p) => {
      expect(pointInPolygon(p, [ring])).toBe(naiveLocate(p, ring));
    }), { numRuns: 3000 });
  });

  it('輪が輪の中に収まるかは、全部の辺の組を調べた答えと同じ', () => {
    const seen = { true: 0, false: 0 };
    const naive = (outer: GeoRing, inner: GeoRing): boolean => {
      if (inner.some((v) => pointInPolygon(v, [outer]) === POINT_LOCATION.Outside)) return false;
      return inner.every((h1, i) => {
        const h2 = inner[(i + 1) % inner.length]!;
        const along = (p: GeoRing[number]): number => (Math.abs(h2.lon - h1.lon) >= Math.abs(h2.lat - h1.lat)
          ? (p.lon - h1.lon) / (h2.lon - h1.lon) : (p.lat - h1.lat) / (h2.lat - h1.lat));
        const ts = [0, 1, ...outer.flatMap((o1, j) => {
          const met = segmentsIntersect(h1, h2, o1, outer[(j + 1) % outer.length]!).point;
          return met === undefined ? [] : [along(met)];
        })].filter((t) => t >= 0 && t <= 1).sort((a, b) => a - b);
        return ts.slice(1).every((hi, k) => {
          const t = (ts[k]! + hi) / 2;
          const mid = { lon: h1.lon + t * (h2.lon - h1.lon), lat: h1.lat + t * (h2.lat - h1.lat) } as GeoRing[number];
          return hi - ts[k]! < 1e-9 || pointInPolygon(mid, [outer]) !== POINT_LOCATION.Outside;
        });
      });
    };
    const innerArb = fc.array(fc.record({ lon: fc.integer({ min: -3, max: 3 }), lat: fc.integer({ min: -3, max: 3 }) }),
      { minLength: 3, maxLength: 5 }) as fc.Arbitrary<GeoRing>;
    // 外周は自分と交わらない輪に限る（呼び出し元が先に確かめる）。同じ所を 2 度通る外周では、交差しても外へ
    // 出ないことがある。
    const outerArb = fc.array(smallCoordArb, { minLength: 3, maxLength: 7 })
      .filter((ring) => !naiveRingSelfIntersects(ring as GeoRing)) as fc.Arbitrary<GeoRing>;
    fc.assert(fc.property(outerArb, innerArb, (outer, inner) => {
      const expected = naive(outer, inner);
      seen[expected ? 'true' : 'false'] += 1;
      expect(ringLiesWithinRing(outer, inner)).toBe(expected);
    }), { numRuns: 5000 });
    expect(Math.min(seen.true, seen.false)).toBeGreaterThan(50);
  });

  it('向きの計算の回数は、辺の組の数に比例しない', () => {
    const circle = (n: number, radius: number): GeoRing => Array.from({ length: n }, (_, i) => {
      const t = (2 * Math.PI * (i + 0.5)) / n;
      return { lon: radius * Math.cos(t), lat: radius * Math.sin(t) };
    }) as unknown as GeoRing;
    const count = (n: number): number => {
      orient.calls = 0;
      expect(ringLiesWithinRing(circle(n, 60), circle(n, 40))).toBe(true);
      return orient.calls;
    };
    expect(count(400)).toBeLessThan(count(200) * 2.5);
  });
});

describe('differenceAndIntersection は別々の呼び出しと同じ答えを返す', () => {
  const mpArb: fc.Arbitrary<GeoMultiPolygon> = fc.array(
    fc.array(ringArb, { minLength: 1, maxLength: 2 }),
    { minLength: 0, maxLength: 2 },
  ) as fc.Arbitrary<GeoMultiPolygon>;

  it('乱数の組で difference と intersection を別々に呼んだ結果と一致する', () => {
    fc.assert(
      fc.property(mpArb, mpArb, (subject, clip) => {
        expect(differenceAndIntersection(subject, clip)).toEqual([
          difference(subject, clip),
          intersection(subject, clip),
        ]);
      }),
      { numRuns: 300 },
    );
  });
});

describe('性能スモーク — 10万頂点で固まらない (Codex MED 再発ロック)', () => {
  it('a 100k-vertex simple ring passes the full invariant check in seconds, not minutes', () => {
    const n = 100_000;
    const ring: { lon: number; lat: number }[] = [];
    // A large convex-ish circle: no self-intersection, no zero-length edges
    // (adjacent points are ~5e-3° apart — far above the quantization grid).
    for (let i = 0; i < n; i += 1) {
      const t = (2 * Math.PI * i) / n;
      ring.push({ lon: 170 * Math.cos(t) * 0.5, lat: 80 * Math.sin(t) });
    }
    const started = Date.now();
    const violations = checkMultiPolygonInvariants([[ring as unknown as GeoRing]]);
    const elapsedMs = Date.now() - started;
    expect(violations).toEqual([]);
    // An all-pairs scan would be ~5×10^9 pair visits here (minutes). The sweep
    // finishes in well under this bound on any dev machine; the generous limit
    // keeps CI-noise flake out while still catching an O(n²) blow-up cold.
    expect(elapsedMs).toBeLessThan(30_000);
  });
});
