// 一周の輪を持つ面から多くの相手を順に引くときの、計算の量（技術方針 §6.27、B952）。
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { BOOLEAN_OP } from '../geometry/boolean-ops';
import polygonClipping from '../geometry/polygon-clipping/polygon-clipping.js';
import { RING_CONTAINMENT } from '../geometry/ring-relation';
import { POLE_SIDE } from '../ring';
import { combineWorldAreas } from './world-area-ops';
import { subtractWorldLand, withoutPassingPoints, worldLandDeg2 } from './world-land';
import {
  circlingRing, longestEdgeLon, ordinaryRing, worldAreaDeg2, worldRingContainment,
  WORLD_RING_KIND, type OrdinaryRing, type WorldArea,
} from './world-ring';

const box = (west: number, south: number, size: number): WorldCoordinate[] => [
  createCoordinate(west, south), createCoordinate(west + size, south),
  createCoordinate(west + size, south + size), createCoordinate(west, south + size),
];
const cap: WorldArea[number] = {
  outer: circlingRing([0, 120, -120].map((lon) => createCoordinate(lon, 40)), POLE_SIDE.North), holes: [],
};
const islands = (count: number): WorldArea =>
  Array.from({ length: count }, (_, i) => ({ outer: ordinaryRing(box(-179 + (358 * i) / count, -30, 1)), holes: [] }));
const square = (west: number, south: number, size: number): WorldArea =>
  [{ outer: ordinaryRing(box(west, south, size)), holes: [] }];

function subtracted(subject: WorldArea, clip: WorldArea): WorldArea {
  const result = subtractWorldLand(subject, clip);
  if (result.kind !== 'ok') throw new Error(result.kind);
  return result.area;
}

afterEach(() => vi.restoreAllMocks());

describe('多くの相手を順に引くときの計算の量', () => {
  it('引いた結果からもう一度引くとき、面の全部を集合演算へ通し直さない', () => {
    const union = vi.spyOn(polygonClipping, 'union');
    let land = subtracted([cap], square(0, 38, 5));
    union.mockClear();
    for (const west of [20, 40, 60, 80]) land = withoutPassingPoints(subtracted(land, square(west, 38, 5)), []);
    expect(union).not.toHaveBeenCalled();
    // 控えた広さは、通し直した広さと同じ。
    expect(worldAreaDeg2(land)).toBeCloseTo(worldLandDeg2(land)!, 9);
  });

  it('島の多い面でも、島の写しを 1 周分と少ししか集合演算へ渡さない', () => {
    const difference = vi.spyOn(polygonClipping, 'difference');
    const fine = circlingRing(Array.from({ length: 36 }, (_, i) => createCoordinate(-180 + i * 10, 40)), POLE_SIDE.North);
    subtracted([{ outer: fine, holes: [] }, ...islands(200)], square(20, 38, 5));
    expect(difference).toHaveBeenCalledTimes(1);
    const points = difference.mock.calls.flat(4).length;
    expect(points).toBeGreaterThan(200 * 4);
    expect(points).toBeLessThan(200 * 4 * 1.4);
  });

  it('穴の持ち主を探すとき、同じ輪を展開し直さない', () => {
    let reads = 0;
    const points = box(-10, -10, 20);
    const outer: OrdinaryRing = { kind: WORLD_RING_KIND.Ordinary, get points() { reads += 1; return points; } };
    const holes = Array.from({ length: 50 }, (_, i) => ordinaryRing(box(-9 + i / 10, 0, 1)));
    for (const hole of holes) expect(worldRingContainment(outer, hole)).toBe(RING_CONTAINMENT.Within);
    expect(reads).toBeLessThanOrEqual(2);
  });
});

describe('写しを並べる範囲', () => {
  it('経度の幅の長い辺は、その幅だけ外まで写しを並べる', () => {
    const wide: WorldArea = [{ outer: ordinaryRing([
      createCoordinate(-170, 0), createCoordinate(-20, 0), createCoordinate(130, 0),
      createCoordinate(130, 10), createCoordinate(-20, 10), createCoordinate(-170, 10),
    ]), holes: [] }];
    expect(longestEdgeLon(wide)).toBe(150);
    expect(longestEdgeLon([cap])).toBe(120);
    // 一周の輪は、最後の点から最初の点へ戻る辺も数える。
    const uneven = circlingRing([0, 100, 190].map((lon) => createCoordinate(lon, 40)), POLE_SIDE.North);
    expect(longestEdgeLon([{ outer: uneven, holes: [] }])).toBe(170);
    // 日付変更線をまたぐ島と、幅の長い国を合わせて引いても、広さの勘定が合う。
    const across: WorldArea = [{ outer: ordinaryRing([
      createCoordinate(175, 35), createCoordinate(-175, 35), createCoordinate(-175, 45), createCoordinate(175, 45),
    ]), holes: [] }];
    const world: WorldArea = [cap, ...wide];
    const rest = combineWorldAreas(BOOLEAN_OP.Difference, world, across);
    if (!rest.ok) throw new Error('計算できない');
    expect(worldAreaDeg2(rest.area)).toBeCloseTo(360 * 50 + 3000 - 50, 6);
  });
});
