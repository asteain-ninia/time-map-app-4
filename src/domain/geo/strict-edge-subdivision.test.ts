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

it('格子上の斜辺の細分は、継ぎ目・逆順・目盛り一つの曲がりを含む 2400 例で整数の基準と一致する', () => {
  const folded = (lon: number): number => ((lon + 1800000000) % 3600000000 + 3600000000) % 3600000000 - 1800000000;
  const coord = (x: number, y: number) => c(folded(x) / 1e7, y / 1e7);
  let state = 0x3285;
  const draw = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  for (let i = 0; i < 600; i += 1) {
    const x = (i % 2 === 0 ? 1790000000 : -1790000000) + draw() % 10000000;
    const y = draw() % 1000000000 - 500000000;
    const dx = (draw() % 40000000 + 1) * (i % 2 === 0 ? 1 : -1);
    const dy = draw() % 50000000 - 25000000;
    const a = coord(x, y);
    const b = coord(x + 4 * dx, y + 4 * dy);
    const p = coord(x + dx, y + dy);
    const q = coord(x + 3 * dx, y + 3 * dy);
    expect(isStrictEdgeSubdivision(a, b, [p, q])).toBe(true);
    expect(isStrictEdgeSubdivision(b, a, [q, p])).toBe(true);
    expect(isStrictEdgeSubdivision(a, b, [q, p])).toBe(false);
    expect(isStrictEdgeSubdivision(a, b, [coord(x + dx, y + dy + 1), q])).toBe(false);
  }
});
