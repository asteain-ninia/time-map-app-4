import { expect, it } from 'vitest';
import { createCoordinate as c } from '../coordinate';
import { worldAreaDeg2, WORLD_RING_KIND } from '../world-ring/world-ring';
import { subtractLand, type Land } from './land';

it('北極から南極まで届く面の辺と、斜めの辺が緯度 0 で交わる角は、計算用の点と同じ位置でも残す', () => {
  const world: Land = { kind: 'world', shape: [{ outer: { kind: WORLD_RING_KIND.Circling, points: [], poleSide: 'north' }, holes: [] }] };
  const triangle: Land = { kind: 'planar', shape: [[[c(10, -10), c(30, 10), c(10, 10)]]] };
  const strip: Land = { kind: 'planar', shape: [[[c(20, -90), c(60, -90), c(60, 0), c(60, 90), c(20, 90)]]] };

  const first = subtractLand(world, triangle, []);
  if (first.kind !== 'ok') throw new Error(first.kind);
  const rest = subtractLand(first.land, strip, []);
  if (rest.kind !== 'ok' || rest.land.kind !== 'world') throw new Error(rest.kind);

  const overlap = 50;
  expect(worldAreaDeg2(rest.land.shape)).toBeCloseTo(360 * 180 - 200 - 40 * 180 + overlap, 6);
  expect(rest.land.shape.flatMap(({ outer }) => outer.points)).toContainEqual(c(20, 0));
});
