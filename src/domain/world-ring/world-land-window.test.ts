// 一周の輪を持つ面と相手の重なりを、相手の近くの頂点だけで計算すること（技術方針 §6.27）。
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { isOk, settledIntersection } from '../geometry/boolean-ops';
import polygonClipping from '../geometry/polygon-clipping/polygon-clipping.js';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { isRoundingSliver } from '../promotion/subtract-across-seam';
import { POLE_SIDE } from '../ring';
import { nearWindows } from './near-windows';
import { worldOverlap } from './world-land';
import { circlingRing, operandArea, ordinaryRing, type WorldArea } from './world-ring';

/** 0 以上 1 未満の決まった乱数。 */
function mulberry(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const grid = (x: number): number => Math.round(x * 1e4) / 1e4;
const at = (lon: number, lat: number): WorldCoordinate => createCoordinate(grid(lon), grid(lat));

/** 頂点が `count` 個の、ぎざぎざの海岸線を持つ北極側の土地。 */
const jaggedCap = (count: number, random: () => number, lat = 60): WorldArea => [{
  outer: circlingRing(
    Array.from({ length: count }, (_, i) => at(-180 + (360 * i) / count, lat + random() * 10)),
    POLE_SIDE.North,
  ),
  holes: [],
}];
const box = (west: number, south: number, east: number, north: number): GeoRing =>
  [at(west, south), at(east, south), at(east, north), at(west, north)];
const land = (...rings: GeoRing[]): WorldArea => rings.map((ring) => ({ outer: ordinaryRing(ring), holes: [] }));

const ONE_WORLD: GeoMultiPolygon = [[[
  createCoordinate(-180, -90), createCoordinate(180, -90), createCoordinate(180, 90), createCoordinate(-180, 90),
]]];
/** 頂点を 1 つも省かない計算。 */
function overlapOfWhole(a: WorldArea, b: WorldArea): GeoMultiPolygon | undefined {
  const common = settledIntersection(operandArea(a, -180, 180), operandArea(b, -180, 180));
  const once = isOk(common) ? settledIntersection(common.result, ONE_WORLD) : common;
  return isOk(once) ? once.result.filter((polygon) => !isRoundingSliver(polygon)) : undefined;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('一周の輪を持つ面の重なりの計算の量', () => {
  it('頂点の多い海岸線でも、相手から離れた頂点は集合演算へ渡さない', () => {
    const kernel = vi.spyOn(polygonClipping, 'intersection');
    const overlap = worldOverlap(jaggedCap(3000, mulberry(1)), land(box(10, 50, 12, 80)));
    expect(overlap).toHaveLength(1);
    const points = kernel.mock.calls.flat(4).length;
    expect(kernel).toHaveBeenCalled();
    expect(points).toBeLessThan(200);
  });
});

describe('相手から離れた頂点を省いた重なり', () => {
  it('省かない計算と、点の並びまで同じ', () => {
    const random = mulberry(7);
    let overlapping = 0;
    for (let n = 0; n < 150; n += 1) {
      const cap = jaggedCap(20 + Math.floor(random() * 200), random, 40 + random() * 30);
      const boxes = Array.from({ length: 1 + Math.floor(random() * 3) }, () => {
        const [west, south] = [random() * 400 - 200, 20 + random() * 50];
        return box(west, south, west + 1 + random() * 60, south + 1 + random() * 15);
      });
      const hole = { outer: ordinaryRing(box(-170, 30, 170, 85)), holes: [ordinaryRing(box(-100, 40, 100, 80))] };
      const other = n % 5 === 0 ? [hole] : land(boxes[0]!);
      const whole = overlapOfWhole(cap, other);
      expect(worldOverlap(cap, other)).toEqual(whole);
      expect(worldOverlap(other, cap)).toEqual(overlapOfWhole(other, cap));
      if ((whole?.length ?? 0) > 0) overlapping += 1;
    }
    expect(overlapping).toBeGreaterThan(50);
  });
});

describe('nearWindows', () => {
  const ring = (...points: readonly (readonly [number, number])[]): GeoRing => points.map(([lon, lat]) => at(lon, lat));

  it('相手のどれからも同じ側に離れて続く頂点を、両端だけにする', () => {
    const wavy = ring([-20, 0], [20, 0], [20, 20], [15, 21], [10, 22], [5, 23], [0, 24], [-10, 25], [-20, 20]);
    const near = nearWindows([[wavy]], [[box(-1, -1, 1, 1)]]);
    expect(near).toEqual([[ring([-20, 0], [20, 0], [5, 23], [0, 24], [-20, 20])]]);
  });

  it('2 つの相手の間の経度へ入る頂点は、間だけを通るうちだけ省く', () => {
    const others = [[box(-11, 0, -9, 10)], [box(9, 0, 11, 10)]];
    const between = ring([-20, -5], [20, -5], [20, 5], [5, 5], [4, 6], [3, 7], [-5, 5], [-20, 5]);
    expect(nearWindows([[between]], others)).toEqual([[ring([-20, -5], [20, -5], [20, 5], [5, 5], [-5, 5], [-20, 5])]]);
  });

  it('相手に届かない穴と片を外し、近くの輪は同じ参照のまま返す', () => {
    const outer = box(-20, -20, 20, 20);
    const far = box(10, 10, 12, 12);
    const near = box(-1, -1, 3, 3);
    const result = nearWindows([[outer, far, near], [box(100, 0, 110, 10), box(102, 2, 104, 4)]], [[box(-2, -2, 2, 2)]]);
    expect(result).toHaveLength(1);
    expect(result[0]).toHaveLength(2);
    expect(result[0]![0]).toEqual(outer);
    expect(result[0]![1]).toBe(near);
  });

  it('相手の縁にちょうど乗る頂点は省かない', () => {
    const touching = ring([1, -5], [5, -5], [5, 5], [1, 5], [1, 1], [1, 0], [1, -1]);
    expect(nearWindows([[touching]], [[box(-1, -1, 1, 1)]])[0]![0]).toEqual(touching);
  });

  it('相手の外接矩形から余白ちょうど離れた頂点は省かない', () => {
    // 余白は 10 目盛り（1e-6 度）。ちょうどその距離の頂点が続いても、両端だけにはしない。
    const exact = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
    const east = [exact(5, -0.5), exact(1.000001, -0.5), exact(1.000001, 0), exact(1.000001, 0.5), exact(5, 0.5)];
    const west = [exact(-5, -0.5), exact(-1.000001, -0.5), exact(-1.000001, 0), exact(-1.000001, 0.5), exact(-5, 0.5)];
    const south = [exact(-0.5, -5), exact(-0.5, -1.000001), exact(0, -1.000001), exact(0.5, -1.000001), exact(0.5, -5)];
    const north = [exact(-0.5, 5), exact(-0.5, 1.000001), exact(0, 1.000001), exact(0.5, 1.000001), exact(0.5, 5)];
    for (const edge of [east, west, south, north]) {
      expect(nearWindows([[edge]], [[box(-1, -1, 1, 1)]])).toEqual([[edge]]);
    }
  });

  it('頂点が 3 つの片と穴は、相手の近くにあれば外さない', () => {
    const triangle = ring([0, 0], [2, 0], [0, 2]);
    expect(nearWindows([[triangle]], [[box(-1, -1, 1, 1)]])).toEqual([[triangle]]);
    const withHole = nearWindows([[box(-20, -20, 20, 20), triangle]], [[box(-1, -1, 1, 1)]]);
    expect(withHole[0]).toHaveLength(2);
    expect(withHole[0]![1]).toBe(triangle);
  });
});
