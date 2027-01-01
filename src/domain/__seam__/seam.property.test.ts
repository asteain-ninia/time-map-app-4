// Cross-module seam properties (±180° antimeridian / world-wrap): seam defects
// arise between modules when rings are not aligned to a common world turn before
// a cross-ring operation, so this suite drives the shared `geo/seam` machinery
// with generators reaching extreme, multi-turn inputs.
// The fast-check seed is pinned globally in src/test-setup.ts.

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  alignMultiPolygon,
  anchorLonToRef,
  maxAdjacentLonGap,
  referenceLonForMultiPolygon,
  unwrapRing,
  unwrapRingClosed,
  unwrapRingAnchored,
} from '../geo/seam';
import {
  difference,
  intersection,
  isOk,
  pointInPolygon,
  POINT_LOCATION,
  ringSelfIntersects,
  union,
  type GeoMultiPolygon,
  type GeoRing,
} from '../geometry/index';
import { coordinateSchema } from '../persistence/schema';

const latArb = fc.double({ min: -85, max: 85, noNaN: true, noDefaultInfinity: true });

/** Up to ±3 whole world turns, so shifts cover more than one wrap. */
const turnsArb = fc.integer({ min: -3, max: 3 });

/** Fold into [-180, 180), the representative form from editing-time normalization. */
function toRepresentative(lon: number): number {
  return (((lon + 180) % 360) + 360) % 360 - 180;
}

/**
 * Simple quad at an arbitrary world position. `continuous` is the unfolded run;
 * `ring` is the same quad folded to representatives (the stored form), with the
 * start vertex rotated so it may sit on either seam side.
 */
function placedQuadArb(): fc.Arbitrary<{
  ring: readonly WorldCoordinate[];
  continuous: readonly WorldCoordinate[];
}> {
  return fc
    .record({
      centerLon: fc.double({ min: -540, max: 540, noNaN: true, noDefaultInfinity: true }),
      centerLat: fc.double({ min: -60, max: 60, noNaN: true, noDefaultInfinity: true }),
      halfW: fc.double({ min: 1, max: 60, noNaN: true, noDefaultInfinity: true }),
      halfH: fc.double({ min: 1, max: 25, noNaN: true, noDefaultInfinity: true }),
      startIdx: fc.integer({ min: 0, max: 3 }),
    })
    .map(({ centerLon, centerLat, halfW, halfH, startIdx }) => {
      const corners: [number, number][] = [
        [centerLon - halfW, centerLat - halfH],
        [centerLon + halfW, centerLat - halfH],
        [centerLon + halfW, centerLat + halfH],
        [centerLon - halfW, centerLat + halfH],
      ];
      const rotated = corners.map((_, i) => corners[(i + startIdx) % 4]!);
      const continuous = rotated.map(([lon, lat]) => createCoordinate(lon, lat));
      const ring = rotated.map(([lon, lat]) => createCoordinate(toRepresentative(lon), lat));
      return { ring, continuous };
    });
}

function placedPointArb(): fc.Arbitrary<WorldCoordinate> {
  return fc
    .record({
      lon: fc.double({ min: -720, max: 720, noNaN: true, noDefaultInfinity: true }),
      lat: latArb,
    })
    .map(({ lon, lat }) => createCoordinate(lon, lat));
}

/** Eastward polyline (≥2 points) as representatives; steps may cross the seam repeatedly. */
function placedLineArb(): fc.Arbitrary<readonly WorldCoordinate[]> {
  return fc
    .record({
      startLon: fc.double({ min: -360, max: 360, noNaN: true, noDefaultInfinity: true }),
      step: fc.double({ min: 20, max: 170, noNaN: true, noDefaultInfinity: true }),
      count: fc.integer({ min: 2, max: 10 }),
      lat: latArb,
    })
    .map(({ startLon, step, count, lat }) => {
      const out: WorldCoordinate[] = [];
      for (let i = 0; i < count; i += 1) {
        out.push(createCoordinate(toRepresentative(startLon + i * step), lat));
      }
      return out;
    });
}

/**
 * Smaller quad inside `outer`, start rotated and folded to representatives
 * independently, so it may start on the opposite seam side from the outer ring.
 */
function holeInsideContinuous(
  outer: readonly WorldCoordinate[],
  startIdx: number,
): WorldCoordinate[] {
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const c of outer) {
    minLon = Math.min(minLon, c.lon); maxLon = Math.max(maxLon, c.lon);
    minLat = Math.min(minLat, c.lat); maxLat = Math.max(maxLat, c.lat);
  }
  const cLon = (minLon + maxLon) / 2;
  const cLat = (minLat + maxLat) / 2;
  const hw = (maxLon - minLon) / 4;
  const hh = (maxLat - minLat) / 4;
  const corners: [number, number][] = [
    [cLon - hw, cLat - hh],
    [cLon + hw, cLat - hh],
    [cLon + hw, cLat + hh],
    [cLon - hw, cLat + hh],
  ];
  return corners
    .map((_, i) => corners[(i + startIdx) % 4]!)
    .map(([lon, lat]) => createCoordinate(toRepresentative(lon), lat));
}

