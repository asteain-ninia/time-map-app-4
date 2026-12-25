import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import type { GeoParams } from '../geo/geo-params';
import { alignMultiPolygon } from '../geo/seam';
import type { GeoMultiPolygon } from '../geometry';
import { leaf, store, territory } from '../ring-edit/fixtures';
import { createClosedKnifeLine, createOpenKnifeLine } from './knife-line';
import {
  alignFaceToDrawing,
  checkSplittable,
  collectOpenPieces,
  computeEdgeCuts,
  everyOuterRingHasMinVertices,
  largestPieceIndex,
  liesMidEdge,
  smallerSide,
  smallestPieceIndex,
  SPLIT_CHECK_STATUS,
  SPLIT_REJECT,
  splitIntoChords,
  type SplitResult,
} from './split-geometry';

const c = (lon: number, lat: number) => createCoordinate(lon, lat);
const EARTH: GeoParams = { equatorKm: 40075, flattening: 0 };

function resultWithPieces(
  pieces: readonly (readonly (readonly [number, number])[])[],
): SplitResult {
  const sides = pieces.map((ring) => ({
    area: [[ring.map(([lon, lat]) => c(lon, lat))]],
  }));
  return { pieces: sides, sideA: sides[0]!, sideB: sides[1]!, edgeCuts: [] };
}

// A big west piece and a small east piece.
const bigSmall = resultWithPieces([
  [
    [0, 0],
    [8, 0],
    [8, 10],
    [0, 10],
  ],
  [
    [8, 0],
    [10, 0],
    [10, 10],
    [8, 10],
  ],
]);

describe('liesMidEdge — mutation gaps', () => {
  const a = c(0, 0);
  const b = c(10, 0);

  it('accepts a point on the edge interior and rejects both ends', () => {
    expect(liesMidEdge(c(5, 0), a, b)).toBe(true);
    expect(liesMidEdge(a, a, b)).toBe(false);
    expect(liesMidEdge(b, a, b)).toBe(false);
  });

  it('rejects a point beyond an end on the same line', () => {
    expect(liesMidEdge(c(15, 0), a, b)).toBe(false);
    expect(liesMidEdge(c(-5, 0), a, b)).toBe(false);
  });

  it('rejects a point far from the edge even above its interior', () => {
    expect(liesMidEdge(c(5, 1), a, b)).toBe(false);
  });

  it('accepts a point exactly at the tolerance distance', () => {
    // RING_SPOT_TOLERANCE is 2 quanta = 2e-7 degrees.
    expect(liesMidEdge(c(5, 2e-7), a, b)).toBe(true);
    expect(liesMidEdge(c(5, 3e-7), a, b)).toBe(false);
  });
});

describe('everyOuterRingHasMinVertices — mutation gaps', () => {
  it('accepts a triangle and rejects shorter or missing outer rings', () => {
    expect(everyOuterRingHasMinVertices([[[c(0, 0), c(10, 0), c(0, 10)]]])).toBe(true);
    expect(everyOuterRingHasMinVertices([[[c(0, 0), c(10, 0)]]])).toBe(false);
    expect(everyOuterRingHasMinVertices([[]])).toBe(false);
    expect(
      everyOuterRingHasMinVertices([
        [[c(0, 0), c(10, 0), c(0, 10)]],
        [[c(0, 0), c(10, 0)]],
      ]),
    ).toBe(false);
  });
});

describe('piece ordering — mutation gaps', () => {
  it('orders pieces by area and resolves equal areas to the first piece', () => {
    expect(smallestPieceIndex(bigSmall, EARTH)).toBe(1);
    expect(largestPieceIndex(bigSmall, EARTH)).toBe(0);
    expect(smallerSide(bigSmall, EARTH)).toBe('b');
    const equal = resultWithPieces([
      [
        [0, 0],
        [5, 0],
        [5, 10],
        [0, 10],
      ],
      [
        [5, 0],
        [10, 0],
        [10, 10],
        [5, 10],
      ],
    ]);
    expect(smallerSide(equal, EARTH)).toBe('a');
    expect(smallestPieceIndex(equal, EARTH)).toBe(0);
    expect(largestPieceIndex(equal, EARTH)).toBe(0);
  });

  it('remeasures with an earth-sized equator when areas overflow', () => {
    const huge: GeoParams = { equatorKm: 1e200, flattening: 0 };
    expect(smallestPieceIndex(bigSmall, huge)).toBe(1);
    expect(largestPieceIndex(bigSmall, huge)).toBe(0);
  });

  it('does not remeasure when the equator length itself is unusable', () => {
    // equatorKm 0 collapses every area to 0; the ordering keeps those areas
    // (all equal, first piece wins) instead of remeasuring.
    expect(smallestPieceIndex(bigSmall, { equatorKm: 0, flattening: 0 })).toBe(0);
    expect(largestPieceIndex(bigSmall, { equatorKm: 0, flattening: 0 })).toBe(0);
    expect(smallerSide(bigSmall, { equatorKm: 0, flattening: 0 })).toBe('a');
    // An infinite equator length overflows the areas and is not remeasured
    // either, so no piece is within the (infinite) limit.
    expect(
      smallestPieceIndex(bigSmall, { equatorKm: Number.POSITIVE_INFINITY, flattening: 0 }),
    ).toBe(-1);
  });
});


