import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { alignMultiPolygon } from '../geo/index';
import type { GeoMultiPolygon } from '../geometry/index';
import {
  SPLIT_CHECK_STATUS,
  SPLIT_REJECT,
  SPLIT_REJECT_MESSAGE,
  checkSplittable,
  collectOpenPieces,
  splitIntoChords,
  executeSplit,
  largestPieceIndex,
  pieceAreasKm2,
  smallerSide,
  smallestPieceIndex,
} from './split-geometry';
import {
  createClosedKnifeLine,
  createOpenKnifeLine,
} from './knife-line';
import { INHERITANCE_SIDE, assembleSplitProposal, createInheritanceChoice } from './proposal';
import {
  aggregate,
  freshIdPorts,
  squareLeaf,
  squareWithHole,
  squareWithHoleEnclave,
  unitSquare,
} from './fixtures';
import { createGeoParams } from '../geo/geo-params';
import { multiPolygonAreaKm2 } from '../geo/geodesy';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

const c = (lon: number, lat: number) => createCoordinate(lon, lat);

describe('checkSplittable — open line piercing a convex square (受け入れ基準1)', () => {
  it('splits a [0,10]² square with a vertical cut into two pieces', () => {
    const { feature, store } = unitSquare();
    // A vertical line from below the square to above it through x=5.
    const line = createOpenKnifeLine([c(5, -5), c(5, 15)]);
    const res = checkSplittable(feature, store, line);
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) {
      expect(res.sideA.area.length).toBeGreaterThanOrEqual(1);
      expect(res.sideB.area.length).toBeGreaterThanOrEqual(1);
      // Both halves are ~half the area.
      expect(multiPolygonAreaKm2(res.sideA.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
      expect(multiPolygonAreaKm2(res.sideB.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
    }
  });
});

describe('checkSplittable — cut through existing vertices (FR-77 grid-snap; 受け入れ基準1/4)', () => {
  it('accepts a corner-to-corner diagonal that pierces through two polygon corners', () => {
    const { feature, store } = unitSquare();
    // Diagonal entering through corner (0,0) and exiting through (10,10): every
    // boundary contact is at an EXISTING vertex (Endpoint, never Proper). The old
    // Proper-only gate wrongly rejected this; it geometrically bisects the square.
    const line = createOpenKnifeLine([c(-5, -5), c(15, 15)]);
    const res = checkSplittable(feature, store, line);
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) {
      expect(multiPolygonAreaKm2(res.sideA.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
      expect(multiPolygonAreaKm2(res.sideB.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
    }
  });

  it('accepts a cut entering through corner (0,0) and exiting the opposite top edge', () => {
    const { feature, store } = unitSquare();
    // Enters at the existing corner (0,0) (Endpoint), exits the top edge at (8,10)
    // (Proper). The thru-vertex entry must not be mis-detected as a non-pierce.
    const line = createOpenKnifeLine([c(-5, -5), c(8, 15)]);
    const res = checkSplittable(feature, store, line);
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
  });

  it('still rejects a line that only grazes a corner without entering (貫通せず)', () => {
    const { feature, store } = unitSquare();
    // Touches corner (0,0) but stays entirely outside (lower-left), no interior.
    const line = createOpenKnifeLine([c(-5, 5), c(5, -5)]);
    const res = checkSplittable(feature, store, line);
    // Grazes the corner (0,0) only as a single boundary touch → not 2 transits,
    // no interior midpoint → correctly NOT a pierce.
    expect(res.status).toBe(SPLIT_CHECK_STATUS.NotSplittable);
  });
});

describe('checkSplittable — rejection cases (受け入れ基準4)', () => {
  it('rejects an aggregate target (FR-44 / 教訓5.25)', () => {
    const { store } = unitSquare();
    const res = checkSplittable(aggregate(), store, createOpenKnifeLine([c(5, -5), c(5, 15)]));
    expect(res.status).toBe(SPLIT_CHECK_STATUS.NotSplittable);
    if (res.status === SPLIT_CHECK_STATUS.NotSplittable) {
      expect(res.reason).toBe(SPLIT_REJECT.NotTerminal);
      expect(res.message).toBe(SPLIT_REJECT_MESSAGE[SPLIT_REJECT.NotTerminal]);
    }
  });

  it('rejects a line that does not pierce the face (貫通せず)', () => {
    const { feature, store } = unitSquare();
    // A line entirely below the square: no crossing.
    const line = createOpenKnifeLine([c(-5, -5), c(15, -5)]);
    const res = checkSplittable(feature, store, line);
    expect(res.status).toBe(SPLIT_CHECK_STATUS.NotSplittable);
    if (res.status === SPLIT_CHECK_STATUS.NotSplittable) {
      expect(res.reason).toBe(SPLIT_REJECT.DoesNotPierce);
    }
  });

  it('rejects a degenerate (single-point) line', () => {
    const { feature, store } = unitSquare();
    const res = checkSplittable(feature, store, createOpenKnifeLine([c(5, 5)]));
    expect(res.status).toBe(SPLIT_CHECK_STATUS.NotSplittable);
    if (res.status === SPLIT_CHECK_STATUS.NotSplittable) {
      expect(res.reason).toBe(SPLIT_REJECT.DegenerateLine);
    }
  });

  it('每 rejection carries a Japanese message (FR-115 / 教訓5.26)', () => {
    for (const kind of Object.values(SPLIT_REJECT)) {
      expect(SPLIT_REJECT_MESSAGE[kind].length).toBeGreaterThan(0);
    }
  });
});

describe('checkSplittable — OPEN cut must transit outside→outside (FR-90; Codex H1)', () => {
  it('rejects a cut wholly INSIDE the face (no boundary transit)', () => {
    const { feature, store } = unitSquare();
    // [2,5]→[8,5] lives entirely inside [0,10]²: it has interior points but never
    // crosses the boundary, so it cannot divide the face. The old interior-contact
    // gate accepted it and manufactured a split along the extrusion edges.
    const res = checkSplittable(feature, store, createOpenKnifeLine([c(2, 5), c(8, 5)]));
    expect(res.status).toBe(SPLIT_CHECK_STATUS.NotSplittable);
    if (res.status === SPLIT_CHECK_STATUS.NotSplittable) {
      expect(res.reason).toBe(SPLIT_REJECT.DoesNotPierce);
    }
  });

  it('rejects a cut DANGLING inside (one endpoint inside, only one transit)', () => {
    const { feature, store } = unitSquare();
    // [2,5]→[15,5]: starts inside, exits once. A "T into the face" does not bisect.
    const res = checkSplittable(feature, store, createOpenKnifeLine([c(2, 5), c(15, 5)]));
    expect(res.status).toBe(SPLIT_CHECK_STATUS.NotSplittable);
    if (res.status === SPLIT_CHECK_STATUS.NotSplittable) {
      expect(res.reason).toBe(SPLIT_REJECT.DoesNotPierce);
    }
  });

  it('still accepts a genuine outside→outside vertical cut', () => {
    const { feature, store } = unitSquare();
    const res = checkSplittable(feature, store, createOpenKnifeLine([c(5, -5), c(5, 15)]));
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
  });
});

describe('checkSplittable — tilted / bent OPEN cut has NO phantom vertices (第8波 flagship)', () => {
  // The clip-construction invariant (openLineToClip): the ONLY boundary a resulting
  // piece may show inside the target is the USER'S drawn line. So every vertex of every
  // piece must lie either on an ORIGINAL square edge OR on a DRAWN cut segment; any other
  // vertex is a phantom the extrusion manufactured (the old single-normal offset chamfered
  // corners into false diagonals / triangle pieces on axis-non-parallel + bent cuts).
  const SQUARE_EDGES: ReadonlyArray<readonly [ReturnType<typeof c>, ReturnType<typeof c>]> = [
    [c(0, 0), c(10, 0)],
    [c(10, 0), c(10, 10)],
    [c(10, 10), c(0, 10)],
    [c(0, 10), c(0, 0)],
  ];
  const onSegment = (
    p: ReturnType<typeof c>,
    a: ReturnType<typeof c>,
    b: ReturnType<typeof c>,
  ): boolean => {
    // Collinear (cross ~0) AND within the segment's bounding box (small tolerance for
    // the U06 grid quantum). Endpoints count as on-segment.
    const cross = (b.lon - a.lon) * (p.lat - a.lat) - (b.lat - a.lat) * (p.lon - a.lon);
    if (Math.abs(cross) > 1e-6) return false;
    const within = (v: number, lo: number, hi: number) =>
      v >= Math.min(lo, hi) - 1e-6 && v <= Math.max(lo, hi) + 1e-6;
    return within(p.lon, a.lon, b.lon) && within(p.lat, a.lat, b.lat);
  };
  const drawnSegments = (
    pts: ReadonlyArray<readonly [number, number]>,
  ): ReadonlyArray<readonly [ReturnType<typeof c>, ReturnType<typeof c>]> => {
    const segs: [ReturnType<typeof c>, ReturnType<typeof c>][] = [];
    for (let i = 0; i + 1 < pts.length; i += 1) {
      segs.push([c(pts[i]![0], pts[i]![1]), c(pts[i + 1]![0], pts[i + 1]![1])]);
    }
    return segs;
  };
  const assertNoPhantomVertices = (
    res: ReturnType<typeof checkSplittable>,
    cutPts: ReadonlyArray<readonly [number, number]>,
  ): void => {
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;
    const allowed = [...SQUARE_EDGES, ...drawnSegments(cutPts)];
    for (const piece of res.pieces ?? []) {
      for (const poly of piece.area) {
        for (const ring of poly) {
          for (const v of ring) {
            const ok = allowed.some(([a, b]) => onSegment(v, a, b));
            expect(
              ok,
              `phantom vertex (${v.lon},${v.lat}) not on any square edge or drawn cut segment`,
            ).toBe(true);
          }
        }
      }
    }
  };

  it('an axis-NON-parallel straight cut splits into two pieces (no invalid-shape rejection)', () => {
    const { feature, store } = unitSquare();
    // Diagonal [2,-1]→[8,11] enters the bottom edge and exits the top edge; a legitimate
    // straight bisection. The old single-normal offset copy landed on the wrong side and
    // the boolean op degenerated → wrongly rejected as invalid-shape.
    const res = checkSplittable(feature, store, createOpenKnifeLine([c(2, -1), c(8, 11)]));
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) {
      expect(res.pieces?.length).toBe(2);
      expect(multiPolygonAreaKm2(res.sideA.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
      expect(multiPolygonAreaKm2(res.sideB.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
    }
    assertNoPhantomVertices(res, [[2, -1], [8, 11]]);
  });

  it('an L-shaped cut splits into 2 pieces with NO phantom diagonal vertices', () => {
    const { feature, store } = unitSquare();
    // Enter bottom @ x=5, bend at (5,5), exit right edge @ y=5. Every piece vertex must
    // sit on a square edge or on the drawn L; the old offset connectors chamfered the
    // (0,0)/(10,10) corners into false diagonals and spun off phantom triangle pieces.
    const cutPts = [[5, -2], [5, 5], [12, 5]] as const;
    const res = checkSplittable(
      feature,
      store,
      createOpenKnifeLine(cutPts.map(([x, y]) => c(x, y))),
    );
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) expect(res.pieces?.length).toBe(2);
    assertNoPhantomVertices(res, cutPts);
  });

  it('a V-shaped cut splits into 2 pieces with NO phantom triangle pieces', () => {
    const { feature, store } = unitSquare();
    // Enter top-left, dip to apex (5,3) inside, exit top-right. No spurious triangle片.
    const cutPts = [[-2, 12], [5, 3], [12, 12]] as const;
    const res = checkSplittable(
      feature,
      store,
      createOpenKnifeLine(cutPts.map(([x, y]) => c(x, y))),
    );
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) expect(res.pieces?.length).toBe(2);
    assertNoPhantomVertices(res, cutPts);
  });

  it('the axis-parallel vertical cut is UNCHANGED (no degression)', () => {
    const { feature, store } = unitSquare();
    const cutPts = [[5, -5], [5, 15]] as const;
    const res = checkSplittable(
      feature,
      store,
      createOpenKnifeLine(cutPts.map(([x, y]) => c(x, y))),
    );
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) {
      expect(res.pieces?.length).toBe(2);
      // Both halves are exactly half (~equal area).
      expect(Math.abs(multiPolygonAreaKm2(res.sideA.area, KNIFE_TEST_GEO) - multiPolygonAreaKm2(res.sideB.area, KNIFE_TEST_GEO))).toBeLessThan(1);
    }
    assertNoPhantomVertices(res, cutPts);
  });
});

describe('checkSplittable — degenerate / looping OPEN cut', () => {
  it('rejects a truly zero-extent line (every point on one grid node) as DegenerateLine', () => {
    const { feature, store } = unitSquare();
    // Two clicks within one U06 grid cell collapse onto the SAME node under snapCutLine,
    // leaving <2 distinct vertices — no usable cut. The honest reason is 分断線の点が足りません
    // (not 貫通せず/不正形状). This is the surviving bug-hunt2 degeneracy guard: with the
    // 第8波 frame clip, a NON-collapsed polyline can never yield a zero-area clip, so the
    // guard now fires only for input with no spatial extent at all.
    const line = createOpenKnifeLine([c(3, 3), c(3, 3.00000001)]);
    const res = checkSplittable(feature, store, line);
    expect(res.status).toBe(SPLIT_CHECK_STATUS.NotSplittable);
    if (res.status === SPLIT_CHECK_STATUS.NotSplittable) {
      expect(res.reason).toBe(SPLIT_REJECT.DegenerateLine);
      expect(res.message).toBe(SPLIT_REJECT_MESSAGE[SPLIT_REJECT.DegenerateLine]);
    }
  });

  it('correctly splits a U-shaped OPEN cut whose first and last points coincide', () => {
    const { feature, store } = unitSquare();
    // A U-shaped OPEN polyline whose ENDS are the SAME node (2,-5): it enters the [0,10]²
    // bottom edge at (2,0), traces up-across-down inside, and exits the bottom at (8,0) —
    // a genuine outside→through→outside transit carving the notch [2,8]×[0,5]. The OLD
    // single-normal offset made the endpoint chord dx=dy=0 → a ZERO-AREA clip that vanished
    // and was rejected as a degeneracy artifact. The 第8波 frame clip extends each END
    // SEGMENT along its OWN direction (last→left, first→down) and closes on the far frame,
    // so this cut is now honestly resolved into its two pieces (notch + remainder), with
    // NO phantom vertices — every piece vertex lands on the square edge or the drawn U.
    const line = createOpenKnifeLine([c(2, -5), c(2, 5), c(8, 5), c(8, -5), c(2, -5)]);
    const res = checkSplittable(feature, store, line);
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) {
      expect(res.pieces?.length).toBe(2);
      // The notch piece is [2,8]×[0,5] (30 of the 100 unit-square's area, scaled).
      const notchArea = Math.min(multiPolygonAreaKm2(res.sideA.area, KNIFE_TEST_GEO), multiPolygonAreaKm2(res.sideB.area, KNIFE_TEST_GEO));
      const remainderArea = Math.max(multiPolygonAreaKm2(res.sideA.area, KNIFE_TEST_GEO), multiPolygonAreaKm2(res.sideB.area, KNIFE_TEST_GEO));
      expect(notchArea).toBeGreaterThan(0);
      expect(remainderArea).toBeGreaterThan(notchArea);
    }
  });

  it('still accepts a non-looping outside→outside cut over the same square', () => {
    // Guard against over-rejection: a genuine vertical pierce (distinct endpoints)
    // remains splittable.
    const { feature, store } = unitSquare();
    const res = checkSplittable(feature, store, createOpenKnifeLine([c(5, -5), c(5, 15)]));
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
  });
});

describe('checkSplittable — HB3-5/19 n-way: a comb cut crossing the boundary 2k times → k+1 pieces', () => {
  it('a 4-crossing comb cut yields 3 pieces (was grouped into one exclave-bearing side by the 2-way)', () => {
    const { feature, store } = unitSquare();
    // Enter left @ (0,5) → exit bottom @ (5,0) → re-enter bottom @ (8,0) → exit right @ (10,5):
    // 4 boundary crossings = 2 interior chords ⇒ 3 separate pieces (the user's corrected
    // contract, HB3-5/19). The single-clip 2-way returned only 2 sides, one a 2-part exclave.
    const line = createOpenKnifeLine([
      c(-1, 5), c(5, 5), c(5, -1), c(8, -1), c(8, 5), c(11, 5),
    ]);
    const res = checkSplittable(feature, store, line);
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) {
      expect(res.pieces?.length).toBe(3);
      // sideA/sideB aliases remain the first two pieces (back-compat during migration).
      expect(res.sideA).toBe(res.pieces?.[0]);
      expect(res.sideB).toBe(res.pieces?.[1]);
    }
  });

  it('a plain 2-crossing cut still yields exactly 2 pieces (n-way is additive, not disruptive)', () => {
    const { feature, store } = unitSquare();
    const res = checkSplittable(feature, store, createOpenKnifeLine([c(5, -1), c(5, 11)]));
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) {
      expect(res.pieces?.length).toBe(2);
    }
  });
});

describe('collectOpenPieces — n-way direct invariants (HB3-5/19; ported from scratch probe)', () => {
  // Direct unit coverage of the iterative-per-chord core: a 2k-boundary-crossing open
  // line yields k+1 pieces and conserves area (sum of piece areas ≈ original). These
  // example cases were promoted from a disposable scratch probe (D36 hygiene sweep);
  // they assert the same invariants without console output or ghost-replay risk.
  const square: GeoMultiPolygon = [[[c(0, 0), c(10, 0), c(10, 10), c(0, 10)]]];
  const line = (pts: ReadonlyArray<readonly [number, number]>) => pts.map(([x, y]) => c(x, y));
  const totalArea = (pieces: readonly GeoMultiPolygon[]): number => {
    let acc = 0;
    for (const mp of pieces)
      for (const poly of mp) {
        const ring = poly[0]!;
        let a = 0;
        for (let i = 0; i < ring.length; i++) {
          const p = ring[i]!;
          const q = ring[(i + 1) % ring.length]!;
          a += p.lon * q.lat - q.lon * p.lat;
        }
        acc += Math.abs(a) / 2;
      }
    return acc;
  };
  // FR-44: every piece's outer ring must clear the ≥3-vertex floor (ported probe invariant).
  const everyPieceHasMinVertices = (pieces: readonly GeoMultiPolygon[]): void => {
    for (const mp of pieces) for (const poly of mp) expect(poly[0]!.length).toBeGreaterThanOrEqual(3);
  };

  it('a 2-crossing straight cut → 2 pieces, area preserved', () => {
    const r = collectOpenPieces(splitIntoChords(line([[5, -1], [5, 11]]), square), square);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.pieces.length).toBe(2);
      expect(totalArea(r.pieces)).toBeCloseTo(100, 1);
      everyPieceHasMinVertices(r.pieces);
    }
  });

  it('a 4-crossing comb cut → 3 pieces, area preserved', () => {
    // enter left @ (0,5), exit bottom @ (5,0), re-enter bottom @ (8,0), exit right @ (10,5).
    const r = collectOpenPieces(splitIntoChords(line([[-1, 5], [5, 5], [5, -1], [8, -1], [8, 5], [11, 5]]), square), square);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.pieces.length).toBe(3);
      expect(totalArea(r.pieces)).toBeCloseTo(100, 1);
      everyPieceHasMinVertices(r.pieces);
    }
  });

  it('a 6-crossing comb cut (3 teeth) → 4 pieces, area preserved', () => {
    const r = collectOpenPieces(
      splitIntoChords(line([[-1, 5], [2, 5], [2, -1], [4, -1], [4, 5], [6, 5], [6, -1], [8, -1], [8, 5], [11, 5]]), square),
      square,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.pieces.length).toBe(4);
      expect(totalArea(r.pieces)).toBeCloseTo(100, 1);
      everyPieceHasMinVertices(r.pieces);
    }
  });

  it('a 2-crossing HORIZONTAL straight cut → 2 pieces (orthogonal direction)', () => {
    const r = collectOpenPieces(splitIntoChords(line([[-1, 5], [11, 5]]), square), square);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.pieces.length).toBe(2);
      expect(totalArea(r.pieces)).toBeCloseTo(100, 1);
      everyPieceHasMinVertices(r.pieces);
    }
  });

  it('a dangling cut that starts inside and crosses the boundary only once → rejected', () => {
    const r = collectOpenPieces(splitIntoChords(line([[5, 5], [5, 11]]), square), square);
    expect(r.ok).toBe(false);
  });
});

