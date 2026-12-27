// 組み直した合体が、隣の地物の接する点を動かさないかの確かめ（B935）。目盛り 1 つの形を直接渡して見る。
//
//   npx vitest run src/ui/merge/neighbour-borders.test.ts
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../../domain/coordinate';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { createNeighbourBorders } from '../../domain/merge/neighbour-borders';
import { F, hist, leafOf, verts } from '../fixtures-vanish-shape';

type Point = readonly [number, number];
const area = (points: readonly Point[]): GeoMultiPolygon => [[points.map(([lon, lat]) => createCoordinate(lon, lat))]];
/** 角 `points` の隣が居るとき、`before` を `after` に置き換えてよいか。 */
const keeps = (points: readonly Point[], before: readonly Point[], after: readonly Point[]): boolean => {
  const ids = points.map((_, i) => `s${String(i)}`);
  const neighbour = hist('S', [{ year: 1000, features: [leafOf('S', ids)], vertices: verts(points.map(([lon, lat], i) => [ids[i]!, lon, lat])) }]);
  return createNeighbourBorders([neighbour], [F('T')])([F('T')], [area(before)], area(after));
};

describe('隣の角が、辺の途中の 1 点だけで接する', () => {
  const SQUARE: readonly Point[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const ABOVE: readonly Point[] = [[5, 10], [6, 12], [4, 12]];

  it('接する点で境がへこむ形も、ふくらむ形も断る', () => {
    for (const lat of [9.9999999, 10.0000001]) expect(keeps(ABOVE, SQUARE, [[0, 0], [10, 0], [10, 10], [5, lat], [0, 10]])).toBe(false);
  });

  it('接する点が、境の頂点か辺の途中に残れば断らない', () => {
    expect(keeps(ABOVE, SQUARE, SQUARE)).toBe(true);
    expect(keeps(ABOVE, SQUARE, [[0, 0], [10, 0], [10, 10], [5, 10], [0, 10]])).toBe(true);
    expect(keeps(ABOVE, SQUARE, [[0, 0], [10, 0], [10, 10], [2, 10], [1, 9.9999999], [0, 10]])).toBe(true);
  });

  it('日付変更線をまたぐ辺でも、どちらの経度で書いた点も見つける', () => {
    const across: readonly Point[] = [[175, 0], [185, 0], [185, 10], [175, 10]];
    const bent: readonly Point[] = [[175, 0], [185, 0], [185, 10], [180, 9.9999999], [175, 10]];
    for (const lon of [180, -180]) {
      const above: readonly Point[] = [[lon, 10], [lon - Math.sign(lon), 12], [lon - 2 * Math.sign(lon), 12]];
      expect(keeps(above, across, bent)).toBe(false);
      expect(keeps(above, across, across)).toBe(true);
    }
  });
});
