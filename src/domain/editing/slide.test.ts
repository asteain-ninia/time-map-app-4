// U24 受け入れ基準6 / 7 — edge slide: detection ≠ response, tangential slide,
// existing contact (t=0), tunnel/尖り飛び越し guard (FR-28 / FR-89, 教訓5.38).

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  constrainSetSlide,
  constrainSlide,
  type BoundaryEdge,
  type CandidateTerminal,
  type ParentContainment,
} from './slide';
import { coord } from './fixtures';
import { pointInCells, pointInPolygon, POINT_LOCATION } from '../geometry/predicates';
import { QUANTIZE_SCALE, quantizeCoordinate, toCellCoordinates } from '../geometry/quantize';
import type { GeoPolygon } from '../geometry/types';
import { coordinatesEqual, type WorldCoordinate } from '../coordinate';

/**
 * 目盛りの整数で、面の内側（境界を除く）にあるかを判定する。度の値で判定すると、斜めの辺にちょうど乗った点も内側と
 * 判定することがある。
 */
const strictlyInsideInCells = (p: WorldCoordinate, polygon: GeoPolygon): boolean =>
  pointInCells(toCellCoordinates([p])[0]!, polygon.map(toCellCoordinates)) === POINT_LOCATION.Inside;

// A unit square terminal occupying lon [0,4] × lat [0,4].
const SQUARE: GeoPolygon = [[coord(0, 0), coord(4, 0), coord(4, 4), coord(0, 4)]];

// Its four boundary edges (closed ring), keyed for highlight identity.
const SQUARE_EDGES: BoundaryEdge[] = [
  { featureId: 'T', edgeKey: 'r:0', a: coord(0, 0), b: coord(4, 0) },
  { featureId: 'T', edgeKey: 'r:1', a: coord(4, 0), b: coord(4, 4) },
  { featureId: 'T', edgeKey: 'r:2', a: coord(4, 4), b: coord(0, 4) },
  { featureId: 'T', edgeKey: 'r:3', a: coord(0, 4), b: coord(0, 0) },
];

const SQUARE_CAND: CandidateTerminal = { featureId: 'T', polygon: SQUARE };

