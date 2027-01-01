// 頂点の多いリングの判定（B819）: 相手の数だけ全部の辺を読み直さないことと、辺を絞っても答えが変わらないこと。
import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { WorldCoordinate } from '../coordinate';
import { cellRingStrictlyContains, landsOverlap, RING_CONTAINMENT, ringContainment, sharesEdgeOnSameSide, toCellRing, type CellRing } from './ring-relation';

const CELL = 1e-7;
/** 目盛りの整数で書いた輪。 */
const ring = (cells: readonly (readonly [number, number])[]): CellRing =>
  toCellRing(cells.map(([lon, lat]): WorldCoordinate => ({ lon: lon * CELL, lat: lat * CELL })));

/** 半径 1e8 目盛りの、頂点が `count` 個の円。 */
const coast = (count: number) =>
  ring(Array.from({ length: count }, (_, i) => {
    const angle = (2 * Math.PI * i) / count;
    return [Math.round(1e8 * Math.cos(angle)), Math.round(1e8 * Math.sin(angle))] as const;
  }));

/** 頂点が `count` 個の大陸を、`count / 16` 個の島と比べる間に、大陸の頂点を読んだ回数。 */
function coastReads(count: number): number {
  const mainland = coast(count);
  let reads = 0;
  const watched: CellRing = {
    ...mainland,
    cells: new Proxy(mainland.cells, {
      get(target, key, receiver) {
        if (typeof key === 'string' && key !== 'length') reads += 1;
        return Reflect.get(target, key, receiver) as unknown;
      },
    }),
  };
  for (let i = 0; i < count / 16; i += 1) {
    const y = 8e7 + i * 100;
    const island = (x: number) => ring([[x, y], [x + 50, y], [x, y + 50]]);
    expect(landsOverlap([watched], [island(8e7)])).toBe(false);
    expect(cellRingStrictlyContains(watched, island(1e7))).toBe(true);
  }
  return reads;
}

describe('頂点の多いリング', () => {
  it('大陸の頂点と島の数を倍にしても、大陸の頂点を読む回数はほぼ倍に収まる', () => {
    expect(coastReads(2048)).toBeLessThan(3 * coastReads(1024));
  });

  it('辺の途中に頂点を足して増やしても、判定の結果は変わらない', () => {
    // 角は 24 の倍数の目盛りにあるので、どの辺も目盛りの上で 24 等分できる。
    const corner = fc.tuple(fc.integer({ min: -3, max: 3 }), fc.integer({ min: -3, max: 3 })).map(([x, y]) => [24 * x, 24 * y] as const);
    const triangle = fc.tuple(corner, corner, corner)
      .filter(([a, b, c]) => (b[0] - a[0]) * (c[1] - a[1]) !== (b[1] - a[1]) * (c[0] - a[0]));
    const divided = (corners: readonly (readonly [number, number])[], parts: number) =>
      ring(corners.flatMap(([x, y], i) => {
        const [toX, toY] = corners[(i + 1) % corners.length]!;
        return Array.from({ length: parts }, (_, k) => [x + ((toX - x) * k) / parts, y + ((toY - y) * k) / parts] as const);
      }));
    // 交差する点に頂点を足すと、交差が接点になる（`Crosses` が `Outside` になる）ので、収まるかどうかだけを比べる。
    const within = (outer: CellRing, inner: CellRing) => ringContainment(outer, inner) === RING_CONTAINMENT.Within;
    const judge = (a: CellRing, b: CellRing) =>
      [within(a, b), within(b, a), cellRingStrictlyContains(a, b), landsOverlap([a], [b]), sharesEdgeOnSameSide(a, b)];
    fc.assert(
      fc.property(triangle, triangle, fc.constantFrom(6, 8, 12, 24), fc.constantFrom(1, 6), (a, b, partsA, partsB) => {
        expect(judge(divided(a, partsA), divided(b, partsB))).toEqual(judge(ring(a), ring(b)));
      }),
      { numRuns: 2000, seed: fcSeed(819) },
    );
  });

  it('一直線につぶれたリングどうしは、辺が重なっても内部を持たない', () => {
    const flat = ring([[0, 0], [10, 0], [5, 0]]);
    expect(sharesEdgeOnSameSide(flat, flat)).toBe(false);
  });

  it('判定に使った頂点の配列は書き替えられず、座標の違うリングは覚えを使わない', () => {
    const island = ring([[0, 0], [50, 0], [0, 50]]);
    const mainland = coast(64);
    expect(cellRingStrictlyContains(mainland, island)).toBe(true);
    expect(() => {
      (mainland.cells as WorldCoordinate[])[0] = { lon: 0, lat: 0 };
    }).toThrow(TypeError);
    const moved: CellRing = ring(mainland.cells.map(({ lon, lat }) => [lon + 3e8, lat] as const));
    expect(cellRingStrictlyContains(moved, island)).toBe(false);
  });
});