const rect = (west: number, east: number, south = 0, north = 10) => [
  c(west, south),
  c(east, south),
  c(east, north),
  c(west, north),
];
const SQUARE: GeoMultiPolygon = [[rect(0, 10)]];

describe('alignFaceToDrawing — mutation gaps', () => {
  it('counts a drawing that only touches the east edge of the shifted piece', () => {
    const mp: GeoMultiPolygon = [[rect(0, 10)], [rect(170, 180)]];
    const usual = alignMultiPolygon(mp, 5);
    const drawing = [c(-180, 5), c(-170, 5)];
    const aligned = alignFaceToDrawing(mp, usual, drawing, false);
    expect(aligned[1]?.[0]).toEqual(rect(-190, -180));
  });

  it('counts a closed loop that encloses a vertex of the shifted piece', () => {
    const mp: GeoMultiPolygon = [[rect(0, 10)], [rect(-170, -160)]];
    const usual = alignMultiPolygon(mp, 5);
    const loop = [c(185, -5), c(205, -5), c(205, 15), c(185, 15)];
    const aligned = alignFaceToDrawing(mp, usual, loop, true);
    expect(aligned[1]?.[0]).toEqual(rect(190, 200));
  });

  it('skips a piece whose outer ring has no vertex in the usual alignment', () => {
    const mp: GeoMultiPolygon = [[rect(0, 10)], [rect(-170, -160)]];
    const usual: GeoMultiPolygon = [[rect(0, 10)], [[]]];
    const drawing = [c(20, 5), c(190, 5)];
    expect(alignFaceToDrawing(mp, usual, drawing, false)).toBe(usual);
  });
});

describe('splitIntoChords — mutation gaps', () => {
  it('keeps a crossing that lands a hair before the segment end', () => {
    const chords = splitIntoChords([c(-5, 5), c(10.000000005, 5)], SQUARE);
    expect(chords).toEqual([[c(0, 5), c(10, 5)]]);
  });
});

describe('collectOpenPieces — mutation gaps', () => {
  it('splits a square along a plain chord', () => {
    const result = collectOpenPieces([[c(0, 5), c(10, 5)]], SQUARE);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.pieces).toHaveLength(2);
  });

  it('rejects a one-point chord as emptying a side, without throwing', () => {
    expect(collectOpenPieces([[c(5, 5)]], SQUARE)).toEqual({
      ok: false,
      reason: SPLIT_REJECT.ChordEmptiesSide,
    });
  });

  it('rejects a chord that returns to its own start point', () => {
    expect(
      collectOpenPieces([[c(0, 5), c(5, 5), c(5, 8), c(0, 5)]], SQUARE),
    ).toEqual({ ok: false, reason: SPLIT_REJECT.SelfIntersectingCut });
  });

  it('rejects chords touching at the end of one and the middle of the other', () => {
    expect(
      collectOpenPieces(
        [
          [c(0, 5), c(5, 5)],
          [c(5, 0), c(5, 10)],
        ],
        SQUARE,
      ),
    ).toEqual({ ok: false, reason: SPLIT_REJECT.SelfIntersectingCut });
  });

  it('rejects a chord with one end off the ring', () => {
    expect(collectOpenPieces([[c(5, 5), c(10, 5)]], SQUARE)).toEqual({
      ok: false,
      reason: SPLIT_REJECT.ChordEmptiesSide,
    });
  });

  it('rejects a chord end far outside the ring', () => {
    expect(collectOpenPieces([[c(0, 5), c(15, 5)]], SQUARE)).toEqual({
      ok: false,
      reason: SPLIT_REJECT.ChordEmptiesSide,
    });
    expect(collectOpenPieces([[c(0, 5), c(10.5, 5)]], SQUARE)).toEqual({
      ok: false,
      reason: SPLIT_REJECT.ChordEmptiesSide,
    });
  });

  it('accepts a chord end exactly at the ring tolerance', () => {
    const result = collectOpenPieces([[c(-2e-7, 5), c(10, 5)]], SQUARE);
    expect(result.ok).toBe(true);
  });

  it('rejects a face that is not one polygon with one ring', () => {
    const chord = [[c(0, 5), c(10, 5)]];
    expect(collectOpenPieces(chord, [[rect(0, 10)], [rect(20, 30)]])).toEqual({
      ok: false,
      reason: SPLIT_REJECT.InvalidShape,
    });
    expect(collectOpenPieces([[c(0, 1.5), c(10, 1.5)]], [[rect(0, 10), rect(3, 7, 3, 7)]])).toEqual({
      ok: false,
      reason: SPLIT_REJECT.InvalidShape,
    });
  });
});

