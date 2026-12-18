import { expect, it } from 'vitest';

import { createCoordinate as c } from '../coordinate';
import { isStrictEdgeSubdivision } from './strict-edge-subdivision';

it('経度の継ぎ目をまたぐ点も両方向で順に判定する', () => {
  const a = c(177, 0);
  const b = c(-178, 10);
  const points = [c(179, 4), c(-180, 6), c(-179, 8)];
  expect(isStrictEdgeSubdivision(a, b, points)).toBe(true);
  expect(isStrictEdgeSubdivision(b, a, [...points].reverse())).toBe(true);
  expect(isStrictEdgeSubdivision(a, b, [...points].reverse())).toBe(false);
  expect(isStrictEdgeSubdivision(a, b, [points[0]!, points[0]!])).toBe(false);
  expect(isStrictEdgeSubdivision(a, b, [b])).toBe(false);
  expect(isStrictEdgeSubdivision(a, b, [c(-180, 6.0000001)])).toBe(false);
});

it('対蹠点のあいだや格子の外の曲がりを形が同じと見なさない', () => {
  expect(isStrictEdgeSubdivision(c(0, 0), c(-180, 0), [c(-90, 0)])).toBe(false);
  expect(isStrictEdgeSubdivision(c(0, 0), c(10, 0), [c(5, 0.00000001)])).toBe(false);
  expect(isStrictEdgeSubdivision(c(0, 0), c(10, 0), [c(5.00000001, 0)])).toBe(true);
  expect(isStrictEdgeSubdivision(c(10, 0), c(10, -10), [c(10, -5)])).toBe(true);
});
