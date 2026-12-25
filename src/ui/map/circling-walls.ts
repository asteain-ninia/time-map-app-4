// 世界を一周する輪郭を持つ面（技術方針 §6.27）を、頂点を引くときの壁と吸着先に使う、普通の多角形に直す。
//
// 海岸線を 2 周分つないで、極の線までふさぐ。1 周分だけだと、ふさぐ経線の真上の点がどの周の写しでも境の上に乗り、
// 土地の中と読まれない。ふさぐ辺は本物の境ではないので、極の角の頂点 id を undefined にして、壁から外せるようにする。

import type { WorldCoordinate } from '../../domain/coordinate';
import type { LeafFeature } from '../../domain/feature';
import { LONGITUDE_PERIOD, wholeTurnsOver } from '../../domain/geo/index';
import { quantizeCoordinate, toCell } from '../../domain/geometry/quantize';
import type { GeoPolygon, GeoRing } from '../../domain/geometry/types';
import { leafShapePieces } from '../../domain/hierarchy/resolve-shape';
import type { VertexId } from '../../domain/ids';
import type { Ring } from '../../domain/ring';
import { getVertex, type VertexStore } from '../../domain/vertex';
import { developedRing, isReadableRing, WORLD_RING_KIND, worldRingOf, type WorldRing } from '../../domain/world-ring/world-ring';

/** 頂点の id の並び。ふさぐための角（記録に無い点）は undefined。 */
export type WallVertexIds = readonly (VertexId | undefined)[];

export interface CirclingWalls {
  readonly polygons: readonly GeoPolygon[];
  /** `polygons` と同じ並びの頂点 id。 */
  readonly vertexIds: readonly (readonly WallVertexIds[])[];
}

/** 外周の海岸線をつなぐ周。 */
const OUTER_TURNS = { first: 0, last: 1 };
/** 一周の穴の海岸線をつなぐ周。始まる経度が外周と違うので、両側に 1 周ずつ余らせて外周の範囲を覆う。 */
const HOLE_TURNS = { first: -1, last: 2 };

const placeKey = ({ lon, lat }: WorldCoordinate): string => {
  const turn = toCell(LONGITUDE_PERIOD);
  return `${String(((toCell(lon) % turn) + turn) % turn)},${String(toCell(lat))}`;
};

/** 頂点が引けないか、輪郭が読めなければ undefined。 */
export function circlingWalls(feature: LeafFeature, store: VertexStore): CirclingWalls | undefined {
  const polygons: GeoPolygon[] = [];
  const vertexIds: WallVertexIds[][] = [];
  for (const piece of leafShapePieces(feature.shape) ?? []) {
    const polygon: GeoRing[] = [];
    const ids: WallVertexIds[] = [];
    let extent: { readonly west: number; readonly east: number } | undefined;
    for (const ring of piece) {
      const read = readRing(ring, store);
      if (read === undefined) return undefined;
      const { world, idAt } = read;
      const outer = extent === undefined;
      const points = developedRing(world, outer ? OUTER_TURNS : HOLE_TURNS).map(quantizeCoordinate);
      const lons = points.map(({ lon }) => lon);
      const west = Math.min(...lons);
      const east = Math.max(...lons);
      const own = points.map((p) => idAt.get(placeKey(p)));
      // 一周の外周の中の普通の穴は、外周の範囲に掛かる周の全部に置く。
      const shifts = extent === undefined || world.kind === WORLD_RING_KIND.Circling
        ? [0]
        : wholeTurnsOver(west, east, extent.west, extent.east);
      extent ??= { west, east };
      for (const shift of shifts) {
        polygon.push(shift === 0 ? points : points.map(({ lon, lat }) => quantizeCoordinate({ lon: lon + shift, lat })));
        ids.push(own);
      }
    }
    polygons.push(polygon);
    vertexIds.push(ids);
  }
  return { polygons, vertexIds };
}

function readRing(ring: Ring, store: VertexStore): { readonly world: WorldRing; readonly idAt: ReadonlyMap<string, VertexId> } | undefined {
  const idAt = new Map<string, VertexId>();
  const points: WorldCoordinate[] = [];
  for (const id of ring.vertexIds) {
    const at = getVertex(store, id)?.coordinate;
    if (at === undefined) return undefined;
    points.push(at);
    idAt.set(placeKey(at), id);
  }
  const world = worldRingOf(ring, points);
  return isReadableRing(world) ? { world, idAt } : undefined;
}