describe('constrainSlide — no collision (受け入れ基準8 軽量 passthrough)', () => {
  it('passes the target through unchanged when nothing is contacted', () => {
    const r = constrainSlide({
      start: coord(-5, 2),
      target: coord(-3, 2),
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.collided).toBe(false);
    expect(r.boundaries).toHaveLength(0);
    expect(r.position).toEqual({ lon: -3, lat: 2 });
  });
});

describe('constrainSlide — detection by segment crossing, not target inclusion (受け入れ基準7)', () => {
  it('detects a crossing when the START→TARGET segment crosses an edge', () => {
    // Move from outside (left) to inside the square: the segment crosses the left edge.
    const r = constrainSlide({
      start: coord(-1, 2),
      target: coord(2, 2), // target is INSIDE the square
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.collided).toBe(true);
    expect(r.boundaries.length).toBeGreaterThan(0);
    // The final position must NOT be strictly inside the square.
    expect(r.position.lon).toBeLessThanOrEqual(0.0001);
  });

  it('尖り飛び越し: a fast move whose target lands back OUTSIDE still cannot pass through', () => {
    // Start left of the square, target right of it: the straight segment would
    // tunnel through. Detection must catch the crossing and slide, not let it pass.
    const r = constrainSlide({
      start: coord(-1, 2),
      target: coord(6, 2), // both endpoints outside, segment passes through interior
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.collided).toBe(true);
    // The vertex is stopped at / slides along the entry edge (left edge lon≈0),
    // never emerging on the far side at lon 6.
    expect(r.position.lon).toBeLessThan(4);
  });
});

// A diamond (rotated square) terminal whose convex tips lie ON the axes, so a
// horizontal sweep passes EXACTLY through the left tip (0,2) and right tip (4,2).
// Every edge is oblique, so a path through a tip touches two edges only at that
// shared VERTEX (Endpoint relation, never Proper) — the 尖り飛び越し gap.
const DIAMOND: GeoPolygon = [[coord(2, 0), coord(4, 2), coord(2, 4), coord(0, 2)]];
const DIAMOND_EDGES: BoundaryEdge[] = [
  { featureId: 'D', edgeKey: 'r:0', a: coord(2, 0), b: coord(4, 2) },
  { featureId: 'D', edgeKey: 'r:1', a: coord(4, 2), b: coord(2, 4) },
  { featureId: 'D', edgeKey: 'r:2', a: coord(2, 4), b: coord(0, 2) },
  { featureId: 'D', edgeKey: 'r:3', a: coord(0, 2), b: coord(2, 0) },
];
const DIAMOND_CAND: CandidateTerminal = { featureId: 'D', polygon: DIAMOND };

describe('constrainSlide — 尖り飛び越し through a convex VERTEX (受け入れ基準6 / FR-28)', () => {
  it('tunnel-through: a sweep whose target lands back OUTSIDE cannot pass through a tip', () => {
    // Start left of the diamond, target right of it: the straight path passes
    // exactly through the left tip (0,2) and the interior. Both endpoints outside.
    const r = constrainSlide({
      start: coord(-1, 2),
      target: coord(5, 2),
      edges: DIAMOND_EDGES,
      candidates: [DIAMOND_CAND],
    });
    expect(r.collided).toBe(true);
    expect(r.boundaries.length).toBeGreaterThan(0);
    // Must NOT emerge on the far side at lon 5: the tip contact stops/slides it.
    expect(r.position.lon).toBeLessThan(5);
    // And it must not be left strictly inside the diamond.
    expect(strictlyInsideInCells(r.position, DIAMOND)).toBe(false);
  });

  it('target-inside: a sweep toward an interior point through a tip is constrained', () => {
    const r = constrainSlide({
      start: coord(-1, 2),
      target: coord(2, 2), // centre of the diamond (interior), path enters via left tip
      edges: DIAMOND_EDGES,
      candidates: [DIAMOND_CAND],
    });
    expect(r.collided).toBe(true);
    expect(strictlyInsideInCells(r.position, DIAMOND)).toBe(false);
  });

  // Regression for the FRESH-CROSSING tangential-slide leak: on an OBLIQUE edge the
  // tangential slide projects along the edge LINE, which re-enters the interior past
  // the shared convex vertex, so the committed position landed STRICTLY INSIDE the
  // diamond. The two axis-aligned/horizontal cases above miss it; only oblique entry
  // angles trigger it. These three are concrete reproductions from a 40000-move fuzz.
  it.each([
    { start: coord(1.8745, -0.9784), target: coord(2.1761, 2.7848) },
    { start: coord(-1.0746, 6.5471), target: coord(2.272, -0.2547) },
    { start: coord(4.8237, -0.0648), target: coord(-1.407, 6.2188) },
  ])('oblique entry never leaves the vertex strictly inside (start=$start)', ({ start, target }) => {
    // Precondition shared by every frame: the start is outside the candidate.
    expect(strictlyInsideInCells(start, DIAMOND)).toBe(false);
    const r = constrainSlide({ start, target, edges: DIAMOND_EDGES, candidates: [DIAMOND_CAND] });
    expect(strictlyInsideInCells(r.position, DIAMOND)).toBe(false);
  });

  it('property: a randomized oblique move from outside is never left strictly inside', () => {
    fc.assert(
      fc.property(
        // Start strictly OUTSIDE the diamond (its bounding box is lon/lat [0,4], the
        // diamond occupies |lon-2|+|lat-2| <= 2). Sample a wide box and reject the
        // few starts that fall inside so every case respects the frame precondition.
        fc.record({
          sx: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
          tx: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          fc.pre(!strictlyInsideInCells(start, DIAMOND));
          const target = coord(tx, ty);
          const r = constrainSlide({
            start,
            target,
            edges: DIAMOND_EDGES,
            candidates: [DIAMOND_CAND],
          });
          // The committed final position must never be strictly inside (FR-28 / FR-89).
          expect(strictlyInsideInCells(r.position, DIAMOND)).toBe(false);
        },
      ),
      { numRuns: 5000 },
    );
  });
});

describe('constrainSlide — tangential response (受け入れ基準6)', () => {
  it('drops the normal component and keeps tangential motion along the edge', () => {
    // Start just left of the left edge, move diagonally into the square (right+up).
    // The left edge is vertical (lat axis); tangential = vertical motion only.
    const r = constrainSlide({
      start: coord(-0.001, 1),
      target: coord(2, 3), // +2 lon (normal, into square), +2 lat (tangential, up)
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.collided).toBe(true);
    // Slid along the vertical left edge: lon stays ~0 (no penetration), lat rises.
    expect(r.position.lon).toBeLessThanOrEqual(0.01);
    expect(r.position.lat).toBeGreaterThan(1);
  });
});

describe('constrainSlide — existing contact t=0 (受け入れ基準7, 教訓5.38)', () => {
  it('does NOT re-stop a move that starts already touching; allows tangential motion', () => {
    // Start ON the left edge (t=0 pre-existing contact), move diagonally: +lon
    // penetrates (dropped) and +lat is tangential along the vertical edge (kept).
    const r = constrainSlide({
      start: coord(0, 1), // on the left edge
      target: coord(1, 3), // +1 lon (into square, normal) +2 lat (along edge)
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    // It is allowed to slide UP along the edge rather than frozen, and reports the
    // boundary it is sliding along (highlight). 教訓5.38: existing contact not re-stopped.
    expect(r.collided).toBe(true);
    expect(r.boundaries.length).toBeGreaterThan(0);
    expect(r.position.lat).toBeGreaterThan(1); // moved tangentially up
    expect(r.position.lon).toBeLessThanOrEqual(0.01); // no penetration
  });
});

// --- INVERSE containment: a hole/enclave vertex must stay inside its parent ----
// (受け入れ基準6 第4項 / FR-89, judged via U07's containment predicate). PARENT is
// the territory the hole is punched into / the hole the enclave sits in. The vertex
// must never exit PARENT's outer boundary.

// A large parent territory occupying lon/lat [0,10]. The hole/enclave vertex lives
// inside it and must not leave it.
const PARENT_POLY: GeoPolygon = [[coord(0, 0), coord(10, 0), coord(10, 10), coord(0, 10)]];
const PARENT_EDGES: BoundaryEdge[] = [
  { featureId: 'SELF', edgeKey: 'p:0', a: coord(0, 0), b: coord(10, 0) },
  { featureId: 'SELF', edgeKey: 'p:1', a: coord(10, 0), b: coord(10, 10) },
  { featureId: 'SELF', edgeKey: 'p:2', a: coord(10, 10), b: coord(0, 10) },
  { featureId: 'SELF', edgeKey: 'p:3', a: coord(0, 10), b: coord(0, 0) },
];
const PARENT_CONTAINMENT: ParentContainment = {
  featureId: 'SELF',
  polygon: PARENT_POLY,
  edges: PARENT_EDGES,
};

describe('constrainSlide — 穴/飛び地頂点は親外周を横切らない (受け入れ基準6 第4項 / FR-89, U07述語)', () => {
  it('passthrough: a move that stays inside the parent is unconstrained', () => {
    const r = constrainSlide({
      start: coord(5, 5),
      target: coord(6, 7), // still well inside the parent
      edges: [],
      candidates: [],
      containment: PARENT_CONTAINMENT,
    });
    expect(r.collided).toBe(false);
    expect(r.position).toEqual({ lon: 6, lat: 7 });
  });

  it('constrains a move that would EXIT the parent outer boundary (right edge)', () => {
    // Drag a hole vertex from inside toward the right, crossing the parent's right
    // edge (lon=10). The vertex must stay inside (lon <= 10), sliding along the edge.
    const r = constrainSlide({
      start: coord(8, 5),
      target: coord(13, 5), // would leave the parent through the right edge
      edges: [],
      candidates: [],
      containment: PARENT_CONTAINMENT,
    });
    expect(r.collided).toBe(true);
    expect(r.boundaries.length).toBeGreaterThan(0);
    // Never outside the parent: lon must not exceed the right boundary; the slid
    // position sits ON the boundary (legal containment, not strictly inside nor out).
    expect(r.position.lon).toBeLessThanOrEqual(10.0001);
    expect(pointInPolygonOutside(r.position)).toBe(false);
  });

  it('in→in: a straight path that stays inside the parent is accepted', () => {
    // 始点も目的地も中、直線も親の中だけを通るので、目的地がそのまま通る。
    const r = constrainSlide({
      start: coord(9, 1),
      target: coord(9, 9),
      edges: [],
      candidates: [],
      containment: PARENT_CONTAINMENT,
    });
    expect(r.collided).toBe(false);
    expect(r.position).toEqual({ lon: 9, lat: 9 });
  });

  it('尖り飛び越し inverse: 凹んだ親では始点も目的地も中でも途中だけ外へ出る引きが外で止まらない', () => {
    // L 字の親。右上（lon > 4 かつ lat > 4）が欠けで、親の外。
    const lPoly: GeoPolygon = [
      [coord(0, 0), coord(10, 0), coord(10, 4), coord(4, 4), coord(4, 10), coord(0, 10)],
    ];
    const ring = lPoly[0]!;
    const lContainment: ParentContainment = {
      featureId: 'SELF',
      polygon: lPoly,
      edges: ring.map((a, i) => ({
        featureId: 'SELF',
        edgeKey: `p:${i}`,
        a,
        b: ring[(i + 1) % ring.length]!,
      })),
    };
    const start = coord(8, 2);
    const target = coord(2, 8);
    // 始点・目的地は中、直線の中点 (5, 5) は欠けの中（親の外）。
    expect(strictlyInsideInCells(start, lPoly)).toBe(true);
    expect(strictlyInsideInCells(target, lPoly)).toBe(true);
    expect(
      pointInCells(toCellCoordinates([coord(5, 5)])[0]!, lPoly.map(toCellCoordinates)),
    ).toBe(POINT_LOCATION.Outside);
    const r = constrainSlide({
      start,
      target,
      edges: [],
      candidates: [],
      containment: lContainment,
    });
    // 終点が親の外にならないことだけを見る。目的地で止まるか途中かは今の動きを報告する。
    expect(
      pointInCells(toCellCoordinates([r.position])[0]!, lPoly.map(toCellCoordinates)),
    ).not.toBe(POINT_LOCATION.Outside);
  });

  it('tangential slide along the parent boundary when pushed straight out', () => {
    // Push diagonally out past the right edge: the outward (normal) component is
    // dropped, the along-edge (lat) component is kept → slides up the right edge.
    const r = constrainSlide({
      start: coord(9.999, 3),
      target: coord(12, 6), // +lon exits (dropped), +lat tangential (kept)
      edges: [],
      candidates: [],
      containment: PARENT_CONTAINMENT,
    });
    expect(r.collided).toBe(true);
    expect(r.position.lon).toBeLessThanOrEqual(10.0001);
    expect(r.position.lat).toBeGreaterThan(3); // slid up along the right edge
    // On the boundary (lon≈10) counts as contained, not strictly inside nor outside.
    expect(r.position.lon).toBeLessThanOrEqual(10.0001);
  });

  it('property: a hole vertex starting inside the parent is never left outside it', () => {
    fc.assert(
      fc.property(
        fc.record({
          sx: fc.double({ min: 0.5, max: 9.5, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: 0.5, max: 9.5, noNaN: true, noDefaultInfinity: true }),
          tx: fc.double({ min: -5, max: 15, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -5, max: 15, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          // Frame precondition: the previous accepted position is inside the parent.
          fc.pre(strictlyInsideInCells(start, PARENT_POLY));
          const r = constrainSlide({
            start,
            target: coord(tx, ty),
            edges: [],
            candidates: [],
            containment: PARENT_CONTAINMENT,
          });
          // The committed position must never be strictly outside the parent (FR-89).
          expect(pointInPolygonOutside(r.position)).toBe(false);
        },
      ),
      { numRuns: 5000 },
    );
  });
});

function pointInPolygonOutside(p: { lon: number; lat: number }): boolean {
  // Strictly outside the parent square [0,10]^2 (boundary counts as contained).
  return p.lon < -0.0001 || p.lon > 10.0001 || p.lat < -0.0001 || p.lat > 10.0001;
}

// --- containment + another terminal INSIDE the parent (受け入れ基準6 / FR-28 / FR-89)
// A hole/enclave vertex constrained to stay inside its parent must STILL never be
// relocated strictly inside another terminal by the containment pass. Regression for
// the U24 high blocker: the containment pass ran AFTER the other-terminal pass and
// could teleport the vertex into another terminal (graze/denormal fallback) with no
// final other-terminal re-check. OTHER occupies lon[7,10] × lat[4,7] inside PARENT.
const OTHER_POLY: GeoPolygon = [[coord(7, 4), coord(10, 4), coord(10, 7), coord(7, 7)]];
const OTHER_EDGES: BoundaryEdge[] = [
  { featureId: 'OTHER', edgeKey: 'o:0', a: coord(7, 4), b: coord(10, 4) },
  { featureId: 'OTHER', edgeKey: 'o:1', a: coord(10, 4), b: coord(10, 7) },
  { featureId: 'OTHER', edgeKey: 'o:2', a: coord(10, 7), b: coord(7, 7) },
  { featureId: 'OTHER', edgeKey: 'o:3', a: coord(7, 7), b: coord(7, 4) },
];
const OTHER_CAND: CandidateTerminal = { featureId: 'OTHER', polygon: OTHER_POLY };

describe('constrainSlide — containment must not seat the vertex inside another terminal (U24 blocker / FR-28 / FR-89)', () => {
  it('exact fuzz CEX: denormal target on the parent boundary does not teleport into OTHER', () => {
    // The recorded counterexample: start inside the parent but outside OTHER; target
    // has a denormal lon (-5e-324) that reads Outside-the-parent without a PROPER
    // crossing. The old graze fallback slid the full tangential motion along the edge
    // nearest the START (the right edge), teleporting the vertex into OTHER.
    const r = constrainSlide({
      start: coord(9.773494169154299, 0.2265058308457011),
      target: coord(-5e-324, 6.17847495),
      edges: OTHER_EDGES,
      candidates: [OTHER_CAND],
      containment: PARENT_CONTAINMENT,
    });
    expect(strictlyInsideInCells(r.position, OTHER_POLY)).toBe(false);
    expect(pointInPolygonOutside(r.position)).toBe(false);
  });

  it('property: a contained vertex is never relocated strictly inside another terminal', () => {
    fc.assert(
      fc.property(
        fc.record({
          sx: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          tx: fc.double({ min: -5, max: 15, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -5, max: 15, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          // Frame precondition: the previous accepted position is inside the parent and
          // OUTSIDE every other terminal (a legal vertex position).
          fc.pre(strictlyInsideInCells(start, PARENT_POLY));
          fc.pre(!strictlyInsideInCells(start, OTHER_POLY));
          const r = constrainSlide({
            start,
            target: coord(tx, ty),
            edges: OTHER_EDGES,
            candidates: [OTHER_CAND],
            containment: PARENT_CONTAINMENT,
          });
          // BOTH invariants must hold on the committed position: inside the parent AND
          // outside the other terminal (受け入れ基準6 第4項 + 末端地物同士が重ならない).
          expect(pointInPolygonOutside(r.position)).toBe(false);
          expect(strictlyInsideInCells(r.position, OTHER_POLY)).toBe(false);
        },
      ),
      { numRuns: 20000 },
    );
  });
});

// --- The containment pass runs LAST; its FINAL fallback must satisfy BOTH
// invariants (受け入れ基準6 第4項 + 末端地物同士が重ならない / FR-28 / FR-89).
//
// The containment pass (constrainWithinParent) is fed `preContainmentPos` — the
// output of the other-terminal pass. That value is candidate-safe (the re-check before
// the containment pass guarantees it) but, by the very reason constrainWithinParent is
// invoked, it can be OUTSIDE the parent (it is the position that drifted out of the
// parent region). The post-containment guard must not have an ORDERING
// ASYMMETRY where the outside-parent revert re-checks its fallback but the
// inside-candidate revert falls
// back to `preContainmentPos` WITHOUT re-asserting parent containment — so when the
// containment-corrected position happened to land inside another terminal, the committed
// result could be `preContainmentPos`, which can be outside the parent (a hole/enclave
// vertex escaping its parent ring). The fix commits the first of
// [containment-result, preContainmentPos, start] that satisfies BOTH invariants.
//
// This block locks that contract: across drags whose targets reach far OUTSIDE the
// parent (so preContainmentPos is genuinely parent-outside, the bug's precondition),
// past an other-terminal that sits INSIDE the parent, the committed position must NEVER
// be outside the parent NOR strictly inside the other terminal — whichever fallback the
// guard takes. Geometry is axis-aligned (the OTHER square inside the parent, reused
// from the U24-blocker fixtures) to isolate the containment-fallback ordering from
// unrelated oblique-edge numerics.
describe('constrainSlide — containment FINAL fallback commits a position safe on BOTH invariants (bughunt2 ordering asymmetry / FR-28 / FR-89)', () => {
  it('a contained vertex dragged far out past the parent boundary, alongside an inside terminal, stays inside the parent', () => {
    // Start inside the parent (and outside OTHER); target far OUTSIDE the parent right
    // edge at OTHER's latitude band, so the other-terminal pass yields a parent-OUTSIDE
    // preContainmentPos and the containment pass must pull it back without ever
    // committing the parent-outside fallback.
    const r = constrainSlide({
      start: coord(9.5, 1), // inside the parent, BELOW the OTHER terminal (lat<4)
      target: coord(40, 5.5), // far outside the parent (lon ≫ 10), at OTHER's lat band
      edges: OTHER_EDGES,
      candidates: [OTHER_CAND],
      containment: PARENT_CONTAINMENT,
    });
    expect(pointInPolygonOutside(r.position)).toBe(false);
    expect(strictlyInsideInCells(r.position, OTHER_POLY)).toBe(false);
  });

  it('property: with targets reaching far outside the parent, the commit is NEVER outside the parent NOR inside the other terminal', () => {
    fc.assert(
      fc.property(
        fc.record({
          sx: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          // Targets reach well beyond the parent in BOTH directions so the containment
          // pass is repeatedly exercised with a parent-OUTSIDE preContainmentPos (the
          // bug's precondition: the fallback source itself violates containment).
          tx: fc.double({ min: -30, max: 40, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -30, max: 40, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          // Frame precondition: the previous accepted position is inside the parent and
          // outside the other terminal (a legal vertex) — safe on BOTH invariants.
          fc.pre(strictlyInsideInCells(start, PARENT_POLY));
          fc.pre(!strictlyInsideInCells(start, OTHER_POLY));
          const r = constrainSlide({
            start,
            target: coord(tx, ty),
            edges: OTHER_EDGES,
            candidates: [OTHER_CAND],
            containment: PARENT_CONTAINMENT,
          });
          // The committed position must satisfy BOTH invariants — the fix guarantees
          // the final fallback never commits a parent-outside (or candidate-inside)
          // point even when the inside-candidate fallback's source (preContainmentPos)
          // is itself outside the parent.
          expect(pointInPolygonOutside(r.position)).toBe(false);
          expect(strictlyInsideInCells(r.position, OTHER_POLY)).toBe(false);
        },
      ),
      { numRuns: 30000 },
    );
  });
});

// --- When a fallback PINS the vertex back at the frame start (no net
// motion), the result must report NO slide — collided=false and an EMPTY boundary
// list (受け入れ基準6・7 / 教訓5.18). The containment pass runs LAST and accumulates
// `collided`/`boundaries` for a slide it then ABANDONS: if neither the containment
// result nor `preContainmentPos` satisfies BOTH invariants the committed position
// rolls back to the input `start`, yet `collided`/`boundaries` were left set. The
// render layer would then HIGHLIGHT a boundary edge the (un-moved) vertex is not
// actually riding — the vertex sits at the previous frame's position, not on the
// contact edge — so the user would see a collision/highlight despite the vertex
// not having moved one bit. Every "rolled back to start" branch therefore
// follows the invariant "collided/boundaries ⇒ the vertex was actually
// displaced from start".
//
// Fixture: OTHER STRADDLES the parent's right edge (lon=10) — lon[9,11] × lat[4,7] —
// so the containment slide up the right edge re-enters OTHER (containment result fails
// the candidate invariant) while `preContainmentPos` lies OUTSIDE the parent (the
// other-terminal pass pushed past lon=10): both fallbacks are rejected, forcing
// pos=start with a parent-edge boundary already recorded. This is the exact path
// where reporting collided=true at an unmoved position would be wrong.
const STRADDLE_OTHER_POLY: GeoPolygon = [[coord(9, 4), coord(11, 4), coord(11, 7), coord(9, 7)]];
const STRADDLE_OTHER_EDGES: BoundaryEdge[] = [
  { featureId: 'OTHER', edgeKey: 'so:0', a: coord(9, 4), b: coord(11, 4) },
  { featureId: 'OTHER', edgeKey: 'so:1', a: coord(11, 4), b: coord(11, 7) },
  { featureId: 'OTHER', edgeKey: 'so:2', a: coord(11, 7), b: coord(9, 7) },
  { featureId: 'OTHER', edgeKey: 'so:3', a: coord(9, 7), b: coord(9, 4) },
];
const STRADDLE_OTHER_CAND: CandidateTerminal = { featureId: 'OTHER', polygon: STRADDLE_OTHER_POLY };

describe('constrainSlide — a fallback that pins the vertex at start reports NO slide (bughunt2 boundary/collided consistency / 教訓5.18)', () => {
  it('exact CEX: rollback to start commits collided=false and empty boundaries (not a phantom highlight)', () => {
    // 始点は親の右の辺の上で、OTHER の下の辺のすぐ下。右上へ引くと、OTHER の下の辺に沿って親の外へ滑る。
    // 親の側では右の辺を上へ滑ると OTHER に入るので、どちらも採れず始点に戻る。
    const start = coord(10, 4);
    const r = constrainSlide({
      start,
      target: coord(12, 5),
      edges: STRADDLE_OTHER_EDGES,
      candidates: [STRADDLE_OTHER_CAND],
      containment: PARENT_CONTAINMENT,
    });
    // The vertex did NOT move — the committed position is exactly the input start.
    expect(r.position).toEqual({ lon: 10, lat: 4 });
    // ...therefore there is NO slide to report: no highlight, no collision flag.
    expect(r.boundaries).toEqual([]);
    expect(r.collided).toBe(false);
  });

  it('途中に障害物が無いまま親の角へ向かう引きは、角まで届く（計算の端数で始点へ戻さない。B870）', () => {
    const r = constrainSlide({
      start: coord(0.2, 0.2),
      target: coord(40, 40),
      edges: STRADDLE_OTHER_EDGES,
      candidates: [STRADDLE_OTHER_CAND],
      containment: PARENT_CONTAINMENT,
    });
    expect(r.position).toEqual({ lon: 10, lat: 10 });
  });

  it('property: whenever the commit equals the unchanged start, collided=false and boundaries is empty', () => {
    const checkIfPinned = (start: WorldCoordinate, target: WorldCoordinate): boolean => {
      const r = constrainSlide({
        start, target, edges: STRADDLE_OTHER_EDGES,
        candidates: [STRADDLE_OTHER_CAND], containment: PARENT_CONTAINMENT,
      });
      if (!coordinatesEqual(r.position, quantizeCoordinate(start))) return false;
      expect(r.collided).toBe(false);
      expect(r.boundaries).toEqual([]);
      return true;
    };
    fc.assert(
      fc.property(
        fc.record({
          sx: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          tx: fc.double({ min: -30, max: 40, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -30, max: 40, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          fc.pre(strictlyInsideInCells(start, PARENT_POLY));
          fc.pre(!strictlyInsideInCells(start, STRADDLE_OTHER_POLY));
          checkIfPinned(start, coord(tx, ty));
        },
      ),
      { numRuns: 30000 },
    );
    // 自由な引き方では一度も戻らないことがある。OTHER の左辺の外 1/4 目盛りから直角に
    // 押す引き方も試す。丸めた始点に留まり、上の確認を通ったことまで各回で確かめる。
    for (let tenth = 41; tenth <= 69; tenth += 1) {
      const y = tenth / 10;
      expect(checkIfPinned(coord(9 - 0.25 / QUANTIZE_SCALE, y), coord(9.5, y))).toBe(true);
    }
  });
});

// --- multi-candidate: sliding along candidate A must not land inside candidate B
// (受け入れ基準6 / FR-28). Two adjacent squares share a vertical seam at lon=4; a
// vertex sliding down candidate A's right edge must not be committed inside B.
// Ported from the deleted scratch probe as a proper named acceptance test.
const SQUARE_B: GeoPolygon = [[coord(4, 0), coord(8, 0), coord(8, 4), coord(4, 4)]];
const SQUARE_B_EDGES: BoundaryEdge[] = [
  { featureId: 'B', edgeKey: 'b:0', a: coord(4, 0), b: coord(8, 0) },
  { featureId: 'B', edgeKey: 'b:1', a: coord(8, 0), b: coord(8, 4) },
  { featureId: 'B', edgeKey: 'b:2', a: coord(8, 4), b: coord(4, 4) },
  { featureId: 'B', edgeKey: 'b:3', a: coord(4, 4), b: coord(4, 0) },
];
const SQUARE_B_CAND: CandidateTerminal = { featureId: 'B', polygon: SQUARE_B };

describe('constrainSlide — multi-candidate (受け入れ基準6 / FR-28)', () => {
  it('a slide along candidate A is never committed strictly inside candidate B', () => {
    fc.assert(
      fc.property(
        fc.record({
          sx: fc.double({ min: -3, max: 11, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
          tx: fc.double({ min: -3, max: 11, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          fc.pre(!strictlyInsideInCells(start, SQUARE));
          fc.pre(!strictlyInsideInCells(start, SQUARE_B));
          const r = constrainSlide({
            start,
            target: coord(tx, ty),
            edges: [...SQUARE_EDGES, ...SQUARE_B_EDGES],
            candidates: [SQUARE_CAND, SQUARE_B_CAND],
          });
          expect(strictlyInsideInCells(r.position, SQUARE)).toBe(false);
          expect(strictlyInsideInCells(r.position, SQUARE_B)).toBe(false);
        },
      ),
      { numRuns: 20000 },
    );
  });
});

// --- Short boundary edges: EPS unit mismatch (受け入れ基準6 / FR-28) --------------
// crossingParameter / tangentialComponent / projectOntoEdge guard degeneracy by
// comparing a SQUARED magnitude (`dot(v,v)`) against the threshold. The threshold
// must be the SQUARE of the length tolerance EPS (=1e-18), not EPS itself (=1e-9):
// with the wrong threshold any edge or motion shorter than sqrt(1e-9)=3.16e-5 deg
// (~3.5 m) was treated as degenerate, so the tangential component collapsed to {0,0}
// and a penetrating move into a small terminal silently no-op'd, letting the vertex
// pass through. Coordinates quantize to a 1e-7 grid, so a ~1e-5 deg edge is a real,
// legitimate boundary that MUST still slide. These edges are far above the grid yet
// below the mis-squared threshold.
const TINY = 1e-5; // 10× above the quantize grid (1e-7), 3× below sqrt(EPS) (3.16e-5)
// A small square terminal at the origin with side length TINY deg.
const TINY_SQUARE: GeoPolygon = [
  [coord(0, 0), coord(TINY, 0), coord(TINY, TINY), coord(0, TINY)],
];
const TINY_SQUARE_EDGES: BoundaryEdge[] = [
  { featureId: 'TS', edgeKey: 't:0', a: coord(0, 0), b: coord(TINY, 0) },
  { featureId: 'TS', edgeKey: 't:1', a: coord(TINY, 0), b: coord(TINY, TINY) },
  { featureId: 'TS', edgeKey: 't:2', a: coord(TINY, TINY), b: coord(0, TINY) },
  { featureId: 'TS', edgeKey: 't:3', a: coord(0, TINY), b: coord(0, 0) },
];
const TINY_SQUARE_CAND: CandidateTerminal = { featureId: 'TS', polygon: TINY_SQUARE };

describe('constrainSlide — short boundary edges still constrain (EPS² unit regression / FR-28)', () => {
  it('a penetrating move across a ~1e-5 deg edge is redirected, not passed through', () => {
    // Start just left of the small square, target deep inside it: the start→target
    // segment crosses the (short) left edge. Before the fix tangentialComponent saw
    // edgeLen2 = TINY² = 1e-10 < EPS(1e-9) and returned {0,0}, so the slide produced
    // no tangential redirection and the final invariant check fell back to `start`
    // with collided=false-ish — but crucially the move was NOT constrained as a slide.
    const mid = TINY / 2;
    const r = constrainSlide({
      start: coord(-TINY, mid),
      target: coord(mid, mid), // strictly inside the small square
      edges: TINY_SQUARE_EDGES,
      candidates: [TINY_SQUARE_CAND],
    });
    // The move IS detected as a collision (a real crossing of a real short edge).
    expect(r.collided).toBe(true);
    expect(r.boundaries.length).toBeGreaterThan(0);
    // And the committed position is never left strictly inside the small terminal.
    expect(strictlyInsideInCells(r.position, TINY_SQUARE)).toBe(false);
  });

  it('a diagonal move into a short edge keeps a NON-ZERO tangential slide', () => {
    // Push diagonally into the left (vertical, length TINY) edge: the +lon component
    // penetrates (dropped), the +lat component is tangential along the edge and MUST
    // be kept. The bug zeroed the whole tangential vector for this short edge, so the
    // vertex would not slide up at all. Here we assert it slides up (lat increases).
    const r = constrainSlide({
      start: coord(-TINY * 0.001, TINY * 0.25),
      target: coord(TINY * 0.5, TINY * 0.75), // +lon into square, +lat along left edge
      edges: TINY_SQUARE_EDGES,
      candidates: [TINY_SQUARE_CAND],
    });
    expect(r.collided).toBe(true);
    expect(strictlyInsideInCells(r.position, TINY_SQUARE)).toBe(false);
    // Tangential motion (up the short left edge) was preserved, not collapsed to zero.
    expect(r.position.lat).toBeGreaterThan(TINY * 0.25);
  });
});

describe('constrainSlide — boundary identity for highlight (受け入れ基準6)', () => {
  it('outputs the contacted boundary edge id so the render layer can highlight', () => {
    const r = constrainSlide({
      start: coord(-1, 2),
      target: coord(1, 2),
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.boundaries[0]).toMatchObject({ featureId: 'T' });
    expect(typeof r.boundaries[0]!.edgeKey).toBe('string');
  });
});

describe('constrainSlide — 始点が候補の境界のほんの内側のとき（バグ狩り 2026-11-08 の 2 回目 1-7）', () => {
  // 隣と共有している辺に頂点を足すドラッグ。押した点は量子化の丸めで隣の面のわずかに内側と
  // 判定される。目的地が外なら「めり込む成分を落とす」処理は効かず、離れる向きのドラッグは
  // 消えない。
  const JUST_INSIDE = coord(0.0000001, 2);

  it('隣から離れる向きなら、そのまま動ける', () => {
    const r = constrainSlide({
      start: JUST_INSIDE,
      target: coord(-3, 2),
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.position).toEqual({ lon: -3, lat: 2 });
    expect(r.collided).toBe(false);
  });

  it('隣の中へ向かう引きは、今までどおり境界に沿う成分だけが残る', () => {
    const r = constrainSlide({
      start: JUST_INSIDE,
      target: coord(3, 3),
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.position.lon).toBeLessThan(0.001); // 隣の中（経度 0 より東）へは入らない
  });

  it('離れる向きに見えても、その面を突き抜けて向こう側へ出る引きは止める', () => {
    const r = constrainSlide({
      start: JUST_INSIDE,
      target: coord(6, 2), // 右辺の外
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.position.lon).toBeLessThan(0.001);
  });

  it('反対側の辺の上（境界）や頂点を目的地にしても、隣を突き抜けない（GPT の審査 1）', () => {
    for (const t of [coord(4, 2), coord(4, 4)]) {
      const r = constrainSlide({ start: JUST_INSIDE, target: t, edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
      expect(r.position.lon).toBeLessThan(0.001);
    }
  });

  it('出発した側の辺の上の目的地は通す（隣から離れる側の境界に沿って動く）', () => {
    const r = constrainSlide({ start: JUST_INSIDE, target: coord(0, 3), edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
    expect(r.position).toEqual({ lon: 0, lat: 3 });
  });

  it('薄い隣（幅が丸めと同じ）では、反対側の辺を乗っている辺として外さない（GPT の審査 2）', () => {
    const THIN: GeoPolygon = [[coord(0, 0), coord(0.0000002, 0), coord(0.0000002, 4), coord(0, 4)]];
    const thinEdges: BoundaryEdge[] = [
      { featureId: 'T', edgeKey: 'r:0', a: coord(0, 0), b: coord(0.0000002, 0) },
      { featureId: 'T', edgeKey: 'r:1', a: coord(0.0000002, 0), b: coord(0.0000002, 4) },
      { featureId: 'T', edgeKey: 'r:2', a: coord(0.0000002, 4), b: coord(0, 4) },
      { featureId: 'T', edgeKey: 'r:3', a: coord(0, 4), b: coord(0, 0) },
    ];
    const r = constrainSlide({
      start: coord(0.0000001, 2),
      target: coord(0.01, 2),
      edges: thinEdges,
      candidates: [{ featureId: 'T', polygon: THIN }],
    });
    expect(r.position.lon).toBeLessThan(0.001);
  });

  it('既存の頂点のドラッグ（角のすぐ内側から外へ）は、これまでどおり自由には動かさない', () => {
    const r = constrainSlide({
      start: coord(0.0000001, 0.0000001),
      target: coord(-3, -3),
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.position).not.toEqual({ lon: -3, lat: -3 });
  });

  it('離れる向きでも、ほかの面の辺をまたぐなら止める', () => {
    const OTHER_EDGE: BoundaryEdge = { featureId: 'U', edgeKey: 'r:0', a: coord(-2, -5), b: coord(-2, 5) };
    const r = constrainSlide({
      start: JUST_INSIDE,
      target: coord(-3, 2),
      edges: [...SQUARE_EDGES, OTHER_EDGE],
      candidates: [SQUARE_CAND],
    });
    expect(r.position.lon).toBeGreaterThan(-2);
  });
});

/** 線分 a→b を細かく分けて、どの点も候補の厳密な内側にないことを確認する（下書きが隣を横切って見えないこと）。 */
function legStaysOutside(a: { lon: number; lat: number }, b: { lon: number; lat: number }, polygons: readonly GeoPolygon[]): boolean {
  for (let i = 0; i <= 64; i += 1) {
    const k = i / 64;
    const p = { lon: a.lon + (b.lon - a.lon) * k, lat: a.lat + (b.lat - a.lat) * k };
    if (polygons.some((poly) => strictlyInsideInCells(p, poly))) return false;
  }
  return true;
}

describe('constrainSlide — 始点が隣の境界の上で、線分が隣の中を通る形（B163）', () => {
  // 交差の検出は始点での接触（t≈0）を除外するので、境界上から内側へ向かう線分の入口は見つからない。
  // 出口が別の辺なら出口を入口と誤認してそこまで進み、出口も境界上や頂点なら素通りしていた。
  it('左辺の上から反対側の辺の上へ: 面を横切らない（素通りしていた形）', () => {
    const r = constrainSlide({ start: coord(0, 2), target: coord(4, 2), edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
    expect(r.position.lon).toBeLessThan(0.001);
    expect(legStaysOutside(coord(0, 2), r.position, [SQUARE])).toBe(true);
  });

  it('左辺の上から面の向こう側へ: 出口の辺まで進まない', () => {
    const r = constrainSlide({ start: coord(0, 2), target: coord(6, 2), edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
    expect(r.position.lon).toBeLessThan(0.001);
  });

  it('左辺の上から斜めに上辺を抜ける引き: 面の中へ入らず、左辺に沿う成分だけが残る', () => {
    const r = constrainSlide({ start: coord(0, 1), target: coord(1, 7), edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
    expect(r.position.lon).toBeLessThan(0.001);
    expect(legStaysOutside(coord(0, 1), r.position, [SQUARE])).toBe(true);
  });

  it('辺に沿う滑りの途中にある別の面 U は横切らない（終点だけを見ていた形）', () => {
    const U: GeoPolygon = [[coord(-1, 5), coord(1, 5), coord(1, 7), coord(-1, 7)]];
    const uEdges: BoundaryEdge[] = [
      { featureId: 'U', edgeKey: 'u:0', a: coord(-1, 5), b: coord(1, 5) },
      { featureId: 'U', edgeKey: 'u:1', a: coord(1, 5), b: coord(1, 7) },
      { featureId: 'U', edgeKey: 'u:2', a: coord(1, 7), b: coord(-1, 7) },
      { featureId: 'U', edgeKey: 'u:3', a: coord(-1, 7), b: coord(-1, 5) },
    ];
    const cands = [SQUARE_CAND, { featureId: 'U', polygon: U }];
    // 丸めで T のほんの内側に読まれた始点（既存の接触の枝）から、T の左辺に沿って上へ滑る。
    const fromInside = constrainSlide({
      start: coord(0.0000001, 2),
      target: coord(1, 8),
      edges: [...SQUARE_EDGES, ...uEdges],
      candidates: cands,
    });
    expect(fromInside.position.lat).toBeLessThanOrEqual(5);
    expect(legStaysOutside(coord(0.0000001, 2), fromInside.position, [U])).toBe(true);
    // 境界のちょうど上の始点からも同じ。
    const fromBoundary = constrainSlide({
      start: coord(0, 2),
      target: coord(1, 8),
      edges: [...SQUARE_EDGES, ...uEdges],
      candidates: cands,
    });
    expect(fromBoundary.position.lat).toBeLessThanOrEqual(5);
    expect(legStaysOutside(coord(0, 2), fromBoundary.position, [SQUARE, U])).toBe(true);
  });

  it('同じ地物の別の片（飛び地）も、辺に沿う滑りの途中で横切らない（GPT の審査 1）', () => {
    // 片 A = T の本体 [0,4]²、片 B = 同じ地物 T の飛び地 [-1,1]×[8,9]。候補は片ごとに別の物。
    const B: GeoPolygon = [[coord(-1, 8), coord(1, 8), coord(1, 9), coord(-1, 9)]];
    const bEdges: BoundaryEdge[] = [
      { featureId: 'T', edgeKey: 'b:0', a: coord(-1, 8), b: coord(1, 8) },
      { featureId: 'T', edgeKey: 'b:1', a: coord(1, 8), b: coord(1, 9) },
      { featureId: 'T', edgeKey: 'b:2', a: coord(1, 9), b: coord(-1, 9) },
      { featureId: 'T', edgeKey: 'b:3', a: coord(-1, 9), b: coord(-1, 8) },
    ];
    const r = constrainSlide({
      start: coord(0.0000001, 2),
      target: coord(1, 12),
      edges: [...SQUARE_EDGES, ...bEdges],
      candidates: [SQUARE_CAND, { featureId: 'T', polygon: B }],
    });
    expect(r.position.lat).toBeLessThanOrEqual(8);
    expect(legStaysOutside(coord(0.0000001, 2), r.position, [B])).toBe(true);
  });

  it('性質: 始点が T の周の上なら、始点から結果までの線分は T の中を通らない', () => {
    // T の周の上の点。辺の番号 0〜3 と辺の上の割合（格子に乗る値）。拘束処理は始点を量子化して
    // 判定するため、検査側が量子化前の非正規化数の始点から線分を刻むと、拘束処理が扱っていない点を
    // 参照することになる。
    const onPerimeter = fc
      .tuple(fc.integer({ min: 0, max: 3 }), fc.integer({ min: 0, max: 1000 }))
      .map(([i, k]) => {
        const e = SQUARE_EDGES[i]!;
        return coord(e.a.lon + ((e.b.lon - e.a.lon) * k) / 1000, e.a.lat + ((e.b.lat - e.a.lat) * k) / 1000);
      });
    const anyTarget = fc.record({
      lon: fc.double({ min: -6, max: 10, noNaN: true }),
      lat: fc.double({ min: -6, max: 10, noNaN: true }),
    });
    fc.assert(
      fc.property(onPerimeter, anyTarget, (start, target) => {
        const r = constrainSlide({ start, target, edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
        expect(strictlyInsideInCells(r.position, SQUARE)).toBe(false);
        expect(legStaysOutside(start, r.position, [SQUARE])).toBe(true);
      }),
      { numRuns: 300, seed: 163 },
    );
  });

  it('始点から格子 1 つの距離にある頂点を通る入口は、長い引きでも始点でのふれあいとして外さない', () => {
    // 始点での接触を線分の長さに対する比で除外していたため、半周（180 度）引く 1 コマでは格子 1 つ
    // 強の距離までの頂点が除外され、三角形を通り抜けて出口の辺で止まっていた。
    const tri: GeoPolygon = [[coord(1e-7, 0), coord(2e-7, -1e-7), coord(2e-7, 1e-7)]];
    const ring = tri[0]!;
    const triEdges: BoundaryEdge[] = ring.map((a, i) => ({
      featureId: 'V',
      edgeKey: `v:${i}`,
      a,
      b: ring[(i + 1) % ring.length]!,
    }));
    const start = coord(0, 0);
    const r = constrainSlide({ start, target: coord(180, 0), edges: triEdges, candidates: [{ featureId: 'V', polygon: tri }] });
    // 入口の頂点 (1e-7,0) で止まり、それに隣接する辺に沿って外側を滑る。
    expect(r.collided).toBe(true);
    expect(['v:0', 'v:2']).toContain(r.boundaries[0]?.edgeKey);
    expect(r.position).not.toEqual({ lon: 2e-7, lat: 0 });
    expect(strictlyInsideInCells(r.position, tri)).toBe(false);
  });

  it('目的地から格子 1 つ手前にある頂点を通る入口も、目的地でのふれあいとして外さない（鏡像）', () => {
    // 目的地 (180,0) は三角形の向こうの辺の上にあり、その格子 1 つ手前に先の頂点がある。比率で判定すると先の頂点が
    // 目的地での接触として除外され、最後の格子 1 つ分だけ三角形の中を通って目的地まで進んでいた。先の頂点の両脇の
    // 辺は縦に長くして、頂点から辺に沿った滑りが格子の半分に満たず、丸めで目的地へ戻らない形にする。
    const tri: GeoPolygon = [[coord(180 - 1e-7, 0), coord(180, -1e-6), coord(180, 1e-6)]];
    const ring = tri[0]!;
    const triEdges: BoundaryEdge[] = ring.map((a, i) => ({
      featureId: 'V',
      edgeKey: `v:${i}`,
      a,
      b: ring[(i + 1) % ring.length]!,
    }));
    const r = constrainSlide({ start: coord(0, 0), target: coord(180, 0), edges: triEdges, candidates: [{ featureId: 'V', polygon: tri }] });
    expect(r.collided).toBe(true);
    expect(['v:0', 'v:2']).toContain(r.boundaries[0]?.edgeKey);
    expect(r.position).toEqual({ lon: 180 - 1e-7, lat: 0 });
  });

  it('2 周目の始点が凹んだ角から格子 1 つ以内に来る短い引き: 止まる位置は角（GPT の審査の候補 1）', () => {
    // 座標は格子 h の倍数。最初の接触位置を左の辺の上 (-0.28h, 0) へ投影し、次の水平移動は凹んだ角 V=(0,0)
    // を始点から格子 1 つ以内で通る。短いドラッグなので、角は始点での接触として除外せず、角で止まる。
    const h = 1e-7;
    const pts: readonly [number, number][] = [[-2, 0], [0, 0], [-1, -10], [0, -1], [1, 9], [-2, 9]];
    const poly: GeoPolygon = [pts.map(([x, y]) => coord(x * h, y * h))];
    const ring = poly[0]!;
    const polyEdges: BoundaryEdge[] = ring.map((a, i) => ({
      featureId: 'C',
      edgeKey: `c:${i}`,
      a,
      b: ring[(i + 1) % ring.length]!,
    }));
    const r = constrainSlide({
      start: coord(-1 * h, -5 * h),
      target: coord(91 * h, 639 * h),
      edges: polyEdges,
      candidates: [{ featureId: 'C', polygon: poly }],
    });
    expect(r.position).toEqual({ lon: 0, lat: 0 });
    expect(strictlyInsideInCells(r.position, poly)).toBe(false);
  });

  it('2 周目の始点が角から格子の半分以内に来る短い引き: 角を外して辺に沿って面の内側を先の頂点まで進まない（GPT の審査の候補 2）', () => {
    // 座標は格子 h の倍数。最初の接触後の始点は角 V=(0,0) から約 0.28h の位置にある。端とみなす距離を格子の
    // 半分にすると、V が除かれて面の内側へ入り、辺 V→(129,1) のすぐ内側を格子 129 個分通ってしまう。短い
    // ドラッグでは端とみなす距離を比率のまま小さく保つので、V から面の外側だけを通って先へ滑る。穴は、
    // 最初の滑りの先を面の外にするために置いてある。
    const h = 1e-7;
    const rings: readonly (readonly [number, number])[][] = [
      [[-128, -1], [0, 0], [129, 1], [169, 2], [600, 0], [-128, 100]],
      [[300, 2], [400, 6], [400, 5]],
    ];
    const poly: GeoPolygon = rings.map((ring) => ring.map(([x, y]) => coord(x * h, y * h)));
    const polyEdges: BoundaryEdge[] = poly.flatMap((ring, ri) =>
      ring.map((a, i) => ({ featureId: 'C', edgeKey: `${String(ri)}:${String(i)}`, a, b: ring[(i + 1) % ring.length]! })),
    );
    const r = constrainSlide({
      start: coord(-1 * h, -5 * h),
      target: coord(299 * h, 2095 * h),
      edges: polyEdges,
      candidates: [{ featureId: 'C', polygon: poly }],
    });
    expect(r.position).toEqual({ lon: 315 * h, lat: h });
    for (let k = 0; k <= 315; k += 1) {
      expect(strictlyInsideInCells(coord(k * h, (k / 315) * h), poly)).toBe(false);
    }
  });
});

describe('constrainSlide — ほぼ平行な辺に沿って滑る引き（交点の分母が 0 に丸まる形）', () => {
  it('凹んだ角から辺 (2,1.3)→(0,4) に沿って滑っても例外にならず、面の内側へ入らない', () => {
    // 2 周目の線分が辺 (2,1.3)→(0,4) とほぼ平行のまま交わる。
    const ring = [coord(0, 0), coord(4, 0), coord(4, 4), coord(2, 1.3), coord(0, 4)];
    const poly: GeoPolygon = [ring];
    const polyEdges: BoundaryEdge[] = ring.map((a, i) => ({
      featureId: 'C',
      edgeKey: `0:${String(i)}`,
      a,
      b: ring[(i + 1) % ring.length]!,
    }));
    const r = constrainSlide({
      start: coord(2.0000007, 1.300001),
      target: coord(0, 3.2996327500000002),
      edges: polyEdges,
      candidates: [{ featureId: 'C', polygon: poly }],
    });
    expect(Number.isFinite(r.position.lon)).toBe(true);
    expect(Number.isFinite(r.position.lat)).toBe(true);
    expect(r.collided).toBe(true);
    expect(strictlyInsideInCells(r.position, poly)).toBe(false);
    // 始点へ戻るのではなく、辺 (2,1.3)→(0,4) に沿って、目的地をその辺へ下ろした点まで進む。
    expect(r.boundaries.map((b) => b.edgeKey)).toContain('0:3');
    expect(r.position).toEqual({ lon: 0.3349852, lat: 3.54777 });
  });
});

describe('constrainSlide — 斜めの辺に沿って滑る（FR-28 / FR-89、B870）', () => {
  // 軸に平行でない四角。辺の上の点は座標の目盛りに乗らないので、丸めるとおよそ半分が内側へ落ちる。
  const V = [coord(1.5192272, 7.8207137), coord(6.0160277, 8.3640957), coord(5.1200805, 11.9136434), coord(1.1459237, 12.774761)];
  const edges: BoundaryEdge[] = V.map((a, i) => ({ featureId: 'T', edgeKey: `r:${String(i)}`, a, b: V[(i + 1) % V.length]! }));
  const cases = [...Array(400).keys()].map((n) => {
    const at = (k: number): number => ((n + 1) * k) % 1;
    return { u: at(0.618034), v: at(0.414214), w: at(0.732051), z: at(0.236068) };
  });
  // 左の辺の直線の上で、引いた先にいちばん近い点。
  const along = (p: { lon: number; lat: number }): { lon: number; lat: number } => {
    const a = V[3]!, b = V[0]!;
    const x = b.lon - a.lon, y = b.lat - a.lat;
    const t = ((p.lon - a.lon) * x + (p.lat - a.lat) * y) / (x * x + y * y);
    return { lon: a.lon + t * x, lat: a.lat + t * y };
  };
  const gap = (p: { lon: number; lat: number }, q: { lon: number; lat: number }): number => Math.hypot(p.lon - q.lon, p.lat - q.lat);

  it('外から隣の中へ引くと、毎回、引いた先に近い辺の上まで滑る', () => {
    const stopped = cases.filter(({ u, v, w, z }) => {
      const target = coord(1.6 + w * 2, 9.5 + z * 1.5);
      const r = constrainSlide({ start: coord(-1 - u, 9 + v * 2.5), target, edges, candidates: [{ featureId: 'T', polygon: [V] }] });
      expect(strictlyInsideInCells(r.position, [V])).toBe(false);
      return gap(r.position, along(target)) > 3e-7;
    });
    expect(stopped).toEqual([]);
  });

  it('穴や飛び地の頂点を親の外へ引いても、毎回、親の辺の上まで滑る', () => {
    const containment: ParentContainment = { featureId: 'T', polygon: [V], edges };
    const stopped = cases.filter(({ u, v, w, z }) => {
      const target = coord(-1 - w, 9.5 + z * 1.5);
      const r = constrainSlide({ start: coord(2.5 + u, 9.5 + v), target, edges: [], candidates: [], containment });
      expect(pointInPolygon(r.position, [V])).not.toBe(POINT_LOCATION.Outside);
      return gap(r.position, along(target)) > 3e-7;
    });
    expect(stopped).toEqual([]);
  });
});

describe('長くて細い斜めの面を突き抜けない（B870）', () => {
  // 幅 0.3〜3 目盛りの帯へ、片側から引く。側は製品の関数を使わず、目盛りの整数の外積で見る。
  type Cell = readonly [number, number];
  const CELLS = 1e7;
  const at = ([x, y]: Cell) => coord(x / CELLS, y / CELLS);
  const cellOf = (p: { lon: number; lat: number }): Cell => [Math.round(p.lon * CELLS), Math.round(p.lat * CELLS)];
  const cross = (a: Cell, b: Cell, p: Cell): bigint =>
    (BigInt(b[0]) - BigInt(a[0])) * (BigInt(p[1]) - BigInt(a[1])) - (BigInt(b[1]) - BigInt(a[1])) * (BigInt(p[0]) - BigInt(a[0]));

  it.each([
    ['中緯度', 0, 0],
    ['日付変更線', 180, 10],
    ['北極の近く', 20, 88],
    ['南極の近く', 20, -88],
  ])('%s: 他の面・親の穴・一緒に動く頂点のどれでも、反対側へ出ない', (_, lon, lat) => {
    let seed = 0x136542;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const o: Cell = [lon * CELLS, lat * CELLS];
    let tried = 0, slid = 0;
    const through: string[] = [];
    while (tried < 400) {
      const angle = random() * Math.PI, u = [Math.cos(angle), Math.sin(angle)] as const;
      const d: Cell = [Math.round(u[0] * 1.4e7), Math.round(u[1] * 1.4e7)];
      const w: Cell = [Math.round((random() - 0.5) * 8), Math.round((random() - 0.5) * 8)];
      const width = Math.abs(d[0] * w[1] - d[1] * w[0]) / Math.hypot(...d);
      if (width < 0.3 || width > 3) continue;
      const nearA: Cell = [o[0] - d[0], o[1] - d[1]], nearB: Cell = [o[0] + d[0], o[1] + d[1]];
      const farA: Cell = [nearA[0] + w[0], nearA[1] + w[1]], farB: Cell = [nearB[0] + w[0], nearB[1] + w[1]];
      const inward = cross(nearA, nearB, farA) > 0n ? 1n : -1n;
      const n = [u[1] * Number(inward), -u[0] * Number(inward)] as const; // 帯から手前へ離れる向き
      const point = (along: number, off: number): Cell =>
        [Math.round(o[0] + u[0] * along + n[0] * off), Math.round(o[1] + u[1] * along + n[1] * off)];
      const reach = random() < 0.5 ? 300 : 300000;
      const start = point((random() - 0.5) * reach, 1 + random() * reach * 0.3);
      const target = point((random() - 0.5) * reach * 4, -8 - random() * reach);
      if (cross(nearA, nearB, start) * inward >= 0n) continue;
      tried += 1;
      const strip = [nearA, nearB, farB, farA].map(at);
      const box = ([[-4e7, -4e7], [4e7, -4e7], [4e7, 1.9e7], [-4e7, 1.9e7]] as const).map(([x, y]) => at([o[0] + x, Math.max(-9e8, o[1] + y)]));
      const walls = (id: string, ring: typeof strip): BoundaryEdge[] =>
        ring.map((a, i) => ({ featureId: id, edgeKey: `${id}:${String(i)}`, a, b: ring[(i + 1) % ring.length]! }));
      const other = { edges: walls('A', strip), candidates: [{ featureId: 'A', polygon: [strip] }] };
      const hole = {
        edges: [], candidates: [],
        containment: { featureId: 'P', polygon: [box, strip], edges: [...walls('O', box), ...walls('A', strip)] },
      };
      const parents = { ...hole, containment: { ...hole.containment, additional: [] } };
      const shifted = (to: Cell): Cell => {
        const r = constrainSetSlide({
          start: coord(0, 0), primaryFrom: coord(0, 0), target: at([to[0] - start[0], to[1] - start[1]]), edges: [], candidates: [],
          companions: [{ vertexId: 'v', from: at(start), ...other }],
        });
        return cellOf({ lon: at(start).lon + r.delta.dLon, lat: at(start).lat + r.delta.dLat });
      };
      const beyond = (p: Cell): boolean => cross(farA, farB, p) * inward >= 0n;
      for (const [name, blocked] of [['他の面', other], ['親の穴', hole], ['親が複数', parents]] as const) {
        let from = start;
        for (let i = 1; i <= 8; i += 1) {
          const to: Cell = [Math.round(start[0] + ((target[0] - start[0]) * i) / 8), Math.round(start[1] + ((target[1] - start[1]) * i) / 8)];
          const fixed = cellOf(constrainSlide({ start: at(start), target: at(to), ...blocked }).position);
          from = cellOf(constrainSlide({ start: at(from), target: at(to), ...blocked }).position);
          if (beyond(fixed) || beyond(from)) through.push(`${name} ${String(tried)}`);
          if (i === 8 && Math.abs((fixed[0] - to[0]) * u[0] + (fixed[1] - to[1]) * u[1]) <= 3) slid += 1;
        }
      }
      if (beyond(shifted(target))) through.push(`一緒に動く頂点 ${String(tried)}`);
    }
    expect(through).toEqual([]);
    expect(slid).toBe(tried * 3);
  });
});

describe('斜めの辺にちょうど載った点から引く（B938・B872）', () => {
  type Cell = readonly [number, number];
  const at = ([x, y]: Cell): WorldCoordinate => ({ lon: x / 1e7, lat: y / 1e7 });
  const cellOf = (p: WorldCoordinate): Cell => [Math.round(p.lon * 1e7), Math.round(p.lat * 1e7)];
  const wallsOf = (id: string, ring: readonly Cell[]): BoundaryEdge[] =>
    ring.map((a, i) => ({ featureId: id, edgeKey: `${id}:${String(i)}`, a: at(a), b: at(ring[(i + 1) % ring.length]!) }));
  const obstacles = (ring: readonly Cell[]) => {
    const [x, y] = ring[0]!, far = 9e7;
    const box: Cell[] = [[x - far, y - far], [x + far, y - far], [x + far, y + far], [x - far, y + far]];
    const hole = { featureId: 'P', polygon: [box.map(at), ring.map(at)], edges: [...wallsOf('O', box), ...wallsOf('A', ring)] };
    return [
      ['隣の面', { edges: wallsOf('A', ring), candidates: [{ featureId: 'A', polygon: [ring.map(at)] }] }],
      ['親の穴', { edges: [], candidates: [], containment: hole }],
    ] as const;
  };
  /** 1 つの頂点と、一緒に動く頂点の、それぞれの行き先。 */
  const ends = (from: Cell, to: Cell, around: ReturnType<typeof obstacles>[number][1]): readonly Cell[] => {
    const set = constrainSetSlide({
      start: coord(0, 0), primaryFrom: coord(0, 0), target: at([to[0] - from[0], to[1] - from[1]]), edges: [], candidates: [],
      companions: [{ vertexId: 'v', from: at(from), ...around }],
    });
    return [
      cellOf(constrainSlide({ start: at(from), target: at(to), ...around }).position),
      cellOf({ lon: at(from).lon + set.delta.dLon, lat: at(from).lat + set.delta.dLat }),
    ];
  };

  // 輪・始点・面の中を通る先・面から離れる先。始点はどれも、輪の斜めの辺にちょうど載る。
  it.each<readonly [readonly Cell[], Cell, Cell, Cell]>([
    [[[58871489, 113246721], [64871489, 131246721], [52871489, 131246721]], [56871489, 119246721], [62871489, 125246721], [50871489, 115246721]],
    [[[13304545, 195730346], [43304545, 180730346], [43304545, 185730346]], [31304545, 189730346], [22304545, 186730346], [33304545, 197730346]],
    [[[200000000, 800000000], [199999972, 800000035], [200000007, 799999986]], [200000005, 799999990], [199999992, 800000007], [200000030, 799999990]],
  ])('%j の %j から', (ring, from, across, away) => {
    for (const [name, around] of obstacles(ring)) {
      const crossed = ends(from, across, around);
      for (const end of crossed) expect([name, end]).not.toEqual([name, across]);
      expect([name, crossed[1]]).toEqual([name, from]);
      expect([name, ...ends(from, away, around)]).toEqual([name, away, away]);
    }
  });
});