describe('checkSplittable — antimeridian seam alignment (R3; Codex seam-mismatch)', () => {
  it('splits a seam-crossing target (stored 170°..−170°) with a cut drawn at +180°', () => {
    // A thin box crossing the world seam, stored in representative form: its outer
    // ring jumps 170° → −170°. The cut is drawn on the +180° replica. Before the
    // fix the target kept its stored branch while only the line was unwrapped, so
    // the two were ~360° apart and the boolean ops saw no overlap → false 貫通せず.
    const { feature, store } = squareLeaf('seam', [
      c(170, 0),
      c(-170, 0),
      c(-170, 10),
      c(170, 10),
    ]);
    const res = checkSplittable(feature, store, createOpenKnifeLine([c(180, -5), c(180, 15)]));
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) {
      expect(multiPolygonAreaKm2(res.sideA.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
      expect(multiPolygonAreaKm2(res.sideB.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
    }
  });
});

describe('executeSplit — mid-edge ENDPOINT contact is a 共有辺途中切断点 (FR-95; Codex M1)', () => {
  it('records a cut where a cut-line VERTEX lands partway along an existing edge', () => {
    const { feature, store } = unitSquare();
    // A "V" whose middle vertex (5,0) lands exactly mid-way on the bottom edge
    // (0,0)-(10,0). That contact is an Endpoint (not Proper) and was dropped; it is
    // a real mid-edge cut node a 共有相手 edge would need.
    const result = executeSplit(feature, store, createOpenKnifeLine([c(3, 15), c(5, 0), c(7, 15)]));
    expect(result).toBeDefined();
    if (!result) return;
    const bottomCut = result.edgeCuts.find(
      (e) => e.coordinate.lon === 5 && e.coordinate.lat === 0,
    );
    expect(bottomCut).toBeDefined();
  });

  it('does NOT record a cut where the line passes through an existing corner', () => {
    const { feature, store } = unitSquare();
    // Diagonal through corner (0,0): the corner contact is an Endpoint AT an existing
    // vertex — no new node needed, so (0,0) must not appear as an edge cut.
    const result = executeSplit(feature, store, createOpenKnifeLine([c(-5, -5), c(8, 15)]));
    expect(result).toBeDefined();
    if (!result) return;
    const cornerCut = result.edgeCuts.find(
      (e) => e.coordinate.lon === 0 && e.coordinate.lat === 0,
    );
    expect(cornerCut).toBeUndefined();
  });

  it('does NOT record a cut for a PROPER crossing that quantizes onto an existing corner', () => {
    const { feature, store } = unitSquare();
    // A slanted segment (-1,-2)→(1,2.0000001) crosses the bottom edge (0,0)-(10,0)
    // PROPERLY (interiors cross, not at a line vertex) at x ≈ -2.5e-8, which the U06
    // grid (1e7 cells/deg) quantizes onto the existing corner (0,0). The old Proper
    // branch recorded that as a mid-edge cut, yielding an EdgeCutPoint AT an existing
    // vertex — a zero-length edge / duplicate-coordinate node on the 共有相手 edge
    // (bug-hunt: knife/split-geometry computeEdgeCuts). It must be skipped just like
    // the Endpoint-at-vertex case. The clean exit through the top edge stays a real cut.
    const line = createOpenKnifeLine([c(-1, -2), c(1, 2.0000001), c(6, 15)]);
    const result = executeSplit(feature, store, line);
    expect(result).toBeDefined();
    if (!result) return;
    const cornerCut = result.edgeCuts.find(
      (e) => e.coordinate.lon === 0 && e.coordinate.lat === 0,
    );
    expect(cornerCut).toBeUndefined();
    // No recorded cut sits on an existing edge endpoint (degenerate node).
    for (const cut of result.edgeCuts) {
      const startV = store.byId.get(cut.edgeStartVertexId);
      const endV = store.byId.get(cut.edgeEndVertexId);
      expect(startV).toBeDefined();
      expect(endV).toBeDefined();
      const onStart =
        startV !== undefined &&
        cut.coordinate.lon === startV.coordinate.lon &&
        cut.coordinate.lat === startV.coordinate.lat;
      const onEnd =
        endV !== undefined &&
        cut.coordinate.lon === endV.coordinate.lon &&
        cut.coordinate.lat === endV.coordinate.lat;
      expect(onStart).toBe(false);
      expect(onEnd).toBe(false);
    }
    // The genuine top-edge crossing is still recorded.
    expect(result.edgeCuts.some((e) => e.coordinate.lat === 10)).toBe(true);
  });
});

describe('closed-line split (受け入れ基準3 — interior vs exterior)', () => {
  it('an interior closed loop yields an inside piece and an outside-with-hole piece', () => {
    const { feature, store } = unitSquare();
    // A small closed square fully inside the [0,10]² face.
    const line = createClosedKnifeLine([c(3, 3), c(7, 3), c(7, 7), c(3, 7)]);
    const res = checkSplittable(feature, store, line);
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) {
      // Inside piece (intersection) is smaller than the remainder (difference).
      const small = multiPolygonAreaKm2(res.sideA.area, KNIFE_TEST_GEO) < multiPolygonAreaKm2(res.sideB.area, KNIFE_TEST_GEO) ? res.sideA : res.sideB;
      const big = multiPolygonAreaKm2(res.sideA.area, KNIFE_TEST_GEO) < multiPolygonAreaKm2(res.sideB.area, KNIFE_TEST_GEO) ? res.sideB : res.sideA;
      expect(multiPolygonAreaKm2(small.area, KNIFE_TEST_GEO)).toBeLessThan(multiPolygonAreaKm2(big.area, KNIFE_TEST_GEO));
    }
  });
});

describe('split through a hole — all pieces kept (FR-91 / 教訓5.1)', () => {
  it('splits a square-with-hole, keeping every returned piece on both sides', () => {
    const { feature, store } = squareWithHole();
    const line = createOpenKnifeLine([c(5, -5), c(5, 15)]);
    const res = checkSplittable(feature, store, line);
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) {
      // Each side has positive area (the hole removed area from both halves).
      expect(multiPolygonAreaKm2(res.sideA.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
      expect(multiPolygonAreaKm2(res.sideB.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
    }
  });
});

describe('split through a hole with an enclave + an untouched hole (FR-91 / 教訓5.1)', () => {
  it('splits a square whose left hole holds an enclave and right hole is untouched', () => {
    const { feature, store } = squareWithHoleEnclave();
    // Vertical cut at x=6 crosses the left hole [3,9]² (and its enclave [4,8]²),
    // leaving the right hole [12,16]×[4,8] untouched.
    const line = createOpenKnifeLine([c(6, -5), c(6, 25)]);
    const res = checkSplittable(feature, store, line);
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status === SPLIT_CHECK_STATUS.Splittable) {
      // Both sides have positive area and at least one piece each (片落とし禁止).
      expect(res.sideA.area.length).toBeGreaterThanOrEqual(1);
      expect(res.sideB.area.length).toBeGreaterThanOrEqual(1);
      expect(multiPolygonAreaKm2(res.sideA.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
      expect(multiPolygonAreaKm2(res.sideB.area, KNIFE_TEST_GEO)).toBeGreaterThan(0);
    }
  });
});

describe('executeSplit produces 共有辺途中切断点情報 (FR-95)', () => {
  it('records a mid-edge cut where the open line crosses an existing edge', () => {
    const { feature, store } = unitSquare();
    // Vertical cut at x=5 crosses the bottom edge (0,0)-(10,0) at (5,0) and the
    // top edge (10,10)-(0,10) at (5,10) — both mid-edge crossings.
    const line = createOpenKnifeLine([c(5, -5), c(5, 15)]);
    const result = executeSplit(feature, store, line);
    expect(result).toBeDefined();
    if (result) {
      expect(result.edgeCuts.length).toBe(2);
      const xs = result.edgeCuts.map((e) => e.coordinate.lon);
      expect(xs.every((x) => x === 5)).toBe(true);
      // Each cut identifies the ring + edge start index it crossed.
      for (const cut of result.edgeCuts) {
        expect(cut.edgeStartIndex).toBeGreaterThanOrEqual(0);
        expect(cut.ringId).toBeDefined();
      }
    }
  });

  it('has no edge cuts for a closed cut line', () => {
    const { feature, store } = unitSquare();
    const result = executeSplit(
      feature,
      store,
      createClosedKnifeLine([c(3, 3), c(7, 3), c(7, 7), c(3, 7)]),
    );
    expect(result).toBeDefined();
    if (result) expect(result.edgeCuts.length).toBe(0);
  });
});

describe('executeSplit / smallerSide', () => {
  it('re-validates and returns the same two sides (教訓5.26)', () => {
    const { feature, store } = unitSquare();
    const line = createOpenKnifeLine([c(3, -5), c(3, 15)]); // off-center → asymmetric
    const result = executeSplit(feature, store, line);
    expect(result).toBeDefined();
    if (result) {
      const smaller = smallerSide(result, KNIFE_TEST_GEO);
      const smallerArea = smaller === 'a' ? multiPolygonAreaKm2(result.sideA.area, KNIFE_TEST_GEO) : multiPolygonAreaKm2(result.sideB.area, KNIFE_TEST_GEO);
      const otherArea = smaller === 'a' ? multiPolygonAreaKm2(result.sideB.area, KNIFE_TEST_GEO) : multiPolygonAreaKm2(result.sideA.area, KNIFE_TEST_GEO);
      expect(smallerArea).toBeLessThanOrEqual(otherArea);
    }
  });

  it('returns undefined for a non-splittable input', () => {
    const { feature, store } = unitSquare();
    expect(executeSplit(feature, store, createOpenKnifeLine([c(-5, -5), c(15, -5)]))).toBeUndefined();
  });
});

// --- 1 辺で経度 180 度以上を渡る辺 (N-51 / 技術方針 §6.8) --------------------
//
// 保存形式は「隣り合う頂点は最短方向で繋がっている」と仮定して経度を連続量へ戻すので、
// 1 辺で 180 度以上を渡る形は保存して読み直すと必ず別の形になる。追加の道具では既に
// 断っているので、ナイフでも同じ関門を通す (増分 3 の手直し / 教訓 5.29 単一真実源)。

/** 横に長いが 1 辺はどれも 90 度以下 ―― それ自体は保存できる面。 */
function wideLeaf() {
  return squareLeaf('wide', [
    c(-170, 0),
    c(-90, 0),
    c(0, 0),
    c(90, 0),
    c(170, 0),
    c(170, 10),
    c(90, 10),
    c(0, 10),
    c(-90, 10),
    c(-170, 10),
  ]);
}

/** 片の面積（連続へ戻してから、外周は足し、穴は引く）。 */
function pieceArea(mp: GeoMultiPolygon): number {
  let total = 0;
  for (const poly of alignMultiPolygon(mp)) {
    poly.forEach((ring, r) => {
      let s = 0;
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length]!;
        s += p.lon * q.lat - q.lon * p.lat;
      });
      total += (r === 0 ? 1 : -1) * Math.abs(s / 2);
    });
  }
  return total;
}

/** 分割の提案を組み、片が引く頂点の id を全部集める。 */
function splitProposalVertexIds(
  feature: ReturnType<typeof squareLeaf>['feature'],
  store: ReturnType<typeof squareLeaf>['store'],
  line: ReturnType<typeof createOpenKnifeLine>,
): ReadonlySet<string> {
  const result = executeSplit(feature, store, line);
  if (result === undefined) throw new Error('切れない');
  const proposal = assembleSplitProposal({
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoice(INHERITANCE_SIDE.A),
    nonInherited: {
      attributes: createBasicAttributes('新しい片', 0, 100),
      color: createColorInfo(false, '#abc', '#def', '#123'),
    },
    ids: freshIdPorts(),
  });
  const shapes = [proposal.inheritorShape, ...proposal.newFeatures.map((f) => f.shape)];
  return new Set(shapes.flatMap((s) => s.rings.flatMap((r) => r.vertexIds.map(String))));
}

/**
 * 緯度 -90 の線を通って経度 -180..179 を一周する面（実データの area-188 の形）。南の辺は 90 度ごとの
 * 頂点で戻るので、1 辺はどれも 90 度以下。面積は北の折れ線と緯度 -90 の間の台形 4 つ。
 */
function polarCapLeaf() {
  return squareLeaf('pole', [
    c(-180, -70),
    c(-90, -65),
    c(0, -70),
    c(90, -65),
    c(179, -70),
    c(179, -90),
    c(90, -90),
    c(0, -90),
    c(-90, -90),
    c(-180, -90),
  ]);
}
const POLAR_CAP_AREA = (90 * 45) / 2 * 3 + (89 * 45) / 2;

describe('checkSplittable — 集合演算が消した一直線上の頂点を挿し直し、長い辺を作らない (N-51・B272)', () => {
  it('横長の面を横向きに切っても、片の辺が 1 本の長い辺に化けず、形と頂点の id が残る', () => {
    const { feature, store } = wideLeaf();
    // 緯度 5 を西端の外から東端の外まで貫く分断線（1 辺はどれも 90 度以下で引く）。集合演算では
    // 一直線上に並ぶ途中の頂点が削除され、断片の下辺が −170°→170° の 1 本になる。元の頂点を
    // 挿入し直すので、どの辺も 90 度以下のまま。
    const line = createOpenKnifeLine([c(-175, 5), c(-90, 5), c(0, 5), c(90, 5), c(175, 5)]);
    const res = checkSplittable(feature, store, line);
    if (res.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(res.reason);
    const areas = res.pieces!.map((p) => pieceArea(p.area));
    expect(areas[0]).toBeCloseTo(340 * 5, 6);
    expect(areas[1]).toBeCloseTo(340 * 5, 6);
    const ids = splitProposalVertexIds(feature, store, line);
    for (const id of ['wide-v1', 'wide-v2', 'wide-v3', 'wide-v6', 'wide-v7', 'wide-v8']) {
      expect(ids.has(id)).toBe(true);
    }
  });

  it('南極点の行で世界を一周する面から、閉じた線で小さな四角を切り出せる', () => {
    const { feature, store } = polarCapLeaf();
    const line = createClosedKnifeLine([c(0, -88), c(1, -88), c(1, -87), c(0, -87)]);
    const res = checkSplittable(feature, store, line);
    if (res.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(res.reason);
    const areas = res.pieces!.map((p) => pieceArea(p.area)).sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(1, 6);
    expect(areas[1]).toBeCloseTo(POLAR_CAP_AREA - 1, 6);
    const ids = splitProposalVertexIds(feature, store, line);
    for (const id of ['pole-v6', 'pole-v7', 'pole-v8']) expect(ids.has(id)).toBe(true);
  });

  it('南極点の行で世界を一周する面を、開いた線で南北に 2 つへ切れる', () => {
    const { feature, store } = polarCapLeaf();
    // 経度 10 を、面の北の外から南極点の外まで貫く。
    const line = createOpenKnifeLine([c(10, -50), c(10, -95)]);
    const res = checkSplittable(feature, store, line);
    if (res.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(res.reason);
    const areas = res.pieces!.map((p) => pieceArea(p.area));
    expect(areas.length).toBe(2);
    // 切り口と北の辺の交点は格子へ丸めるので、面積は格子の幅ぶんだけずれうる。
    expect(areas[0]! + areas[1]!).toBeCloseTo(POLAR_CAP_AREA, 4);
    const ids = splitProposalVertexIds(feature, store, line);
    for (const id of ['pole-v6', 'pole-v7', 'pole-v8']) expect(ids.has(id)).toBe(true);
  });

  it('長い辺が片方の片にしか無くても、切り口の上の線の点は両方の片に戻る（切り口の頂点が食い違わない）', () => {
    const { feature, store } = polarCapLeaf();
    // 西の片（経度 -180..10）の南の辺だけが長くなる。線の途中の点 (10,-80) は切り口の上にある。
    const line = createOpenKnifeLine([c(10, -50), c(10, -80), c(10, -95)]);
    const res = checkSplittable(feature, store, line);
    if (res.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(res.reason);
    expect(res.pieces!.length).toBe(2);
    for (const piece of res.pieces!) {
      const has = piece.area.some((poly) =>
        poly.some((ring) => ring.some((p) => p.lon === 10 && p.lat === -80)),
      );
      expect(has).toBe(true);
    }
  });

  it('日付変更線をまたぐ普通の面を切るのは断られない (誤爆防止)', () => {
    // 代表値では 160° の隣に −170° が来る面 ―― 連続経度では [160,190] の幅 30 度の面で、長い
    // 辺は 1 本も無い。折りたたんだ値のまま計算すると 330 度に見えてしまうため、この形状が
    // 通ることを固定する（long-edge.ts の「入力は連続経度」の契約）。
    const { feature, store } = squareLeaf('seam', [c(160, 0), c(-170, 0), c(-170, 10), c(160, 10)]);
    const res = checkSplittable(feature, store, createOpenKnifeLine([c(175, -5), c(175, 15)]));
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
  });
});

// B143: 分断線の点は記録しない。断片の頂点は元の辺との交点と、面の内側にある線の点だけなので、線を
// 地図の上端（北緯 90 度より上）から引いても、断片は世界の中に収まる。分割の処理が線の点を
// 拒否しないのはこのため（極に接した面を外から分割できる）。
describe('分けるの線を世界の外から引いても、片は世界の中に収まる（B143）', () => {
  it('北緯 80〜90 度の面を、北緯 120 度から引いた縦の線で切る', () => {
    const { feature, store } = squareLeaf('polar', [c(0, 80), c(10, 80), c(10, 90), c(0, 90)]);
    const res = checkSplittable(feature, store, createOpenKnifeLine([c(5, 120), c(5, 70)]));
    expect(res.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (res.status !== SPLIT_CHECK_STATUS.Splittable) return;
    const lats = [res.sideA, res.sideB].flatMap((side) =>
      side.area.flatMap((poly) => poly.flatMap((ring) => ring.map((p) => p.lat))),
    );
    expect(lats.length).toBeGreaterThan(0);
    expect(Math.max(...lats)).toBeLessThanOrEqual(90);
    expect(Math.min(...lats)).toBeGreaterThanOrEqual(80);
  });
});

// 審査の指摘（B325）: 断片の大小を赤道長 40075・扁平率 0 の固定値で比較していたため、扁平率の大きい
// 惑星では、既定の継承先と小さい方の枠が、板に表示する面積の大小と逆になっていた。現在は板の面積と
// 同じ `pieceAreasKm2`（プロジェクトの惑星）で比較する。
describe.each([0, 0.1, 0.3])(
  '扁平率 %s の惑星で、経度 0〜10・緯度 0〜80 の面を緯度 35 で横に切る',
  (flattening) => {
    it('既定の継承先と小さい方の枠が、板に出す面積の大小と同じ', () => {
      const { feature, store } = squareLeaf('k', [c(0, 0), c(10, 0), c(10, 80), c(0, 80)]);
      const res = executeSplit(feature, store, createOpenKnifeLine([c(-5, 35), c(15, 35)]));
      expect(res).toBeDefined();
      const geo = createGeoParams(40075, flattening);
      const pieces = res!.pieces ?? [res!.sideA, res!.sideB];
      const shown = pieceAreasKm2(res!, geo);
      expect(shown).toEqual(pieces.map((p) => multiPolygonAreaKm2(p.area, geo)));
      const largest = shown.indexOf(Math.max(...shown));
      const smallest = shown.indexOf(Math.min(...shown));
      expect(largestPieceIndex(res!, geo)).toBe(largest);
      expect(smallestPieceIndex(res!, geo)).toBe(smallest);
      // 南の片（緯度 0〜35）と北の片（35〜80）の大小は、扁平率で入れ替わる（測地緯度では
      // 扁平率が大きいほど高緯度の面積が大きい）。球では南が大きく、扁平率 0.3 では北が大きい。
      const south = pieces.findIndex((p) => p.area.flat(2).every((v) => v.lat <= 35));
      if (flattening === 0) expect(largest).toBe(south);
      if (flattening === 0.3) expect(smallest).toBe(south);
    });
  },
);

// B312: 幾何的に同じ面積の断片は、一直線上の頂点がどちらの断片に含まれるかで面積の計算値が最後の
// 桁だけ変動し、既定の継承先が頂点の位置で決まっていた。面積計算が保証する精度（相対 1e-12）の
// 範囲内は同面積とみなし、若い番号を選ぶ。
describe('B312: 同じ面積の片の既定は一直線上の頂点の位置で変わらない', () => {
  const splitAt = (collinearLon: number, cutLon: number) => {
    const { feature, store } = squareLeaf('k', [
      c(0, 0),
      c(10, 0),
      c(10, 15),
      c(collinearLon, 15),
      c(0, 15),
    ]);
    const res = executeSplit(feature, store, createOpenKnifeLine([c(cutLon, -5), c(cutLon, 20)]));
    expect(res).toBeDefined();
    return res!;
  };

  it.each([0, 0.0033528])('扁平率 %s で、経度5の縦切りは両片とも同じ面積として先の片が既定', (flattening) => {
    const geo = createGeoParams(40075, flattening);
    for (const collinearLon of [3, 7]) {
      const res = splitAt(collinearLon, 5);
      expect(largestPieceIndex(res, geo)).toBe(0);
      expect(smallestPieceIndex(res, geo)).toBe(0);
    }
  });

  it.each([1e170, 1e-170])(
    '赤道長 %s km でも片の大小は決まる（面積の溢れ・潰れで -1 にならない）',
    (equatorKm) => {
      // 経度3の縦切り: 西の片（幅3）より東の片（幅7）が大きい。
      const res = splitAt(3, 3);
      const geo = createGeoParams(equatorKm, 0);
      const east = (res.pieces ?? [res.sideA, res.sideB]).findIndex((p) =>
        p.area.flat(2).every((v) => v.lon >= 3),
      );
      expect(east).toBeGreaterThanOrEqual(0);
      expect(largestPieceIndex(res, geo)).toBe(east);
      expect(smallestPieceIndex(res, geo)).toBe(1 - east);
      expect(smallerSide(res, geo)).toBe(east === 0 ? 'b' : 'a');
    },
  );

  it('切り口を1目盛りずらした本物の僅差では、大きい方が既定のまま', () => {
    const res = splitAt(3, 5.0000001);
    const areas = pieceAreasKm2(res, KNIFE_TEST_GEO);
    const west = (res.pieces ?? [res.sideA, res.sideB]).findIndex((p) =>
      p.area.flat(2).every((v) => v.lon <= 5.0000001),
    );
    expect(areas[west]!).toBeGreaterThan(areas[1 - west]!);
    expect(largestPieceIndex(res, KNIFE_TEST_GEO)).toBe(west);
  });
});