/** Max gap over ALL edges of a ring, the CLOSING edge (last→first) INCLUDED. */
function maxClosedLonGap(ring: readonly WorldCoordinate[]): number {
  const open = maxAdjacentLonGap(ring);
  const n = ring.length;
  if (n < 2) return open;
  const last = ring[n - 1]!;
  const first = ring[0]!;
  return Math.max(open, Math.abs(last.lon - first.lon));
}

describe('seam property: unwrap continuity (closing edge included)', () => {
  it('unwrapRingClosed is continuous across EVERY edge including the closing edge', () => {
    fc.assert(
      fc.property(placedQuadArb(), ({ ring }) => {
        const u = unwrapRingClosed(ring);
        // The plain open unwrap can leave the closing edge ~360°; the closed variant
        // must keep every edge within the 180° bound.
        expect(maxClosedLonGap(u)).toBeLessThanOrEqual(180 + 1e-6);
      }),
    );
  });

  it('the closed unwrap never gives a larger span than the open unwrap (start-vertex independence)', () => {
    // Anchoring the open unwrap at vertex 0 can inflate the span to a false ~360°
    // extent; the closed unwrap's span must not exceed the open one's.
    fc.assert(
      fc.property(placedQuadArb(), ({ ring }) => {
        const span = (r: readonly WorldCoordinate[]) => {
          let lo = Infinity, hi = -Infinity;
          for (const c of r) { lo = Math.min(lo, c.lon); hi = Math.max(hi, c.lon); }
          return hi - lo;
        };
        expect(span(unwrapRingClosed(ring))).toBeLessThanOrEqual(span(unwrapRing(ring)) + 1e-6);
      }),
    );
  });

  it('a single >180° representative edge does not survive as a >180° unwrapped edge', () => {
    // Intended 200° wide: each edge must resolve to its shortest continuous step.
    const wide = [
      createCoordinate(toRepresentative(0), 0),
      createCoordinate(toRepresentative(200), 0),
      createCoordinate(toRepresentative(200), 10),
      createCoordinate(toRepresentative(0), 10),
    ];
    const u = unwrapRingClosed(wide);
    for (let i = 0; i < u.length; i += 1) {
      const a = u[i]!;
      const b = u[(i + 1) % u.length]!;
      expect(Math.abs(b.lon - a.lon)).toBeLessThanOrEqual(180 + 1e-6);
    }
  });

  it('a LINE (multi-seam-crossing polyline) unwraps with every adjacent gap ≤ 180', () => {
    fc.assert(
      fc.property(placedLineArb(), (line) => {
        const u = unwrapRing(line);
        expect(maxAdjacentLonGap(u)).toBeLessThanOrEqual(180 + 1e-9);
        for (const c of u) expect(Number.isFinite(c.lon)).toBe(true);
      }),
    );
  });

  it('a POINT survives unwrap + persist round-trip on the seam (its lon is unchanged)', () => {
    fc.assert(
      fc.property(placedPointArb(), (p) => {
        const u = unwrapRing([p]);
        expect(u).toHaveLength(1);
        expect(u[0]!.lon).toBe(p.lon);
        if (Math.abs(p.lon) <= 9e8) {
          const back = persistRoundTrip(p);
          expect(back.lon).toBe(p.lon);
        }
      }),
    );
  });

  it('unwrapRing (open) keeps its first-vertex / open-gap contract unchanged', () => {
    // The closed generalization must not perturb the open unwrap's contract.
    fc.assert(
      fc.property(placedQuadArb(), ({ ring }) => {
        const u = unwrapRing(ring);
        expect(u[0]!.lon).toBe(ring[0]!.lon);
        expect(maxAdjacentLonGap(u)).toBeLessThanOrEqual(180 + 1e-9);
      }),
    );
  });
});

function everyVertexInside(outer: GeoRing, inner: GeoRing): boolean {
  const poly = [outer];
  for (const v of inner) {
    if (pointInPolygon(v, poly) === POINT_LOCATION.Outside) return false;
  }
  return true;
}

