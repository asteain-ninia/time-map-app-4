// 世界を一周する輪のテストで共有する、点の並び・輪・面・末端地物のデータ。

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createLeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { ordinaryRing, type WorldArea, type WorldRing } from './world-ring';

export type Pair = readonly [number, number];
export type Points = readonly Pair[];

export const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
export const CIRCLE_60: Points = [[0, 60], [120, 60], [-120, 60]];

export const points = (...list: Pair[]): WorldCoordinate[] => list.map(([lon, lat]) => createCoordinate(lon, lat));

/** 四角の四隅。南西から東回り。 */
export const boxPoints = (west: number, south: number, east: number, north: number): Points =>
  [[west, south], [east, south], [east, north], [west, north]];

/** 四角の普通の輪。 */
export const box = (west: number, south: number, east: number, north: number): WorldRing =>
  ordinaryRing(points(...boxPoints(west, south, east, north)));

/** 1 片の面。 */
export const land = (outer: WorldRing, ...holes: WorldRing[]): WorldArea => [{ outer, holes }];

/** 外周と穴の点の並びから、末端の地物と、その頂点を作る。 */
export function face(id: string, outer: Points, side?: PoleSide, hole?: { readonly points: Points; readonly side?: PoleSide }, parent?: string) {
  const make = (prefix: string, list: Points): Vertex[] =>
    list.map(([lon, lat], i) => createVertex(asVertexId(`${prefix}${String(i)}`), { lon, lat }));
  const outerVertices = make(`${id}-o`, outer);
  const holeVertices = hole === undefined ? [] : make(`${id}-h`, hole.points);
  const rings = [
    createTerritoryRing(asRingId(`${id}-outer`), outerVertices.map((v) => v.id), undefined, side),
    ...(hole === undefined ? [] : [createHoleRing(asRingId(`${id}-hole`), holeVertices.map((v) => v.id), asRingId(`${id}-outer`), hole.side)]),
  ];
  const vertices = [...outerVertices, ...holeVertices];
  const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 1), COLOR, createShape(rings),
    parent === undefined ? {} : { parentId: asFeatureId(parent) });
  return { feature, vertices, store: createVertexStore(vertices) };
}
export type Face = ReturnType<typeof face>;
