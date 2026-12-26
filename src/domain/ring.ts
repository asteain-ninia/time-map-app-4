// Ring discriminated union (territory / hole) and the leaf feature's shape.
//
// A ring describes a closed path by an *ordered array of vertex IDs* (FR-20),
// never by embedding vertex instances — sharing is by ID reference (tech
// policy R6). The discriminant is the literal `kind` field, so a `switch` over
// rings is exhaustiveness-checked via `assertNever`.
//
// Hierarchy: rings form a forest via `parentRingId`. The territory -> hole ->
// territory -> ... alternation cannot be fully captured by the type system, so
// it is partly typed and partly a runtime invariant:
//   - A hole ring *must* reference a parent (a hole can never be outermost):
//     `parentRingId` is REQUIRED on HoleRing. Constructing a parentless hole is
//     a compile error.
//   - A territory ring's parent is OPTIONAL: a top-level territory has none; a
//     territory nested inside a hole (an enclave) references that hole.
//   - The full alternation (parent of a hole is a territory, parent of a nested
//     territory is a hole) is enforced at runtime by `isAlternationValid`.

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
 * 領土と穴に共通の、輪郭の種類（技術方針 §6.27）。
 *
 * `circlingSide` があれば世界を一周する輪郭で、値は輪の内側（領土なら土地、穴なら穴）が広がる極の側。無ければ普通の
 * 輪郭。種類は記録した値で決め、頂点の並びからは推測しない。
 */
interface RingContour {
  readonly circlingSide?: PoleSide;
}

/** Outer boundary of a (sub)area. May be top-level (no parent) or an enclave. */
export interface TerritoryRing extends RingContour {
  readonly kind: typeof RING_KIND.Territory;
  readonly id: RingId;
  readonly vertexIds: readonly VertexId[];
  /** Absent => outermost (top-level). Present => enclave inside a hole. */
  readonly parentRingId?: RingId;
}

/** A hole punched into a territory. Always has a parent (never outermost). */
export interface HoleRing extends RingContour {
  readonly kind: typeof RING_KIND.Hole;
  readonly id: RingId;
  readonly vertexIds: readonly VertexId[];
  /** REQUIRED: a hole can never be the outermost ring. */
  readonly parentRingId: RingId;
}

export type Ring = TerritoryRing | HoleRing;

/**
 * 世界の全部を囲む外周か。海岸線が 1 本も無いので、頂点を持たない一周の輪で書く。最上位の領土で、極の側は北と書く
 * （どちらの側と書いても同じ土地なので、1 通りにする。`editing/whole-world-outline.ts`）。
 */
export function isWholeWorldOutline(ring: Ring): boolean {
  return ring.kind === RING_KIND.Territory && ring.parentRingId === undefined &&
    ring.circlingSide === POLE_SIDE.North && ring.vertexIds.length === 0;
}

/**
 * 頂点を減らした後の輪に要る、最低の頂点の数。一周の輪郭は 1 点から（1 点なら、その緯度の円）。頂点を消した輪を
 * 世界の全部（{@link isWholeWorldOutline}）と読まないので、0 にはならない。
 */
export function minRingVertexCount(ring: { readonly circlingSide?: PoleSide | undefined }): number {
  return ring.circlingSide === undefined ? 3 : 1;
}

/** 世界を一周する輪を持つ形か。平らな多角形に直せないので、{@link Shape} を平らに読む処理は先にこれを見る。 */
export function shapeCirclesWorld(shape: Shape): boolean {
  return shape.rings.some((ring) => ring.circlingSide !== undefined);
}

// --- Constructors -----------------------------------------------------------

export function createTerritoryRing(
  id: RingId,
  vertexIds: readonly VertexId[],
  parentRingId?: RingId,
  circlingSide?: PoleSide,
): TerritoryRing {
  // exactOptionalPropertyTypes: only set the keys when the values are given.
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

// --- Shape (what a leaf feature owns) ---------------------------------------
//
// A shape is the set of rings making up a leaf feature's area: territory rings
// (with optional enclaves) and hole rings. Hierarchy is carried by each ring's
// parentRingId, not by nesting, so the structure stays flat and plain-mappable.

export interface Shape {
  readonly rings: readonly Ring[];
}

export function createShape(rings: readonly Ring[] = []): Shape {
  return { rings };
}

/** Lesson 5.18: emptiness is decided by length, not by a falsy short-circuit. */
export function isShapeEmpty(shape: Shape): boolean {
  return shape.rings.length === 0;
}

// --- withXxx for rings (every attribute covered) ----------------------------

export function withTerritoryRingVertexIds(
  ring: TerritoryRing,
  vertexIds: readonly VertexId[],
): TerritoryRing {
  return createTerritoryRing(ring.id, vertexIds, ring.parentRingId, ring.circlingSide);
}

export function withTerritoryRingParent(
  ring: TerritoryRing,
  parentRingId: RingId | undefined,
): TerritoryRing {
  return createTerritoryRing(ring.id, ring.vertexIds, parentRingId, ring.circlingSide);
}

export function withHoleRingVertexIds(
  ring: HoleRing,
  vertexIds: readonly VertexId[],
): HoleRing {
  return createHoleRing(ring.id, vertexIds, ring.parentRingId, ring.circlingSide);
}

export function withHoleRingParent(ring: HoleRing, parentRingId: RingId): HoleRing {
  return createHoleRing(ring.id, ring.vertexIds, parentRingId, ring.circlingSide);
}

/** 輪の種類・id・親の輪・一周の側を保ち、頂点の並びだけを差し替える（種類を問わない口）。 */
export function withRingVertexIds(ring: Ring, vertexIds: readonly VertexId[]): Ring {
  return ring.kind === RING_KIND.Territory
    ? withTerritoryRingVertexIds(ring, vertexIds)
    : withHoleRingVertexIds(ring, vertexIds);
}

// --- Runtime alternation invariant ------------------------------------------

/** True iff this ring is top-level (a territory with no parent). */
export function isTopLevelRing(ring: Ring): boolean {
  switch (ring.kind) {
    case RING_KIND.Territory:
      return ring.parentRingId === undefined;
    case RING_KIND.Hole:
      // A hole always has a parent, so it is never top-level.
      return false;
    default:
      return assertNever(ring);
  }
}

/**
 * Runtime invariant for the territory -> hole -> territory -> ... alternation
 * that the type system cannot fully express:
 *   - every hole's parent exists and is a territory ring;
 *   - every non-top-level territory's parent exists and is a hole ring;
 *   - top-level rings are territories (holes are never outermost).
 *
 * Returns true iff the alternation holds for every ring in the shape.
 */
export function isAlternationValid(shape: Shape): boolean {
  const byId = new Map<RingId, Ring>();
  for (const ring of shape.rings) {
    byId.set(ring.id, ring);
  }

  for (const ring of shape.rings) {
    switch (ring.kind) {
      case RING_KIND.Territory: {
        if (ring.parentRingId === undefined) {
          break; // top-level territory: valid.
        }
        const parent = byId.get(ring.parentRingId);
        // A nested territory (enclave) must sit inside a hole.
        if (parent === undefined || parent.kind !== RING_KIND.Hole) {
          return false;
        }
        break;
      }
      case RING_KIND.Hole: {
        const parent = byId.get(ring.parentRingId);
        // A hole must sit inside a territory.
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