describe('seam property: alignment makes cross-ring judgements correct', () => {
  it('a hole inside its parent stays判定-contained even when stored a seam-side apart', () => {
    fc.assert(
      fc.property(placedQuadArb(), fc.integer({ min: 0, max: 3 }), ({ continuous, ring }, holeStart) => {
        const holeRep = holeInsideContinuous(continuous, holeStart);
        const mp: GeoMultiPolygon = [[ring, holeRep]];
        const aligned = alignMultiPolygon(mp);
        const outerA = aligned[0]![0]!;
        const holeA = aligned[0]![1]!;
        // Without alignment, a seam-side-apart hole can appear ~360° outside its parent.
        expect(everyVertexInside(outerA, holeA)).toBe(true);
      }),
    );
  });

  it('alignMultiPolygon brings every ring within one world turn of the reference', () => {
    fc.assert(
      fc.property(placedQuadArb(), fc.integer({ min: 0, max: 3 }), ({ continuous, ring }, holeStart) => {
        const holeRep = holeInsideContinuous(continuous, holeStart);
        const aligned = alignMultiPolygon([[ring, holeRep]]);
        const ref = referenceLonForMultiPolygon([[ring, holeRep]]);
        for (const poly of aligned) {
          for (const r of poly) {
            for (const c of r) {
              expect(Math.abs(c.lon - ref)).toBeLessThan(360);
            }
          }
        }
      }),
    );
  });

  it('unwrapRingAnchored は先頭の頂点でなく輪の位置で周を決める（Codex review #2。自分の平均へ寄せても動かない）', () => {
    // A ring must be placed by its mean, not pulled a turn by an unlucky first
    // vertex: anchoring to its own mean must be a no-op.
    fc.assert(
      fc.property(placedQuadArb(), ({ ring }) => {
        const cont = unwrapRingClosed(ring);
        let sum = 0;
        for (const c of cont) sum += c.lon;
        const mean = sum / cont.length;
        const anchored = unwrapRingAnchored(ring, mean);
        let aSum = 0;
        for (const c of anchored) aSum += c.lon;
        expect(aSum / anchored.length).toBeCloseTo(mean, 6);
      }),
    );
  });

  it('two disjoint enclaves stay non-overlapping (no false ~360° collision) after alignment', () => {
    // alignMultiPolygon anchors each piece to its own outer ring, so separate
    // territories must not collide across the seam.
    fc.assert(
      fc.property(placedQuadArb(), placedQuadArb(), (a, b) => {
        // Place b east of a with a clear gap: a quad can be 120° wide, so a fixed
        // 90° shift of b's own position would not guarantee the two are disjoint.
        const aEast = Math.max(...a.continuous.map((c) => c.lon));
        const bWest = Math.min(...b.continuous.map((c) => c.lon));
        const shift = aEast - bWest + 10;
        const shifted = b.continuous.map((c) =>
          createCoordinate(toRepresentative(c.lon + shift), c.lat),
        );
        const aligned = alignMultiPolygon([a.ring as WorldCoordinate[], shifted].map((r) => [r]));
        // No piece may blow up to a ~358° span.
        for (const poly of aligned) {
          const outer = poly[0]!;
          expect(ringSelfIntersects(outer)).toBe(false);
        }
        const inter = intersection([aligned[0]!], [aligned[1]!]);
        expect(isOk(inter)).toBe(true);
        if (isOk(inter)) expect(inter.result.length).toBe(0);
      }),
    );
  });

  it('anchorLonToRef lands lon on the branch nearest ref (within (ref-180, ref+180])', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e5, max: 1e5, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -1e5, max: 1e5, noNaN: true, noDefaultInfinity: true }),
        (lon, ref) => {
          const a = anchorLonToRef(lon, ref);
          const turns = (a - lon) / 360;
          expect(Math.abs(turns - Math.round(turns))).toBeLessThan(1e-6);
          expect(a - ref).toBeGreaterThan(-180 - 1e-6);
          expect(a - ref).toBeLessThanOrEqual(180 + 1e-6);
        },
      ),
    );
  });
});

function alignedQuadMp(ring: readonly WorldCoordinate[]): GeoMultiPolygon {
  const ref = referenceLonForMultiPolygon([[ring]]);
  return [[unwrapRingAnchored(ring, ref)]];
}

