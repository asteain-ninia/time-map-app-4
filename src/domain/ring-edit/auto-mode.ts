// 1 点目の位置から、穴を作るのか飛び地を作るのかを決める。土地の中なら穴、それ以外（面の外・境界の
// 上・穴の中）なら飛び地。
//
// 座標は輪の検証と同じ手順で連続した経度に直して丸め、判定と検証が食い違わないようにする。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { anchorLonToRef, ringLonExtentCenter, unwrapRing } from '../geo/index';
import {
  pointInPolygon,
  POINT_LOCATION,
  quantizeCoordinate,
  type GeoPolygon,
  type GeoRing,
  type PointLocation,
} from '../geometry/index';
import { ringCoordinates } from '../geometry/ring-flaws';
import { childrenOf } from '../ring-hierarchy';
import { RING_KIND, type Ring, type Shape } from '../ring';
import { getVertex, type VertexStore } from '../vertex';
import { isReadableRing, locateInWorldArea, worldRingOf } from '../world-ring/world-ring';

export const RING_ADD_MODE = {
  Hole: 'hole',
  Enclave: 'enclave',
} as const;

export type RingAddMode = (typeof RING_ADD_MODE)[keyof typeof RING_ADD_MODE];

/** 輪の頂点を引き、連続した経度に直して丸める。頂点が 1 つでも見つからなければ undefined。 */
export function resolveRing(store: VertexStore, ring: Ring): GeoRing | undefined {
  const representative: WorldCoordinate[] = [];
  for (const vid of ring.vertexIds) {
    const vertex = getVertex(store, vid);
    if (vertex === undefined) return undefined;
    representative.push(vertex.coordinate);
  }
  return unwrapRing(representative).map((c) => quantizeCoordinate(c));
}

/**
 * `point` を、解決済みの輪 `ring` と同じ周へ寄せる（360 度の整数倍だけ動かす）。地図で押した点の
 * 経度は何周分でもありうる。先頭の頂点ではなく経度の範囲の中央へ寄せるので、180 度より広い
 * 輪でも、内側の点は輪と同じ周に入る。
 */
export function onBranchOfRing(point: WorldCoordinate, ring: GeoRing): WorldCoordinate {
  return createCoordinate(anchorLonToRef(point.lon, ringLonExtentCenter(ring)), point.lat);
}

/** `point` が輪の内側にあるか。境界の上は外側とする。 */
export function strictlyInsideRing(point: WorldCoordinate, ring: GeoRing): boolean {
  return locateOnBranch(point, ring) === POINT_LOCATION.Inside;
}

/**
 * `point` が輪 `ring` の内側にあるか（境界上は外側）。世界を一周する輪は、記録された極の側まで
 * 内側とする。頂点が見つからない輪と、記録どおりに一周しない輪は、内側が無いものとする。
 */
export function ringEncloses(ring: Ring, store: VertexStore, point: WorldCoordinate): boolean {
  if (ring.circlingSide === undefined) {
    const geo = resolveRing(store, ring);
    return geo !== undefined && strictlyInsideRing(point, geo);
  }
  const points = ringCoordinates(ring.vertexIds, store);
  if (points === undefined) return false;
  const outer = worldRingOf(ring, points);
  return isReadableRing(outer) && locateInWorldArea(point, [{ outer, holes: [] }]) === POINT_LOCATION.Inside;
}

function locateOnBranch(point: WorldCoordinate, ring: GeoRing): PointLocation {
  const poly: GeoPolygon = [ring];
  return pointInPolygon(quantizeCoordinate(onBranchOfRing(point, ring)), poly);
}

/**
 * `point` が `shape` の土地の中にあるか。どれかの領土の輪の内側にあり、その領土の穴の
 * 中でなければ真。穴の中の飛び地は、領土の輪として別に調べる。
 */
export function isPointInSolidFill(
  shape: Shape,
  store: VertexStore,
  point: WorldCoordinate,
): boolean {
  for (const ring of shape.rings) {
    if (ring.kind !== RING_KIND.Territory) continue;
    if (!ringEncloses(ring, store, point)) continue;

    let inAHole = false;
    for (const child of childrenOf(shape, ring.id)) {
      if (child.kind !== RING_KIND.Hole) continue;
      if (ringEncloses(child, store, point)) {
        inAHole = true;
        break;
      }
    }
    if (!inAHole) return true;
  }
  return false;
}

/** 1 点目が穴を作るのか飛び地を作るのかを決める。`shape` は、いま見ている年の形を渡す。 */
export function classifyFirstClick(
  shape: Shape,
  store: VertexStore,
  firstClick: WorldCoordinate,
): RingAddMode {
  return isPointInSolidFill(shape, store, firstClick)
    ? RING_ADD_MODE.Hole
    : RING_ADD_MODE.Enclave;
}
