// 一周の輪を持つ面から多くの相手を順に引くときの、計算の量（技術方針 §6.27、B952）。
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import polygonClipping from '../geometry/polygon-clipping/polygon-clipping.js';
import { RING_CONTAINMENT } from '../geometry/ring-relation';
import { POLE_SIDE } from '../ring';
import { subtractWorldLand, withoutPassingPoints, worldLandDeg2 } from './world-land';
import {
  circlingRing, ordinaryRing, worldAreaDeg2, worldRingContainment,
  WORLD_RING_KIND, type OrdinaryRing, type WorldArea,
} from './world-ring';

const box = (west: number, south: number, size: number): WorldCoordinate[] => [
  createCoordinate(west, south), createCoordinate(west + size, south),
  createCoordinate(west + size, south + size), createCoordinate(west, south + size),
];
const cap: WorldArea[number] = {
  outer: circlingRing([0, 120, -120].map((lon) => createCoordinate(lon, 40)), POLE_SIDE.North), holes: [],
};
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

  it('穴の持ち主を探すとき、同じ輪を展開し直さない', () => {
    let reads = 0;
    const points = box(-10, -10, 20);
    const outer: OrdinaryRing = { kind: WORLD_RING_KIND.Ordinary, get points() { reads += 1; return points; } };
    const holes = Array.from({ length: 50 }, (_, i) => ordinaryRing(box(-9 + i / 10, 0, 1)));
    for (const hole of holes) expect(worldRingContainment(outer, hole)).toBe(RING_CONTAINMENT.Within);
    expect(reads).toBeLessThanOrEqual(2);
  });
});
