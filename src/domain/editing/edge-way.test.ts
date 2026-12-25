// 足した頂点の両側に残った長い辺の割り方と、2 本ある辺の選び方。
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { asVertexId } from '../ids';
import { createVertex, createVertexStore } from '../vertex';
import { circlingRing, isReadableRing, worldAreaDeg2 } from '../world-ring/world-ring';
import { splitsAroundAdded, wayAroundAdded } from './edge-way';

type Pair = readonly [number, number];

/** 頂点 v を `index` 番目に持つ一周の輪を割り、割った後の点の並びを返す。 */
function split(points: readonly Pair[], index: number, circling = true): Pair[] {
  const ids = points.map((_, i) => asVertexId(`v${String(i)}`));
  const store = createVertexStore(points.map(([lon, lat], i) => createVertex(ids[i]!, createCoordinate(lon, lat))));
  const splits = splitsAroundAdded(ids, index, circling, store);
  return points.flatMap((p, i) => [p, ...splits.filter((s) => s.index === i).flatMap((s) => s.points.map((q): Pair => [q.lon, q.lat]))]);
}

describe('splitsAroundAdded', () => {
  it('どの位置へ足しても一周の輪として読め、並びの向きと始点によらず同じ点で割る', () => {
    const others = [[[0, 60], [120, 70]], [[0, 60], [180, 70]], [[0, 60], [0.0000001, 70]], [[10, 60], [130, 50], [-110, 55]]] as const;
    for (const base of others) {
      for (let edge = 0; edge < base.length; edge += 1) {
        for (let lon = -180; lon < 180; lon += 7.3333333) {
          const points: Pair[] = [...base.slice(0, edge + 1), [Number(lon.toFixed(7)), 65], ...base.slice(edge + 1)];
          const added = edge + 1;
          const filled = split(points, added);
          expect(isReadableRing(circlingRing(filled.map(([x, y]) => createCoordinate(x, y)), 'north'))).toBe(true);
          const sorted = [...filled].map(String).sort();
          // 同じ土地を逆の並びで持つ隣の輪。ちょうど半周の 2 点では、どちらの並びでも東回りなので、辺の番号が入れ替わる。
          const reversed = [...points].reverse();
          const half = base.length === 2 && base[1][0] - base[0][0] === 180;
          const other = half && added === 1 ? [base[1], base[0], points[1]!] : half ? [base[1], points[2]!, base[0]] : reversed;
          expect(split(other, other.indexOf(points[added]!)).map(String).sort()).toEqual(sorted);
          if (base.length < 3) continue;
          const turned = [...points.slice(1), points[0]!];
          expect(split(turned, added - 1).map(String).sort()).toEqual(sorted);
        }
      }
    }
  });

  it('辺の上に足したときは、土地の広さが変わらない', () => {
    const area = (points: readonly Pair[]) =>
      worldAreaDeg2([{ outer: circlingRing(points.map(([x, y]) => createCoordinate(x, y)), 'north'), holes: [] }]);
    expect(area(split([[0, 60], [60, 65], [120, 70]], 1))).toBeCloseTo(area([[0, 60], [120, 70]]), 6);
    expect(area(split([[0, 60], [90, 65], [180, 70]], 1))).toBeCloseTo(area([[0, 60], [180, 70]]), 6);
  });

  it('2 点の一周の輪は割らず、普通の輪は足した頂点の両側だけを割る', () => {
    expect(split([[0, 60], [120, 70]], 1)).toHaveLength(2);
    expect(split([[0, 60], [60, 65], [120, 60], [60, 40]], 1, false)).toHaveLength(4);
    expect(split([[0, 60], [-70, 65], [120, 60], [60, 40]], 1, false)).toEqual([[0, 60], [-70, 65], [25, 62.5], [120, 60], [60, 40]]);
  });
});

it('2 点の輪の 2 本の辺は、並びが逆でも東回りか西回りかで見分ける', () => {
  const way = (points: readonly Pair[], index: number) => {
    const ids = points.map((_, i) => asVertexId(`v${String(i)}`));
    return wayAroundAdded(ids, index, true, createVertexStore(points.map(([lon, lat], i) => createVertex(ids[i]!, createCoordinate(lon, lat)))));
  };
  expect(way([[0, 60], [60, 60], [120, 60]], 1)).toEqual({ eastward: true, long: false });
  expect(way([[120, 60], [60, 60], [0, 60]], 1)).toEqual({ eastward: false, long: false });
  expect(way([[0, 60], [120, 60], [-120, 60]], 2)).toEqual({ eastward: true, long: true });
  expect(way([[120, 60], [0, 60], [-120, 60]], 2)).toEqual({ eastward: false, long: true });
  expect(way([[0, 60], [90, 60], [180, 60]], 1)).toEqual({ eastward: true, long: true });
  expect(way([[180, 60], [-90, 60], [0, 60]], 1)).toEqual({ eastward: true, long: true });
});
