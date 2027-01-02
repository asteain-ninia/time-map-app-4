// 末端地物の形と、それを作る輪（領土・穴）。
//
// 輪は、頂点の id の並びで表す。親の輪は `parentRingId` で指す。穴は必ず親を持つので、
// 型で必須にしてある。穴の親が領土、領土の親が穴であることは、型では表せないので
// {@link isAlternationValid} で調べる。

import { assertNever } from './assert-never';
import type { RingId, VertexId } from './ids';

export const RING_KIND = {
  Territory: 'territory',
  Hole: 'hole',
} as const;

export type RingKind = (typeof RING_KIND)[keyof typeof RING_KIND];

export const POLE_SIDE = { North: 'north', South: 'south' } as const;
export type PoleSide = (typeof POLE_SIDE)[keyof typeof POLE_SIDE];

/**
 * 領土と穴に共通の、輪郭の種類。
 *
 * `circlingSide` があれば、世界を一周する輪郭。値は、輪の内側（領土なら土地、穴なら穴）が広がる
 * 極の側。種類はこの値だけで決め、頂点の並びからは推測しない。
 */
interface RingContour {
  readonly circlingSide?: PoleSide;
}

/** 領土の輪。最上位か、穴の中の飛び地。 */
export interface TerritoryRing extends RingContour {
  readonly kind: typeof RING_KIND.Territory;
  readonly id: RingId;
  readonly vertexIds: readonly VertexId[];
  /** 無ければ最上位。あれば、その穴の中の飛び地。 */
  readonly parentRingId?: RingId;
}

/** 穴の輪。 */
export interface HoleRing extends RingContour {
  readonly kind: typeof RING_KIND.Hole;
  readonly id: RingId;
  readonly vertexIds: readonly VertexId[];
  readonly parentRingId: RingId;
}

export type Ring = TerritoryRing | HoleRing;

/**
 * 世界の全部を囲む外周か。海岸線が 1 本も無いので、頂点の無い一周の輪で表す。極の側は、
 * どちらでも同じ土地になるので、北に決めてある。
 */
export function isWholeWorldOutline(ring: Ring): boolean {
  return ring.kind === RING_KIND.Territory && ring.parentRingId === undefined &&
    ring.circlingSide === POLE_SIDE.North && ring.vertexIds.length === 0;
}

/**
 * 輪に必要な頂点の数。一周の輪は 1 点から（1 点なら、その緯度の円）。頂点を消した輪を世界の
 * 全部とみなさないので、0 にはならない。
 */
export function minRingVertexCount(ring: { readonly circlingSide?: PoleSide | undefined }): number {
  return ring.circlingSide === undefined ? 3 : 1;
}

/**
 * 世界を一周する輪を持つ形か。平面の多角形に直せないので、{@link Shape} を平面として扱う処理は、
 * 先にこれを確かめる。
 */
export function shapeCirclesWorld(shape: Shape): boolean {
  return shape.rings.some((ring) => ring.circlingSide !== undefined);
}

export function createTerritoryRing(
  id: RingId,
  vertexIds: readonly VertexId[],
  parentRingId?: RingId,
  circlingSide?: PoleSide,
): TerritoryRing {
  return {
    kind: RING_KIND.Territory,
    id,
    vertexIds,
    ...(parentRingId === undefined ? {} : { parentRingId }),
    ...(circlingSide === undefined ? {} : { circlingSide }),
  };
}

export function createHoleRing(
  id: RingId,
  vertexIds: readonly VertexId[],
  parentRingId: RingId,
  circlingSide?: PoleSide,
): HoleRing {
  return {
    kind: RING_KIND.Hole,
    id,
    vertexIds,
    parentRingId,
    ...(circlingSide === undefined ? {} : { circlingSide }),
  };
}

// 末端地物の形。輪の並びで、親子は各輪の `parentRingId` が表す。

export interface Shape {
  readonly rings: readonly Ring[];
}

export function createShape(rings: readonly Ring[] = []): Shape {
  return { rings };
}

export function withTerritoryRingVertexIds(
  ring: TerritoryRing,
  vertexIds: readonly VertexId[],
): TerritoryRing {
  return createTerritoryRing(ring.id, vertexIds, ring.parentRingId, ring.circlingSide);
}

export function withHoleRingVertexIds(
  ring: HoleRing,
  vertexIds: readonly VertexId[],
): HoleRing {
  return createHoleRing(ring.id, vertexIds, ring.parentRingId, ring.circlingSide);
}

/** 輪の種類・id・親の輪・一周の側を保ち、頂点の並びだけを差し替える（種類を問わない関数）。 */
export function withRingVertexIds(ring: Ring, vertexIds: readonly VertexId[]): Ring {
  return ring.kind === RING_KIND.Territory
    ? withTerritoryRingVertexIds(ring, vertexIds)
    : withHoleRingVertexIds(ring, vertexIds);
}

/** 最上位の輪か。 */
export function isTopLevelRing(ring: Ring): boolean {
  switch (ring.kind) {
    case RING_KIND.Territory:
      return ring.parentRingId === undefined;
    case RING_KIND.Hole:
      return false;
    default:
      return assertNever(ring);
  }
}

/** 領土と穴が交互に並び、いちばん外が領土になっているか。 */
export function isAlternationValid(shape: Shape): boolean {
  const byId = new Map<RingId, Ring>();
  for (const ring of shape.rings) {
    byId.set(ring.id, ring);
  }

  for (const ring of shape.rings) {
    switch (ring.kind) {
      case RING_KIND.Territory: {
        if (ring.parentRingId === undefined) {
          break;
        }
        const parent = byId.get(ring.parentRingId);
        if (parent === undefined || parent.kind !== RING_KIND.Hole) {
          return false;
        }
        break;
      }
      case RING_KIND.Hole: {
        const parent = byId.get(ring.parentRingId);
        if (parent === undefined || parent.kind !== RING_KIND.Territory) {
          return false;
        }
        break;
      }
      default:
        return assertNever(ring);
    }
  }
  return true;
}
