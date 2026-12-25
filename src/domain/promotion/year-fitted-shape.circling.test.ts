// `fitShapeToYear`・`shareNeighbourVertices`: 1〜2 点で世界を一周する輪へ、その年の隣の頂点を入れる（技術方針 §6.27）。
//
//   npx vitest run src/domain/promotion/year-fitted-shape.circling.test.ts

import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing, type PoleSide } from '../ring';
import { createVertex, createVertexStore } from '../vertex';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { sameWorldLand } from '../world-ring/world-land';

import { citedVertices, fitShapeToYear, shareNeighbourVertices, type RecordedShape } from './year-fitted-shape';

type Point = readonly [string, number, number];
const shapeOf = (points: readonly Point[], side?: PoleSide): RecordedShape => ({
  shape: createShape([createTerritoryRing(asRingId('r'), points.map(([id]) => asVertexId(id)), undefined, side)]),
  store: createVertexStore(points.map(([id, lon, lat]) => createVertex(asVertexId(id), createCoordinate(lon, lat)))),
});
const areaOf = ({ shape, store }: RecordedShape) => resolveWorldArea(shape, store)!;
const fresh = () => {
  let n = 0;
  return (place: { lon: number; lat: number }) =>
    createVertex(asVertexId(`new${String((n += 1))}`), createCoordinate(place.lon, place.lat));
};

const RINGS: readonly (readonly [string, readonly Point[]])[] = [
  ['1 点の円', [['a0', 0, 60]]],
  ['2 点の輪', [['a0', 0, 60], ['a1', 100, 60]]],
  ['逆回りの 2 点の輪', [['a0', 0, 60], ['a1', -100, 60]]],
];
const NEIGHBOUR = shapeOf([['n0', 10, 60], ['n1', 10, 50], ['n2', 120, 50], ['n3', 120, 60], ['n4', 180, 60], ['n5', 90, 70]]);

describe('点の少ない一周の輪へ、隣の頂点を入れる', () => {
  it.each(RINGS)('%s: 隣の頂点が全部入り、土地は変わらない', (_, points) => {
    const ring = shapeOf(points, 'north');
    const empty = citedVertices([]);
    const neighbours = citedVertices([NEIGHBOUR]);
    const fitted = fitShapeToYear(ring, { directDomain: neighbours, neighbours: empty, leaving: empty }, fresh());
    const shared = shareNeighbourVertices(ring, neighbours, shapeOf([['d0', 0, 0], ['d1', 1, 0], ['d2', 1, 1]]), fresh());
    for (const out of [fitted, shared]) {
      const ids = out.shape.rings[0]!.vertexIds.map(String);
      for (const id of [...points.map(([p]) => p), 'n0', 'n3', 'n4']) expect(ids.filter((x) => x === id)).toEqual([id]);
      expect(ids).not.toContain('n1');
      expect(new Set(ids.map((id) => JSON.stringify(out.store.byId.get(asVertexId(id))!.coordinate))).size).toBe(ids.length);
      expect(sameWorldLand(areaOf(out), areaOf(ring))).toBe(true);
    }
  });
});