describe('seam property: boolean ops are sound on aligned seam-crossing inputs', () => {
  it('an aligned quad has a non-self-intersecting outer ring (no false ~358° edge)', () => {
    fc.assert(
      fc.property(placedQuadArb(), ({ ring }) => {
        const outer = alignedQuadMp(ring)[0]![0]!;
        expect(ringSelfIntersects(outer)).toBe(false);
      }),
    );
  });

  it('intersection of a region inside a seam-crossing outer is NON-empty after alignment (drill H2)', () => {
    // Both rings straddle the antimeridian with B inside A; without alignment to a
    // common branch they sit ~360° apart and A∩B drops to empty.
    const outerCont = [
      createCoordinate(150, -15),
      createCoordinate(210, -15), // crosses seam (rep -150)
      createCoordinate(210, 15),
      createCoordinate(150, 15),
    ];
    const regionCont = [
      createCoordinate(170, -8),
      createCoordinate(195, -8), // crosses seam (rep -165)
      createCoordinate(195, 8),
      createCoordinate(170, 8),
    ];
    // Store as representatives, then rotate the region's start to the far seam side.
    const outerRep = outerCont.map((c) => createCoordinate(toRepresentative(c.lon), c.lat));
    const regionRot = [regionCont[1]!, regionCont[2]!, regionCont[3]!, regionCont[0]!];
    const regionRep = regionRot.map((c) => createCoordinate(toRepresentative(c.lon), c.lat));

    const ref = referenceLonForMultiPolygon([[outerRep]]);
    const a: GeoMultiPolygon = [[unwrapRingAnchored(outerRep, ref)]];
    const b: GeoMultiPolygon = [[unwrapRingAnchored(regionRep, ref)]];
    const inter = intersection(a, b);
    expect(isOk(inter)).toBe(true);
    if (isOk(inter)) expect(inter.result.length).toBeGreaterThan(0);
    const diff = difference(a, b);
    expect(isOk(diff)).toBe(true);
    if (isOk(diff)) expect(diff.result.length).toBeGreaterThan(0);
  });

  it('union(A, A) is accepted (never spuriously rejected) for a seam-crossing quad', () => {
    fc.assert(
      fc.property(placedQuadArb(), ({ ring }) => {
        const a = alignedQuadMp(ring);
        const u = union(a, a);
        expect(isOk(u)).toBe(true);
      }),
    );
  });

  it('A minus A is empty and A intersect A stays within A bounds for an aligned seam quad', () => {
    fc.assert(
      fc.property(placedQuadArb(), ({ ring }) => {
        const a = alignedQuadMp(ring);
        const diff = difference(a, a);
        const inter = intersection(a, a);
        expect(isOk(diff)).toBe(true);
        expect(isOk(inter)).toBe(true);
        if (isOk(diff)) {
          expect(diff.result.length).toBe(0);
        }
        if (isOk(inter)) {
          // Bbox subset, not pointInPolygon on the raw outer: quantization can nudge a
          // boundary vertex, making the strict check float-fragile.
          const outerA = a[0]![0]!;
          let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
          for (const c of outerA) {
            minLon = Math.min(minLon, c.lon); maxLon = Math.max(maxLon, c.lon);
            minLat = Math.min(minLat, c.lat); maxLat = Math.max(maxLat, c.lat);
          }
          const tol = 1e-3;
          for (const poly of inter.result) {
            for (const c of poly[0]!) {
              expect(c.lon).toBeGreaterThanOrEqual(minLon - tol);
              expect(c.lon).toBeLessThanOrEqual(maxLon + tol);
              expect(c.lat).toBeGreaterThanOrEqual(minLat - tol);
              expect(c.lat).toBeLessThanOrEqual(maxLat + tol);
            }
          }
        }
      }),
    );
  });
});

function persistRoundTrip(c: WorldCoordinate): WorldCoordinate {
  const json = JSON.parse(JSON.stringify({ lon: c.lon, lat: c.lat })) as unknown;
  const parsed = coordinateSchema.parse(json);
  return createCoordinate(parsed.lon, parsed.lat);
}

describe('seam property: save → load preserves continuous longitude verbatim', () => {
  it('a continuous (unwrapped, multi-turn) longitude survives persist+JSON byte-for-byte', () => {
    fc.assert(
      fc.property(placedQuadArb(), turnsArb, ({ ring }, turns) => {
        // The schema keeps the continuous scalar, with no [-180, 180) clamp on load.
        const continuous = unwrapRing(ring).map((c) =>
          createCoordinate(c.lon + turns * 360, c.lat),
        );
        for (const c of continuous) {
          if (Math.abs(c.lon) > 9e8) continue; // beyond schema magnitude bound: out of scope
          const back = persistRoundTrip(c);
          expect(back.lon).toBe(c.lon);
          expect(back.lat).toBe(c.lat);
        }
      }),
    );
  });

  it('save→load→unwrap reproduces the SAME continuous run (seam continuity not lost on reload)', () => {
    fc.assert(
      fc.property(placedQuadArb(), ({ ring }) => {
        const before = unwrapRingClosed(ring);
        const reloaded = ring.map((c) => persistRoundTrip(c));
        const after = unwrapRingClosed(reloaded);
        expect(after).toHaveLength(before.length);
        before.forEach((c, i) => {
          expect(after[i]!.lon).toBeCloseTo(c.lon, 9);
          expect(after[i]!.lat).toBe(c.lat);
        });
      }),
    );
  });
});