describe('checkSplittable — mutation gaps', () => {
  it('rejects a closed loop that covers the whole face', () => {
    const face = leaf('F', [territory('main', ['a', 'b', 'c', 'd'])]);
    const vertices = store(['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10]);
    const loop = createClosedKnifeLine([c(-5, -5), c(15, -5), c(15, 15), c(-5, 15)]);
    expect(checkSplittable(face, vertices, loop)).toMatchObject({
      status: SPLIT_CHECK_STATUS.NotSplittable,
      reason: SPLIT_REJECT.DoesNotPierce,
    });
  });
});

describe('computeEdgeCuts — mutation gaps', () => {
  const face = leaf('F', [territory('main', ['a', 'b', 'c', 'd'])]);
  const vertices = store(['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10]);
  const east: GeoMultiPolygon = [[ [c(5, 0), c(10, 0), c(10, 10), c(5, 10)] ]];
  const cutsFor = (westRing: ReturnType<typeof rect>, target = face, storeArg = vertices) =>
    computeEdgeCuts(target, storeArg, [[[westRing]], east], 5);
  const west = [c(0, 0), c(5, 0), c(5, 10), c(0, 10)];

  it('records a boundary vertex on the original edge even away from the seam', () => {
    const cuts = cutsFor([c(0, 0), c(5, 0), c(5, 10), c(3, 10), c(0, 10)]);
    expect(cuts.map((cut) => [cut.coordinate.lon, cut.coordinate.lat])).toEqual(
      expect.arrayContaining([
        [5, 0],
        [5, 10],
        [3, 10],
      ]),
    );
    expect(cuts).toHaveLength(3);
  });

  it('records a vertex exactly at the tolerance from each side', () => {
    const tol = 2e-7;
    const cases: [ReturnType<typeof rect>, [number, number]][] = [
      [[c(0, 0), c(5, -tol), c(5, 10), c(0, 10)], [5, -tol]],
      [[c(0, 0), c(5, 0), c(5, 10), c(0, 10), c(-tol, 5)], [-tol, 5]],
    ];
    for (const [ring, point] of cases) {
      const cuts = cutsFor(ring);
      expect(
        cuts.some((cut) => cut.coordinate.lon === point[0] && cut.coordinate.lat === point[1]),
      ).toBe(true);
    }
    // Top and east sides, on a face whose top/east edges sit at 0 so the
    // tolerance offset is exact in floating point.
    const shifted = leaf('G', [territory('main', ['a', 'b', 'c', 'd'])]);
    const shiftedStore = store(['a', -10, -10], ['b', 0, -10], ['c', 0, 0], ['d', -10, 0]);
    const shiftedEast: GeoMultiPolygon = [
      [[c(-5, -10), c(0, -10), c(tol, -5), c(0, 0), c(-5, 0)]],
    ];
    const shiftedWest: GeoMultiPolygon = [
      [[c(-10, -10), c(-5, -10), c(-5, tol), c(-10, 0)]],
    ];
    const plainEast: GeoMultiPolygon = [
      [[c(-5, -10), c(0, -10), c(0, 0), c(-5, 0)]],
    ];
    expect(
      computeEdgeCuts(shifted, shiftedStore, [shiftedWest, plainEast], -5).some(
        (cut) => cut.coordinate.lat === tol,
      ),
    ).toBe(true);
    expect(
      computeEdgeCuts(shifted, shiftedStore, [
        [[ [c(-10, -10), c(-5, -10), c(-5, 0), c(-10, 0)] ]],
        shiftedEast,
      ], -5).some((cut) => cut.coordinate.lon === tol),
    ).toBe(true);
  });

  it('does not record a vertex at or beyond an edge end', () => {
    const cases: ReturnType<typeof rect>[] = [
      [c(0, -1e-7), c(5, 0), c(5, 10), c(0, 10)],
      [c(-1e-7, 0), c(5, 0), c(5, 10), c(0, 10)],
    ];
    for (const ring of cases) {
      const cuts = cutsFor(ring);
      expect(cuts.map((cut) => [cut.coordinate.lon, cut.coordinate.lat])).toEqual(
        expect.arrayContaining([
          [5, 0],
          [5, 10],
        ]),
      );
      expect(cuts).toHaveLength(2);
    }
    const eastWithExtra: GeoMultiPolygon = [
      [[c(5, 0), c(10, -1e-7), c(10, 10), c(5, 10)]],
    ];
    expect(computeEdgeCuts(face, vertices, [[[west]], eastWithExtra], 5)).toHaveLength(2);
  });

  it('assigns a vertex equidistant from two edges to the earlier edge', () => {
    const cuts = cutsFor([c(0, 0), c(1e-7, 1e-7), c(5, 0), c(5, 10), c(0, 10)]);
    const corner = cuts.find(
      (cut) => cut.coordinate.lon === 1e-7 && cut.coordinate.lat === 1e-7,
    );
    expect(corner?.edgeStartIndex).toBe(0);
  });

  it('does not record a vertex half a degree from a diagonal edge', () => {
    const tri = leaf('T', [territory('main', ['a', 'b', 'c'])]);
    const triStore = store(['a', 0, 0], ['b', 10, 10], ['c', 0, 10]);
    const pieces: GeoMultiPolygon[] = [
      [[[c(4.5, 5.5), c(10, 10), c(0, 10)]]],
      [[[c(0, 0), c(10, 10), c(4.5, 5.5)]]],
    ];
    expect(computeEdgeCuts(tri, triStore, pieces, 5)).toEqual([]);
  });
});


describe('far-frame continuation — mutation gaps', () => {
  it('continues a vertical last segment straight north into the island', () => {
    const face = leaf('F', [
      territory('main', ['a', 'b', 'c', 'd']),
      territory('island', ['e', 'f', 'g', 'h']),
    ]);
    const vertices = store(
      ['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10],
      ['e', 11, 15], ['f', 13, 15], ['g', 13, 17], ['h', 11, 17],
    );
    const line = [c(-5, 5), c(12, 5), c(12, 12)];
    for (const points of [line, [...line].reverse()]) {
      const result = checkSplittable(face, vertices, createOpenKnifeLine(points));
      expect(result.status).toBe(SPLIT_CHECK_STATUS.Splittable);
      if (result.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(result.reason);
      expect(result.cutsBeyondLine).toBe(true);
    }
  });
});

describe('chord ends on vertices — mutation gaps', () => {
  it('splits corner to corner and through an interior point', () => {
    const diagonal = collectOpenPieces([[c(0, 0), c(10, 10)]], SQUARE);
    expect(diagonal.ok).toBe(true);
    if (diagonal.ok) expect(diagonal.pieces).toHaveLength(2);
    const bent = collectOpenPieces([[c(0, 5), c(5, 5), c(10, 5)]], SQUARE);
    expect(bent.ok).toBe(true);
    if (bent.ok) expect(bent.pieces).toHaveLength(2);
  });

  it('falls back to the whole-line direction when the last segment is one quantum', () => {
    const face = leaf('F', [
      territory('main', ['a', 'b', 'c', 'd']),
      territory('island', ['e', 'f', 'g', 'h']),
    ]);
    const vertices = store(
      ['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10],
      ['e', 13, 11], ['f', 15, 11], ['g', 15, 13], ['h', 13, 13],
    );
    const line = [c(-5, 5), c(12, 12), c(0, 12), c(1e-7, 12)];
    const result = checkSplittable(face, vertices, createOpenKnifeLine(line));
    expect(result.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (result.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(result.reason);
    // The continuation follows the whole line (north-east) and misses the
    // island due east of the line end.
    expect(result.cutsBeyondLine).toBeUndefined();
  });
});
