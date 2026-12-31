// U10 spatial-index wrapper tests — the generic query, the full replacement by
// bulkLoad, and the bbox helpers.

import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import {
  bboxesIntersect,
  expandBBox,
  multiPolygonBBox,
  ringBBox,
} from './bbox';
import { SpatialIndex, type IndexEntry } from './rtree';

function entry(ref: string, x: number, y: number, size: number): IndexEntry<string> {
  return { ref, minX: x, minY: y, maxX: x + size, maxY: y + size };
}

function refsOf(entries: readonly IndexEntry<string>[]): Set<string> {
  return new Set(entries.map((e) => e.ref));
}

// --- bbox helpers -----------------------------------------------------------

describe('bbox helpers', () => {
  it('computes a ring bbox', () => {
    const ring: GeoRing = [
      createCoordinate(1, 2),
      createCoordinate(5, 2),
      createCoordinate(5, 9),
      createCoordinate(1, 9),
    ];
    expect(ringBBox(ring)).toEqual({ minX: 1, minY: 2, maxX: 5, maxY: 9 });
  });

  it('returns undefined for an empty ring / empty multi-polygon', () => {
    expect(ringBBox([])).toBeUndefined();
    expect(multiPolygonBBox([])).toBeUndefined();
  });

  it('folds every piece of a multi-polygon into one box', () => {
    const mp: GeoMultiPolygon = [
      [[createCoordinate(0, 0), createCoordinate(2, 0), createCoordinate(2, 2)]],
      [[createCoordinate(10, 10), createCoordinate(12, 10), createCoordinate(12, 12)]],
    ];
    expect(multiPolygonBBox(mp)).toEqual({ minX: 0, minY: 0, maxX: 12, maxY: 12 });
  });

  it('bboxesIntersect is inclusive (touching boxes intersect)', () => {
    const a = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    const touch = { minX: 10, minY: 0, maxX: 20, maxY: 10 };
    const apart = { minX: 11, minY: 0, maxX: 20, maxY: 10 };
    expect(bboxesIntersect(a, touch)).toBe(true);
    expect(bboxesIntersect(a, apart)).toBe(false);
  });

  it('expandBBox grows by a margin on every side', () => {
    expect(expandBBox({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, 2)).toEqual({
      minX: -2,
      minY: -2,
      maxX: 12,
      maxY: 12,
    });
  });
});

// --- generic query ----------------------------------------------------------

describe('SpatialIndex query', () => {
  it('returns refs whose boxes intersect the query rectangle', () => {
    const idx = new SpatialIndex<string>();
    idx.bulkLoad([entry('A', 0, 0, 10), entry('B', 100, 0, 10), entry('C', 5, 5, 10)]);
    const hits = idx.search({ minX: 0, minY: 0, maxX: 12, maxY: 12 });
    expect(refsOf(hits)).toEqual(new Set(['A', 'C']));
  });

  it('bulkLoad replaces (does not append to) prior contents', () => {
    const idx = new SpatialIndex<string>().bulkLoad([entry('A', 0, 0, 10), entry('B', 20, 20, 10)]);
    idx.bulkLoad([entry('X', 0, 0, 1)]);
    const everywhere = { minX: -1000, minY: -1000, maxX: 1000, maxY: 1000 };
    expect(refsOf(idx.search(everywhere))).toEqual(new Set(['X']));
    idx.bulkLoad([]);
    expect(idx.search(everywhere)).toEqual([]);
  });
});
