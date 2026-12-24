// U40↔U24↔U10 wiring — the per-frame near-candidate query (`neighboursAt`) that
// feeds the live edit-session's slide / snap LIGHT PATH (受け入れ基準6 / 12, 診断
// HB3-20 / 教訓 5.7「ロジックがあっても UI から呼ばれず機能しない」).
//
// WHY THIS FILE EXISTS:
// `createEditSessionPort` already runs constrainSlide (排他) + decideSnap (滑り),
// and the release path already promotes a surviving snap to a share pair via
// `decideSharePairAtRelease` (built into `buildEditSnapshot`). But the App.tsx
// composition root INTENTIONALLY omitted the three deps those paths need
// (`neighboursAt` / `worldToScreen` / `snapDistancePx`), so the adapter fell back
// to a preview-only move: a dragged vertex tunnelled straight through a neighbour
// terminal and never snapped to / shared an adjacent boundary vertex. The slide /
// snap rules were live in the domain and unit-tested, yet UNREACHABLE from the UI
// (the exact 教訓 5.7 shape the whole HB3 round is about).
//
// This module owns the ONE rule that turns the LIVE committed domain (resolved at
// the current time) into the {@link SlideSnapNeighbours} for one drag frame:
//   - edges       — boundary edges of OTHER terminal features near the preview, for
//                    constrainSlide's collision detection (FR-28).
//   - candidates  — those terminals' polygons, for the point-in-polygon containment
//                    guard at t=0 / endpoints (FR-28 / FR-89).
//   - snapCandidates — every committed vertex of OTHER features near the preview, for
//                    decideSnap's screen-proximity share-vertex判定 (FR-31).
//   - containment — when the dragged vertex is a HOLE / ENCLAVE vertex of its OWN
//                    feature, the parent territory it must stay inside (FR-89).
//
// WHAT COUNTS AS AN OBSTACLE (HB4-2 / D56): only geometry that STAYS PUT this frame.
// Excluding the dragged FEATURE is not enough — under FR-30 a vertex is SHARED BY ID,
// so a neighbouring feature that references the dragged vertex deforms along with the
// drag. Its incident edges are not walls, and its committed outline is stale the moment
// the drag starts; fed to `constrainSlide` they made the vertex slide along its OWN
// (shared) boundary line — the user-reported 自辺に滑る defect. The rule is therefore
// per-VERTEX and keyed on IDENTITY, not on feature id and not on coordinates (two
// distinct vertices may sit at the same position and genuinely stay put — FR-28 must
// still slide there — and a coordinate can be ±360° from its stored representative).
// A deforming neighbour is NOT dropped wholesale: every edge of it that does NOT move
// stays a wall, so the stationary parts keep guarding FR-28. What it does lose is its
// point-in-polygon CANDIDATE polygon — neither its stale committed outline nor its
// preview outline can answer "is the dragged vertex inside?", because the dragged vertex
// IS one of that outline's vertices (see the candidate assembly below).
//
// It NARROWS via U10's RBush ({@link SpatialIndex}) so a 5,000-terminal project never
// scans every feature per frame (教訓 5.3 / 5.4): a query rectangle around the preview
// (widened by the snap distance in world units + a margin) selects the near terminals;
// only those are turned into edges / candidates / snap candidates.
//
// PURE / TESTABLE: no React, no store, no renderer import. The caller passes the live
// root + time + the snap world-margin (derived from the screen snap distance via the
// live camera). The SAME live-lookup helpers the hit-test / draw / snapshot use resolve
// the geometry, so what slides == what is drawn == what is committed (単一真実源, 教訓 5.29).

import {
  EDIT_TOOL,
  moveDraggedVertexSet,
  movingVertexIds as movingVertexIdsOf,
  rigidMoveDelta,
} from '../../domain/editing';
import type {
  BoundaryEdge,
  CandidateTerminal,
  DragSession,
  MovingVertexConstraint,
  ParentContainment,
  SnapCandidate,
} from '../../domain/editing';
import type { SlideSnapNeighbours } from './edit-session-adapter';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import type { Feature, LeafFeature } from '../../domain/feature';
import { FEATURE_KIND } from '../../domain/feature';
import type { GeoPolygon, GeoRing } from '../../domain/geometry/types';
import { alignMultiPolygon, anchorLonToRef, ringLonExtentCenter, shortestLonDeltaDeg, unwrapRingAnchored, unwrapRingClosed, wholeTurnsOver, LONGITUDE_PERIOD } from '../../domain/geo/index';
import type { Ring } from '../../domain/ring';
import type { RingId, VertexId } from '../../domain/ids';
import { getVertex, type VertexStore } from '../../domain/vertex';
import { quantizeCoordinate } from '../../domain/geometry/quantize';
import { leafShapePieces, resolveShapePieces } from '../../domain/hierarchy/resolve-shape';
import { expandBBox, multiPolygonBBox, type BBox } from '../../domain/spatial/bbox';
import { SpatialIndex, type IndexEntry } from '../../domain/spatial/rtree';
import { complete, completeEquals, type CompleteTimePoint } from '../../domain/time/time-point';
import { featuresAt, verticesAt } from '../live-lookup';

/** The live domain context the neighbour query resolves against (read fresh per frame). */
export interface NeighboursContext {
  /** The current committed domain root (single truth source, 技術方針 2.3). */
  readonly getRoot: () => DomainProject;
  /** The current timeline time the geometry resolves at (FR-57). */
  readonly getTime: () => TimePoint;
  /**
   * The snap proximity radius EXPRESSED IN WORLD UNITS at the current zoom — used
   * ONLY to widen the candidate query rectangle so a vertex just outside the bbox
   * but within the (screen) snap distance is still a candidate. The actual snap
   * decision stays SCREEN-space (decideSnap, FR-31); this is a conservative
   * pre-filter margin, never the snap rule itself. Non-finite / negative ⇒ no
   * extra margin.
   */
  readonly snapWorldMargin: () => number;
}

/**
 * The vertex ids that MOVE WITH the current drag frame (HB4-2 / D56).
 *
 * A boundary that is dragged along with the gesture is NOT a static obstacle, so it
 * must never be offered to `constrainSlide` as one. Under FR-30 the dragged vertex is
 * SHARED BY ID with the neighbouring features that reference it, so those neighbours'
 * incident edges move too — "belongs to another feature" is therefore NOT a sufficient
 * test, and the exclusion must be per-VERTEX, keyed on identity.
 *
 * Identity, never coordinates: two distinct vertices may sit at the same position
 * (they are NOT linked and the neighbour genuinely stays put — FR-28 must still slide
 * there), and a coordinate can be ±360° away from its stored representative across the
 * seam. Only the id says "this point moves when I drag".
 */
type MovingVertexIds = ReadonlySet<string>;

/**
 * 辺に頂点を足すドラッグ（B71）: 足す頂点はまだ誰も引いていない id なので
 * {@link MovingVertexIds} では隣の共有辺を壁から外せない。確定では両端の辺を
 * 引いている全部の輪に同じ頂点が入る（`applyEditProposal` の `edgeInsert`）ので、
 * その辺だけ（両端がちょうどこの組の辺だけ）は曲がる辺として扱う。両端 id を
 * moving 集合へ足す近道は、隣の隣接辺まで壁でなくなるので採らない。
 */
interface EdgeAddPair {
  readonly startVertexId: VertexId;
  readonly endVertexId: VertexId;
  readonly newVertexId: VertexId;
}

/** 両端がちょうど足す辺の組か（向き不問）。 */
function isEdgeAddSharedEdge(
  aId: VertexId | undefined,
  bId: VertexId | undefined,
  pair: EdgeAddPair | undefined,
): boolean {
  if (pair === undefined || aId === undefined || bId === undefined) return false;
  return (
    (aId === pair.startVertexId && bId === pair.endVertexId) ||
    (aId === pair.endVertexId && bId === pair.startVertexId)
  );
}

/** 片のどれかの輪が、足す辺の両端を続けて引いているか（B71。その片は曲がる）。 */
function pieceHasEdgeAddSharedEdge(
  polygonVertexIds: readonly (readonly VertexId[])[] | undefined,
  pair: EdgeAddPair | undefined,
): boolean {
  if (polygonVertexIds === undefined || pair === undefined) return false;
  for (const ids of polygonVertexIds) {
    for (let i = 0; i < ids.length; i += 1) {
      if (isEdgeAddSharedEdge(ids[i], ids[(i + 1) % ids.length], pair)) return true;
    }
  }
  return false;
}

/** The empty moving-set — nothing is excluded (feature-move / no dragged vertex). */
const NO_MOVING_VERTICES: MovingVertexIds = new Set<string>();

/**
 * The boundary edges of one resolved ring, keyed for slide-boundary identity, with the
 * edges INCIDENT TO A MOVING VERTEX dropped (HB4-2). `vertexIds` runs parallel to
 * `ring` (index i of both is the same vertex); when it is absent no edge can be
 * identified as moving and every edge is kept (the prior behaviour).
 *
 * `edgeKey` stays the ORIGINAL ring index, so dropping an edge never renumbers the
 * survivors — a highlight key identifies the same edge from frame to frame.
 */
function ringEdges(
  featureId: string,
  ringTag: string,
  ring: GeoRing,
  vertexIds: readonly VertexId[] | undefined,
  moving: MovingVertexIds,
  edgeAddPair?: EdgeAddPair,
): BoundaryEdge[] {
  const edges: BoundaryEdge[] = [];
  const n = ring.length;
  if (n < 2) return edges; // a ring needs ≥2 vertices to have an edge.
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n; // implicitly closed (first vertex not repeated).
    const a = ring[i]!;
    const b = ring[j]!;
    const aId = vertexIds?.[i];
    const bId = vertexIds?.[j];
    // The edge is dragged along with the gesture ⇒ not an obstacle this frame.
    if ((aId !== undefined && moving.has(aId)) || (bId !== undefined && moving.has(bId))) {
      continue;
    }
    // B71: 足す頂点が入る共有辺は、隣でも曲がるので壁ではない（隣接辺は壁のまま）。
    if (isEdgeAddSharedEdge(aId, bId, edgeAddPair)) continue;
    // NOTE: the vertex identity is consumed HERE and is deliberately NOT copied onto
    // the emitted edge. `constrainSlide`'s contract is "every edge you give me is a
    // real obstacle" — carrying an id it never reads would only invite a future reader
    // to believe that layer can tell a deforming candidate from a static one (it
    // cannot, and must not have to). Filtering is this caller's job, done right here.
    edges.push({ featureId, edgeKey: `${ringTag}:${i}`, a, b });
  }
  return edges;
}

/** Every boundary edge of a resolved polygon (outer + holes), keyed per ring. */
function polygonEdges(
  featureId: string,
  polyIndex: number,
  polygon: GeoPolygon,
  polygonVertexIds: readonly (readonly VertexId[])[] | undefined,
  moving: MovingVertexIds,
  edgeAddPair?: EdgeAddPair,
): BoundaryEdge[] {
  const edges: BoundaryEdge[] = [];
  for (let r = 0; r < polygon.length; r += 1) {
    const ring = polygon[r]!;
    edges.push(...ringEdges(featureId, `p${polyIndex}r${r}`, ring, polygonVertexIds?.[r], moving, edgeAddPair));
  }
  return edges;
}

/**
 * The resolved polygon pieces of a leaf feature at the current time PLUS the vertex
 * ids running parallel to them, or undefined when it cannot be resolved (a point /
 * line / unresolvable shape contributes no slide / containment geometry — 教訓 5.18
 * absence is the empty value, never a throw).
 *
 * The ids come from {@link leafShapePieces} — the SAME grouping `resolveLeafShape`
 * emits its pieces from — so `vertexIds[p][r][i]` is by construction the vertex whose
 * coordinate is `polygons[p][r][i]`; no second, drift-prone grouping is derived here
 * (単一真実源 / 教訓 5.29).
 */
function resolveTerminalGeometry(
  feature: Feature,
  store: VertexStore,
): { polygons: readonly GeoPolygon[]; vertexIds: readonly (readonly (readonly VertexId[])[])[]; ownedVertexIds: ReadonlySet<string> } | undefined {
  if (feature.kind !== FEATURE_KIND.Leaf) return undefined;
  const pieces = leafShapePieces(feature.shape);
  if (pieces === undefined) return undefined;
  // Resolve FROM the grouping we already have — calling `resolveLeafShape` here would
  // run `leafShapePieces` a second time over every leaf (HB4-2 review #4).
  const polygons = resolveShapePieces(pieces, store);
  if (polygons === undefined) return undefined;
  const vertexIds = pieces.map((piece) => piece.map((ring) => ring.vertexIds));
  const ownedVertexIds = new Set<string>();
  for (const piece of pieces) {
    for (const ring of piece) {
      for (const vid of ring.vertexIds) ownedVertexIds.add(vid);
    }
  }
  return { polygons, vertexIds, ownedVertexIds };
}

/**
 * Where each MOVING vertex sits THIS FRAME, keyed by id (FR-80). Built by the SAME
 * `moveDraggedVertexSet` the live preview store and the release snapshot use, so the
 * shape the constraint is computed against is byte-for-byte the shape that is drawn and
 * committed (単一真実源, 教訓 5.29/5.30).
 */
type MovingPositions = ReadonlyMap<string, WorldCoordinate>;

/**
 * A ring set rebuilt AT THE PREVIEW: its resolved rings with every MOVING vertex
 * replaced by ITS OWN position this frame (HB4-2 / FR-80).
 *
 * PER-VERTEX, NEVER "all moving vertices → the primary's preview" (FR-80 fix-forward):
 * with a multi-vertex selection the parent ring can carry SEVERAL moving vertices (a
 * rectangle select routinely grabs both hole and territory vertices of one leaf), and
 * substituting the primary's preview for each of them collapsed them onto ONE point —
 * a self-intersecting / degenerate parent polygon that is not the shape the drag
 * actually produces. `constrainSlide` then classified the dragged point against a
 * fiction: either no crossing was found and the drag froze at the press point (the
 * `pos = start` fallback), or a companion was let out of the real parent region
 * (FR-89 violation). The positions therefore come from {@link MovingPositions}.
 *
 * USED ONLY for the INVERSE {@link ParentContainment} region — the parent ring the
 * dragged hole/enclave vertex must stay INSIDE. When the parent ring itself references
 * a moving vertex (診断 H3), the parent boundary deforms with the drag, so the wall
 * the vertex must stay within is the parent's NEW loop, not its stale committed one.
 *
 * It is deliberately NOT used to build {@link CandidateTerminal} polygons any more — see
 * the candidate assembly in {@link createNeighboursQuery} for why a deforming neighbour
 * contributes NO containment polygon at all (HB4-2 review #1/#2).
 *
 * The PRIMARY's position in that map MUST already be on the world quantization grid:
 * {@link constrainSlide} quantizes its target before every point-in-polygon test, so a
 * raw (sub-grid) preview spliced into the ring puts the polygon's own vertex up to half
 * a grid cell away from the point being classified, and the exact-arithmetic predicate
 * then answers Inside / Outside where the true answer is Boundary (HB4-2 review #1).
 * One grid, one truth. (Companions are never the classified point, so they only need to
 * be where the commit will put them.)
 *
 * Each substituted point is expressed in the RING's ±360° longitude frame (nearest
 * branch to the coordinate it replaces), so a neighbour stored on the far side of the
 * antimeridian keeps a coherent outline instead of being torn 360° apart (R3).
 *
 * Returns the input polygon by reference when nothing moved (no allocation per frame
 * for the overwhelmingly common case of a ring that references no moving vertex).
 */
function previewPolygon(
  polygon: GeoPolygon,
  polygonVertexIds: readonly (readonly VertexId[])[] | undefined,
  movingPositions: MovingPositions,
): GeoPolygon {
  if (polygonVertexIds === undefined || movingPositions.size === 0) return polygon;
  let anyChanged = false;
  const rings: GeoRing[] = [];
  for (let r = 0; r < polygon.length; r += 1) {
    const ring = polygon[r]!;
    const ids = polygonVertexIds[r];
    if (ids === undefined) {
      rings.push(ring);
      continue;
    }
    let ringChanged = false;
    const next: WorldCoordinate[] = [];
    for (let i = 0; i < ring.length; i += 1) {
      const at = ring[i]!;
      const id = ids[i];
      const movedTo = id === undefined ? undefined : movingPositions.get(id);
      if (movedTo !== undefined) {
        next.push(alignedToBranch(movedTo, at));
        ringChanged = true;
      } else {
        next.push(at);
      }
    }
    rings.push(ringChanged ? next : ring);
    anyChanged = anyChanged || ringChanged;
  }
  return anyChanged ? rings : polygon;
}

/**
 * The position of every vertex that MOVES this frame, by the SAME rule the preview store
 * and the release snapshot apply (`moveDraggedVertexSet`): the primary at `previewOnGrid`,
 * each companion at its own committed position plus the primary's displacement (FR-80
 * 同一ベクトル). One implementation of the move, consumed everywhere (教訓 5.29/5.30).
 *
 * A gesture with NO resolvable primary body — an EDGE-ADD, whose reserved vertex is not
 * in the committed store yet — still previews that one id at `previewOnGrid`, which is
 * exactly the pre-FR-80 behaviour (and it names no committed ring, so it substitutes
 * nothing). A feature-move names no moving vertex at all: the empty map.
 */
function movingPositionsFor(
  session: DragSession,
  store: VertexStore,
  previewOnGrid: WorldCoordinate,
): MovingPositions {
  const primary = session.draggedVertexId;
  if (primary === undefined) return EMPTY_MOVING_POSITIONS;
  const moved = moveDraggedVertexSet(primary, session.companionVertexIds, store, previewOnGrid);
  if (moved === undefined) return new Map([[primary as string, previewOnGrid]]);
  const out = new Map<string, WorldCoordinate>();
  for (const v of moved) out.set(v.id, v.coordinate);
  return out;
}

const EMPTY_MOVING_POSITIONS: MovingPositions = new Map<string, WorldCoordinate>();

/**
 * `p` expressed in the ±360° longitude branch NEAREST to `ref`. A drag frame moves a
 * vertex by a tiny delta, so the nearest branch is always the intended one; this keeps
 * a substituted preview on the same branch as the ring it is spliced into (R3 seam).
 */
function alignedToBranch(p: WorldCoordinate, ref: WorldCoordinate): WorldCoordinate {
  const k = Math.round((ref.lon - p.lon) / LONGITUDE_PERIOD);
  return k === 0 ? p : { lon: p.lon + k * LONGITUDE_PERIOD, lat: p.lat };
}

/** The world-coordinate vertices a line / leaf feature owns, with ids (points never share). */
function featureSnapCandidates(feature: Feature, store: VertexStore): SnapCandidate[] {
  const out: SnapCandidate[] = [];
  if (feature.kind === FEATURE_KIND.Line) {
    for (const vid of feature.vertexIds) {
      const v = getVertex(store, vid);
      if (v !== undefined) out.push({ vertexId: v.id, position: v.coordinate });
    }
    return out;
  }
  // Aggregate carries no shape / vertices of its own (its area derives from
  // children, which are separate features handled in their own iteration).
  if (feature.kind !== FEATURE_KIND.Leaf) return out;
  // Leaf: every ring vertex (territory + hole + enclave). De-dup by id so a vertex
  // shared between rings is offered once.
  const seen = new Set<string>();
  for (const ring of feature.shape.rings) {
    for (const vid of ring.vertexIds) {
      if (seen.has(vid as unknown as string)) continue;
      seen.add(vid as unknown as string);
      const v = getVertex(store, vid);
      if (v !== undefined) out.push({ vertexId: v.id, position: v.coordinate });
    }
  }
  return out;
}

/**
 * Build the {@link ParentContainment} for an already-resolved parent of a HOLE /
 * ENCLAVE ring (受け入れ基準6 第4項 / FR-89).
 *
 * The rule (mirrors the slide containment semantics): a vertex on a HOLE ring must
 * stay inside the territory the hole is punched into; a vertex on an ENCLAVE
 * territory ring (a territory nested inside a hole) must stay inside that hole's
 * solid region. We resolve the PARENT ring's own loop to a polygon (outer = parent
 * ring; the parent's own inner holes are NOT carved out here — the constraint only
 * needs the immediate parent boundary the vertex must not cross) and supply its
 * edges for the tangential slide highlight.
 */
function containmentFor(
  feature: LeafFeature,
  parent: Ring,
  parentRing: GeoRing,
  moving: MovingVertexIds,
  movingPositions: MovingPositions,
  edgeAddPair?: EdgeAddPair,
): ParentContainment {
  const parentRingId = parent.id;
  // HB4-2 (診断 H3, the literal 自辺 case): when the PARENT ring itself references a
  // vertex that moves — a hole ring that touches the territory it is punched into, or
  // (FR-80) a companion of the grabbed vertex sitting on the parent ring — the parent
  // boundary moves with the drag too. Apply the identical per-vertex rule as for other
  // terminals: incident parent edges are not obstacles, and the parent outline is taken
  // at its PREVIEW shape (each moving vertex at ITS OWN new position), not its stale
  // committed one and not collapsed onto the primary.
  const parentIds: readonly (readonly VertexId[])[] = [parent.vertexIds];
  let polygon = previewPolygon([parentRing], parentIds, movingPositions);
  // Use the original parallel ID/coordinate loop for the stationary walls. The
  // edge-add below inserts one preview point; that shared edge is already removed
  // by ringEdges, and the indices of all the other edges must stay unchanged.
  const edges = ringEdges(feature.id, `parent:${parentRingId}`, polygon[0]!, parent.vertexIds, moving, edgeAddPair);
  // B71: 親輪が足す辺の両端を続けて引いているなら、確定では親輪にも同じ頂点が入る。
  // 親の輪郭へ下書きの点を差し込み、その辺は壁から外す（下の ringEdges）。
  if (edgeAddPair !== undefined) {
    const at = movingPositions.get(edgeAddPair.newVertexId);
    const ids = parent.vertexIds;
    const i = ids.findIndex((id, k) => isEdgeAddSharedEdge(id, ids[(k + 1) % ids.length], edgeAddPair));
    if (at !== undefined && i >= 0) {
      const ring = polygon[0]!;
      polygon = [[...ring.slice(0, i + 1), alignedToBranch(at, ring[i]!), ...ring.slice(i + 1)]];
    }
  }
  // (N725-9 必須1-c) The parent region as a function of the SET-DELTA OFFSET: the COMMITTED
  // ring with each moving parent vertex translated by that offset (stationary vertices left
  // in place). The set constraint (admissibleScale / the R2 re-check) evaluates the
  // point-in-polygon containment at the SAME offset it is probing, instead of against the
  // parent already baked to its full-delta shape — so a companion whose committed position is
  // legally inside the committed parent is never FALSELY judged Outside and made to abstain
  // (N725-9 敵対レビュー HIGH「棄権の巻き添え」). `polygon` (full-delta) is kept for the primary's
  // phase-1 constrainSlide, which does not scan the ray. The calling frame is anchored to
  // the individual vertex; primary press/committed replicas remain distinct in set-slide.
  const committedRing = parentRing;
  const movingMask = parent.vertexIds.map((vid) => moving.has(vid));
  const regionAtScaledDelta = (offset: { lon: number; lat: number }): GeoPolygon => [
    committedRing.map((c, i) =>
      movingMask[i] === true ? { lon: c.lon + offset.lon, lat: c.lat + offset.lat } : c,
    ),
  ];
  return {
    featureId: feature.id,
    polygon,
    edges,
    regionAtScaledDelta,
  };
}

/** Resolve a ring's vertex ids to a world-coordinate loop, or undefined if any missing. */
function ringCoordinates(ring: Ring, store: VertexStore): GeoRing | undefined {
  const coords: WorldCoordinate[] = [];
  for (const vid of ring.vertexIds) {
    const v = getVertex(store, vid);
    if (v === undefined) return undefined; // 片落とし禁止 — no partial ring (教訓 5.1).
    coords.push(v.coordinate);
  }
  return coords;
}

/**
 * One indexed terminal: a LEAF feature's id + its resolved polygon pieces. Built
 * over EVERY leaf terminal (not just the non-dragged ones) so the index is a pure
 * function of (root, time) and can be memoized across a drag's frames; the dragged
 * feature is skipped when COLLECTING hits, not when building (so the same index
 * serves any dragged feature at the same root/time — bughunt4 #3).
 */
interface NearTerminal {
  readonly featureId: string;
  /** 片ごとに経度が連続の多角形（{@link continuousPolygons}）。 */
  readonly polygons: readonly GeoPolygon[];
  /** {@link polygons} と並ぶ、片ごとの囲み。 */
  readonly pieceBoxes: readonly BBox[];
  /**
   * Parallel to {@link polygons}: `vertexIds[p][r][i]` is the identity of the vertex at
   * `polygons[p][r][i]`. Carried so the per-frame query can tell a STATIC boundary from
   * one that moves with the drag (HB4-2) — coordinates cannot (診断 H5 / R3 seam).
   */
  readonly vertexIds: readonly (readonly (readonly VertexId[])[])[];
  /** Every vertex id this terminal's rings reference — a cheap "does this drag deform me?". */
  readonly ownedVertexIds: ReadonlySet<string>;
}

interface ContainedRingOwner {
  readonly feature: LeafFeature;
  readonly ring: Ring;
  readonly parent: Ring;
}

interface ParentGeometry {
  readonly raw: GeoRing;
  readonly continuous: GeoRing;
  readonly center: number;
  readonly otherTurns: Map<number, GeoRing>;
}

/** The (root, time)-derived part of the query that is stable across a drag's frames. */
interface NeighboursBuild {
  readonly store: VertexStore;
  readonly features: readonly Feature[];
  readonly index: SpatialIndex<NearTerminal>;
  readonly entries: readonly IndexEntry<NearTerminal>[];
  /** `entries` 全体の経度の範囲。索引を何周ぶん引くかを決める。 */
  readonly lonExtent: { readonly min: number; readonly max: number };
  /** B173: parent-ring constraints by vertex identity, not the grabbed feature or local search radius. */
  readonly containedRings: ReadonlyMap<VertexId, readonly ContainedRingOwner[]>;
  /** Lazily derived committed parent loops; exactly the same (root,time) lifetime. */
  readonly parentGeometry: Map<LeafFeature, Map<RingId, ParentGeometry | undefined>>;
}

/**
 * 解決した片を、片ごとに経度が連続の形へ直す（B543）。保存された経度のままの輪は、日付変更線を挟んで 180 と
 * -150 のように並ぶと、地図を逆向きに 330 度横切る帯に読める。囲みも辺も内外の判定もその帯で働き、遠くの頂点の
 * 引きを止めた。
 *
 * 幅が 180 度未満の地物は、保存された値のままで連続なので触らない。直した頂点は格子へ丸める（±360 の足し算の
 * 端数を、厳密な内外の判定へ渡さない。教訓 5.45）。頂点の並びは変わらず、頂点 id の表との対応が保たれる。
 */
function continuousPolygons(polygons: readonly GeoPolygon[]): readonly GeoPolygon[] {
  const box = multiPolygonBBox(polygons);
  if (box === undefined || box.maxX - box.minX < LONGITUDE_PERIOD / 2) return polygons;
  return alignMultiPolygon(polygons, 0).map((polygon, p) =>
    polygon.map((ring, r) => ring.map((c, i) => (c.lon === polygons[p]![r]![i]!.lon ? c : quantizeCoordinate(c)))),
  );
}

/**
 * Build the {@link NeighboursBuild} for a (root, time): the live vertex store, the
 * resolved feature list, and a U10 RBush over EVERY leaf terminal's resolved
 * polygons. Pure in (root, time) — exactly the inputs `featuresAt` / `verticesAt`
 * read, so memoizing on them is complete and never stale.
 */
function buildNeighbours(root: DomainProject, time: TimePoint): NeighboursBuild {
  const store = verticesAt(root, time);
  const features = featuresAt(root, time);
  const index = new SpatialIndex<NearTerminal>();
  const entries: IndexEntry<NearTerminal>[] = [];
  const lonExtent = { min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY };
  const containedRings = new Map<VertexId, ContainedRingOwner[]>();
  for (const f of features) {
    if (f.kind !== FEATURE_KIND.Leaf) continue;
    let ringById: Map<RingId, Ring> | undefined;
    for (const ring of f.shape.rings) {
      if (ring.parentRingId === undefined) continue;
      ringById ??= new Map(f.shape.rings.map((r) => [r.id, r]));
      const parent = ringById.get(ring.parentRingId);
      if (parent === undefined) continue;
      const owner = { feature: f, ring, parent };
      for (const vid of new Set(ring.vertexIds)) {
        const list = containedRings.get(vid);
        if (list === undefined) containedRings.set(vid, [owner]);
        else list.push(owner);
      }
    }
    const geometry = resolveTerminalGeometry(f, store);
    if (geometry === undefined) continue;
    const { vertexIds, ownedVertexIds } = geometry;
    const polygons = continuousPolygons(geometry.polygons);
    if (polygons.length === 0) continue;
    const box = multiPolygonBBox(polygons);
    if (box === undefined) continue;
    const pieceBoxes = polygons.map((polygon) => multiPolygonBBox([polygon]) ?? box);
    const near: NearTerminal = { featureId: f.id, polygons, pieceBoxes, vertexIds, ownedVertexIds };
    entries.push({ ref: near, minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY });
    lonExtent.min = Math.min(lonExtent.min, box.minX);
    lonExtent.max = Math.max(lonExtent.max, box.maxX);
  }
  if (entries.length > 0) index.bulkLoad(entries);
  return { store, features, index, entries, lonExtent, containedRings, parentGeometry: new Map() };
}

/**
 * **線・点の頂点を引くときは、面の縁で止める拘束をかけない**（バグ狩り 2026-11-08 の 4 回目 1-1）。
 *
 * 面どうしは重ならない（FR-28）ので、面の頂点は隣の面の中へ入れずに縁を滑る。線・点は面と重なって
 * よい（FR-29「線情報・点情報は面情報と重なってよく、線・点に排他性はない」）。線・点の頂点はどの面とも
 * 共有しない（共有頂点を作れるのは面情報どうしと線情報どうしだけ。FR-30）ので、線・点の頂点を引いても、
 * 辺から足しても、面の形は 1 つも変わらない。拘束をかけると、国の面の上に描いた線・点は押した点が
 * もう面の内側にあり、`constrainSlide` が始点に止めて 0px になる。
 * 面の頂点を引くとき・持ち主が分からないときは拘束をかける。
 */
function draggedLineOrPoint(draggedFeature: Feature | undefined): boolean {
  return draggedFeature?.kind === FEATURE_KIND.Line || draggedFeature?.kind === FEATURE_KIND.Point;
}

/**
 * A single-slot memo of {@link buildNeighbours} keyed by (root, time). Reused across
 * the many pointermove frames of ONE drag (root + time are stable then); a root
 * REFERENCE change (any committed edit swaps a new root object) or a time VALUE
 * change rebuilds. The cache holds one entry — a drag never interleaves two domains.
 */
function createNeighboursBuildMemo(): (root: DomainProject, time: TimePoint) => NeighboursBuild {
  let cachedRoot: DomainProject | undefined;
  let cachedTime: CompleteTimePoint | undefined;
  let cached: NeighboursBuild | undefined;
  return (root, time) => {
    const completed = complete(time);
    if (
      cached !== undefined &&
      cachedRoot === root &&
      cachedTime !== undefined &&
      completeEquals(cachedTime, completed)
    ) {
      return cached;
    }
    cached = buildNeighbours(root, time);
    cachedRoot = root;
    cachedTime = completed;
    return cached;
  };
}

// ---------------------------------------------------------------------------
// N725-9 集合デルタ拘束 — the COMPANION side of the per-frame obstacle query
// ---------------------------------------------------------------------------
//
// The primary path above narrows around ONE preview point. FR-80 moves N vertices by one
// vector, and FR-28/FR-89 must hold for all of them (裁定 N725-9), so each companion needs
// its own obstacle bundle. The cost of that is DESIGNED, not stumbled into:
//
//  (A) INDEX SEARCHES ARE CONSTANT IN N. Every moving vertex travels the SAME delta, so
//      its swept box is a TRANSLATE of every other's. One union box over the whole set,
//      probed in the three ±360° frames, is 3 searches regardless of N — the memoized
//      RBush itself is already built once per drag (it is a pure function of (root, time)).
//  (B) DEGENERATE SELECTIONS FALL BACK, THEY DO NOT DEGRADE. A rectangle-select scattered
//      across the map makes the union box far larger than the sum of the individual boxes,
//      which would haul in terminals nobody is near. When that ratio blows past
//      {@link UNION_AREA_SLACK} we probe per vertex (3N cheap O(log n) searches) instead.
//      What we never do is give up the constraint because N is large — that is exactly the
//      教訓 5.7 shape (a rule the UI stops running) this whole change exists to remove.
//      SPECULATIVE (N725-9 敵対レビュー, 未計測): the per-vertex fallback then assigns pieces to
//      vertices, an N × (near-pieces) product. The `lowerBoundByMinY` range scan keeps that
//      near-linear for a COMPACT selection, but a selection scattered across MANY dense
//      neighbourhoods has no measured upper bound yet. Recorded as a known unquantified edge,
//      not a fixed defect — the coastline perf guard below exercises the compact-dense case only.
//  (C) GEOMETRY IS MATERIALISED ONCE PER PIECE, not once per (piece, vertex): the HB4-2
//      moving-vertex filter is one set for the whole gesture, so one edge list serves every
//      companion. Per-vertex work is then only an AABB test per near piece.
//  (D) SEAM (R3): each companion receives the geometry expressed in ITS OWN ±360° branch.

/** How much bigger than the sum of the per-vertex boxes the union may be before we
 * stop using it (a scattered selection). Chosen loose: overlapping boxes make the sum
 * an over-count, so a dense selection is nowhere near this. */
const UNION_AREA_SLACK = 16;

/**
 * A box PROVABLY containing everything a moving vertex can sweep through this frame.
 *
 * The committed vector is NOT the raw cursor vector: `constrainSlide` may deflect it
 * (tangential slide), so a box hugging the straight line `from → from + rawDelta` is not
 * conservative — a slide that turns a corner would leave it. What IS bounded is the
 * DISTANCE: every tangential step is a projection, so the slid position never gets farther
 * from the PRESS point than the raw target is (`|slid − start| ≤ |target − start| = reach`).
 * Hence the destination lies in the disc of radius `reach` centred at `from + (start −
 * primaryFrom)` — the vertex's own copy of the press point — and the swept segment lies in
 * the union of that disc with `from`. This box is that union, plus `pad` for the
 * quantization the constraint applies at both ends.
 *
 * `reach` MUST be the RAW (un-wrapped) start→preview distance, not the shortest-wrapped
 * gesture (必須2 / MED-3): `constrainSlide` has no longitude wrapping, so on a ±360° seam
 * crossing it sweeps the LONG way and `|slid − start|` is the raw magnitude. A wrapped reach
 * collapses to a fraction of a degree there and this box would no longer contain the sweep.
 * See the caller. (For a non-seam drag raw == wrapped, so this is only ever wider, never
 * narrower, than the previous behaviour — the common case is unchanged.)
 *
 * Deliberately NOT widened by the snap margin: the snap margin sizes the SNAP candidate
 * pre-filter, and using it here would be both unsound for a fast drag (reach can exceed it)
 * and needlessly wide for a slow one (reach is usually a fraction of it).
 */
function reachBox(
  from: WorldCoordinate,
  pressOffsetLon: number,
  pressOffsetLat: number,
  reach: number,
  pad: number,
): BBox {
  const anchorLon = from.lon + pressOffsetLon;
  const anchorLat = from.lat + pressOffsetLat;
  return expandBBox(
    {
      minX: Math.min(from.lon, anchorLon - reach),
      minY: Math.min(from.lat, anchorLat - reach),
      maxX: Math.max(from.lon, anchorLon + reach),
      maxY: Math.max(from.lat, anchorLat + reach),
    },
    pad,
  );
}

/**
 * Slack added to every {@link reachBox}: the constraint quantizes coordinates onto the
 * 1e-7 world grid (half a cell = 5e-8 of movement), so a few grid cells of margin makes
 * the box conservative with respect to that rounding as well.
 */
const REACH_BOX_PAD = 1e-6;

function unionBox(boxes: readonly BBox[]): BBox | undefined {
  let acc: BBox | undefined;
  for (const b of boxes) {
    acc =
      acc === undefined
        ? b
        : {
            minX: Math.min(acc.minX, b.minX),
            minY: Math.min(acc.minY, b.minY),
            maxX: Math.max(acc.maxX, b.maxX),
            maxY: Math.max(acc.maxY, b.maxY),
          };
  }
  return acc;
}

function boxArea(b: BBox): number {
  return Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);
}

/** `b` translated along longitude only (latitude is never periodic — FR-05). */
function shiftBox(b: BBox, dx: number): BBox {
  return { minX: b.minX + dx, minY: b.minY, maxX: b.maxX + dx, maxY: b.maxY };
}

/** One near polygon PIECE with its geometry materialised once for the whole set (C). */
interface NearPiece {
  readonly featureId: string;
  readonly bbox: BBox;
  readonly edges: readonly BoundaryEdge[];
  /** Absent when this piece deforms with the drag (HB4-2: no point-in-polygon guard). */
  readonly candidate: CandidateTerminal | undefined;
}

/**
 * Index of the first piece whose `bbox.minY` is >= `threshold`, in a list sorted by
 * `bbox.minY`. Plain binary search — it exists so the per-vertex assignment scans a RANGE
 * of near pieces rather than all of them (the N × pieces term of the frame budget).
 */
function lowerBoundByMinY(pieces: readonly NearPiece[], threshold: number): number {
  let lo = 0;
  let hi = pieces.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pieces[mid]!.bbox.minY < threshold) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** `dx`（360 度の倍数）だけ経度をずらす。±360 の足し算の端数は格子へ丸めて落とす（教訓 5.45）。 */
function translateCoordinate(c: WorldCoordinate, dx: number): WorldCoordinate {
  return dx === 0 ? c : quantizeCoordinate({ lon: c.lon + dx, lat: c.lat });
}

function translatePolygon(polygon: GeoPolygon, dx: number): GeoPolygon {
  return dx === 0 ? polygon : polygon.map((ring) => ring.map((c) => translateCoordinate(c, dx)));
}

/**
 * Create the per-frame {@link SlideSnapNeighbours} query for the live edit session.
 * Returns a `neighboursAt(preview, session)` the adapter calls each move when a
 * single vertex is being dragged.
 *
 * Each call resolves the LIVE committed domain at the current time, builds a U10
 * RBush over the OTHER terminal features (the dragged feature is never its own
 * slide / snap candidate), queries it with a rectangle around the preview widened
 * by the snap world margin, and turns the near terminals into edges / candidates /
 * snapCandidates — plus the containment constraint for a hole/enclave dragged vertex.
 */
export function createNeighboursQuery(
  ctx: NeighboursContext,
): (preview: WorldCoordinate, session: DragSession) => SlideSnapNeighbours {
  // PER-DRAG MEMO (bughunt4 #3): the snap/slide light path calls this closure once
  // per pointermove frame of a drag, and the (root, time)-derived part — the live
  // vertex store, the resolved feature list, AND the U10 RBush over every OTHER
  // terminal's resolved polygons — is IDENTICAL across all those frames (the
  // committed domain + timeline time are stable while a single drag is in flight;
  // only the dragged PREVIEW moves). Rebuilding it each frame re-resolved every
  // leaf's shape and re-bulk-loaded the whole index → O(n) per frame at the 5,000
  // 規模. We hold the build in the closure scope and reuse it while (root, time) are
  // unchanged. CORRECTNESS: `root` is the committed `DomainProject` reference — U16
  // swaps a NEW root object on ANY edit (immutable value objects + structural
  // sharing), so a reference change after an edit invalidates the memo and the next
  // frame rebuilds against the edited domain (never a stale index). `time` is
  // compared by VALUE (the same complete year/month/day resolves the same snapshot
  // via resolveAt), so a timeline move also rebuilds. Both inputs are exactly what
  // `featuresAt` / `verticesAt` read, so keying on them is complete.
  const memo = createNeighboursBuildMemo();

  return (preview, session): SlideSnapNeighbours => {
    const root = ctx.getRoot();
    const time = ctx.getTime();
    const build = memo(root, time);
    const { store, features, index, entries, lonExtent, containedRings, parentGeometry } = build;
    const draggedFeatureId = session.target.featureId;

    // The dragged feature itself (for the hole/enclave containment constraint).
    const draggedFeature = features.find((f) => f.id === draggedFeatureId);

    // HB4-2 / D56 — the vertices that MOVE this frame. `draggedVertexId` is the single
    // place the session already decided this (vertex-move ⇒ the moved vertex; edge-add
    // ⇒ the id reserved for the vertex the gesture mints, which no committed ring
    // references yet, so it filters nothing; feature-move ⇒ undefined and this whole
    // path is not taken by the adapter). Sharing (FR-30) needs NO re-derivation: a
    // shared vertex IS the same id in every ring that references it, so the one id
    // already names every feature that moves with it (教訓 5.30 — never derive an
    // established relation a second time). A Set so multi-select (FR-80) can widen this
    // later without touching any of the rules below.
    //
    // SCOPE — EDGE-ADD IS OUTSIDE D56 (HB4-2 review #5; pre-existing behaviour, not a
    // regression of this fix): `newVertexId` names a vertex no COMMITTED ring references
    // yet, so this set filters nothing for an edge-add. Pulling a new vertex out of an
    // edge SHARED with a neighbour (FR-30) therefore leaves the neighbour's coincident
    // edge a static obstacle, so an edge-add always begins ON an obstacle edge and takes
    // the t=0 existing-contact path.
    //
    // 増分 8A の手直し（反証 重 2）以降、確定の経路は足した頂点を **共有辺の隣の輪にも入れる**
    // （`applyEditProposal` の `edgeInsert`）。B71 で、この問い合わせも「EdgeAdd の両端の辺を
    // 引いている隣は曲がる」を明示的に扱うようになった（下の `edgeAddPair`。その辺だけを
    // 壁から外し、その片を内外判定の候補から外す）。When FR-80 widens
    // this Set, widen it with COMMITTED vertex ids; edge-add needs its own explicit decision
    // rather than falling out of this one.
    //
    // FR-80 (now): the widening is `movingVertexIdsOf`, and it honours that scope note —
    // companions come from the U22 selection set, which holds only DRAWN, COMMITTED
    // vertices, and an edge-add's reserved id can never acquire companions (only a
    // VertexMove target carries them). So every id added here really does name geometry
    // that deforms this frame, which is precisely the licence to stop treating its
    // incident edges as walls.
    const movingVertexIds: MovingVertexIds = movingVertexIdsOf(session);
    // B71: 面の辺に頂点を足すときだけ、両端の組を別に持つ（線・点は面を障害物にしない）。
    const edgeAddPair: EdgeAddPair | undefined =
      session.target.tool === EDIT_TOOL.EdgeAdd && draggedFeature?.kind === FEATURE_KIND.Leaf
        ? {
            startVertexId: session.target.startVertexId,
            endVertexId: session.target.endVertexId,
            newVertexId: session.target.newVertexId,
          }
        : undefined;
    // 線・点の頂点を引いても面の形は変わらないので、面の辺も面の多角形も障害物にしない（1-1。FR-29）。
    const freeOfAreas = draggedLineOrPoint(draggedFeature);

    // The query rectangle: a point around the preview, widened by the snap world
    // margin (so a vertex within the screen snap distance but outside the terminal
    // bbox is still considered). RBush's search bounds are INCLUSIVE, so a margin of 0
    // still returns a feature whose bbox touches the preview point — no epsilon needed.
    // SEAM (±360°, R3): a neighbour stored on the FAR side of the antimeridian (e.g.
    // preview at 179.5°, neighbour at −179.5°, actually 1° apart) has a bbox the single
    // preview-frame rectangle would miss, so we probe the query in every whole-turn frame
    // the index can meet it in and de-duplicate by feature — what slides / snaps then
    // agrees with what the user sees across the seam (単一真実源 5.29). The camera centre is
    // never folded (FR-07), so the preview can be any number of turns from the stored data.
    const rawMargin = ctx.snapWorldMargin();
    const margin = Number.isFinite(rawMargin) && rawMargin > 0 ? rawMargin : 0;
    const queryBoxAt = (lon: number): BBox => ({
      minX: lon - margin,
      minY: preview.lat - margin,
      maxX: lon + margin,
      maxY: preview.lat + margin,
    });

    const edges: BoundaryEdge[] = [];
    const candidates: CandidateTerminal[] = [];
    const snapCandidates: SnapCandidate[] = [];

    const nearHits: IndexEntry<NearTerminal>[] = [];
    if (entries.length > 0) {
      const seenNear = new Set<string>();
      for (const dx of wholeTurnsOver(lonExtent.min, lonExtent.max, preview.lon - margin, preview.lon + margin)) {
        for (const hit of index.search(queryBoxAt(preview.lon - dx))) {
          // The memoized index holds EVERY terminal (so it is a pure function of
          // (root, time) and reusable across drags); skip the dragged feature here so
          // it is never its own slide / snap candidate — identical to the prior
          // build-time exclusion (bughunt4 #3).
          if (hit.ref.featureId === draggedFeatureId) continue;
          if (seenNear.has(hit.ref.featureId)) continue;
          seenNear.add(hit.ref.featureId);
          nearHits.push(hit);
        }
      }
    }
    // この引きが通る経度の範囲。`constrainSlide` は経度を折り返さないので、片はこの範囲と同じ周で渡す（B543）。
    const spanMinX = Math.min(session.start.lon, preview.lon) - margin;
    const spanMaxX = Math.max(session.start.lon, preview.lon) + margin;
    const nearFeatureIds = new Set<string>();
    for (const hit of nearHits) {
      // 線・点を引くときは、面は障害物にも吸着の候補にもならない（1-1。FR-29 / FR-30）。
      if (freeOfAreas) continue;
      const near = hit.ref;
      nearFeatureIds.add(near.featureId);
      // HB4-2: a neighbour that references a MOVING vertex (FR-30 sharing) is not a
      // static obstacle — it deforms with the drag. Its INCIDENT edges are dropped;
      // every other edge of it stays a wall, so FR-28 still holds against the parts
      // that genuinely stay put.
      const deforms = referencesAny(near.ownedVertexIds, movingVertexIds);
      const moving = deforms ? movingVertexIds : NO_MOVING_VERTICES;
      for (let p = 0; p < near.polygons.length; p += 1) {
        const ids = near.vertexIds[p];
        const pieceBox = near.pieceBoxes[p]!;
        // 広い片は 2 つ以上の周でかかりうる。
        const turns = wholeTurnsOver(pieceBox.minX, pieceBox.maxX, spanMinX, spanMaxX);
        if (turns.length === 0) {
          // 範囲にかからない片（同じ地物の離れた片）は、引いている点に近い側の周で渡す。
          const center = (pieceBox.minX + pieceBox.maxX) / 2;
          turns.push(anchorLonToRef(center, preview.lon) - center);
        }
        const placed = turns.map((dx) => translatePolygon(near.polygons[p]!, dx));
        for (const polygon of placed) {
          for (const e of polygonEdges(near.featureId, p, polygon, ids, moving, edgeAddPair)) edges.push(e);
        }
        // CANDIDATE POLYGON = the point-in-polygon containment guard. A piece that
        // DEFORMS this frame must supply NONE (HB4-2 review #1/#2/#3), per PIECE so a
        // multi-polygon neighbour keeps guarding with the pieces that do not move:
        //
        //  - its COMMITTED outline is stale the instant the drag starts (the whole
        //    point of D56), and
        //  - its PREVIEW outline answers nothing: the dragged vertex IS a vertex of it,
        //    so "is the dragged point inside?" is the tautology "Boundary" — except the
        //    predicate is exact-arithmetic while `constrainSlide` quantizes its target,
        //    so a sub-grid preview made it answer *Inside* and manufactured a slide
        //    along an unrelated stationary edge (review #1, ~40% of off-grid targets), and
        //  - `constrainSlide` also tests `start` — the PREVIOUS-FRAME position, pinned at
        //    the press point for the whole gesture (drag-session: `updateDrag` never
        //    advances `start`) — against these polygons. A rebuilt outline can strictly
        //    contain that old point, firing the EXISTING-CONTACT (t=0) branch and
        //    clamping the vertex to a stationary edge for the REST of the drag (review #2),
        //    and it breaks the documented `constrainSlide` precondition "start is always
        //    outside", whose `pos = start` fallback then freezes the drag entirely (review #3).
        //
        // Dropping the piece costs nothing that `edges` does not already cover: a
        // deforming neighbour is only ever penetrated through an edge that does NOT
        // move, and those are exactly the edges still in `edges` (see the FR-28
        // regression that drags the shared vertex across the neighbour's far side).
        // The single invariant this restores: EVERY candidate polygon is STATIC
        // committed geometry, so `start` is outside all of them by the FR-28 invariant
        // the committed domain already satisfies.
        if (pieceReferencesMoving(ids, moving) || pieceHasEdgeAddSharedEdge(ids, edgeAddPair)) continue;
        for (const polygon of placed) candidates.push({ featureId: near.featureId, polygon });
      }
    }

    // Snap candidates: vertices of OTHER features **of the dragged feature's own kind**
    // (FR-30: 共有頂点を作れるのは面情報どうしと線情報どうしだけ。点情報はどの地物とも共有しない).
    // An area drag narrows to the terminals the bbox query selected; a line drag takes the
    // line vertices within the margin of the preview.
    //
    // **候補は掴んでいる点と同じ周回で返す**（増分 3 の手直し A3。バグ狩り #2）。
    // 近い／遠いの判定（`withinMargin`）は最短方向で見るので日付変更線の向こうの頂点も
    // 拾えるが、返す座標を **保存されている周回のまま**にすると、この座標を画面へ写して
    // 距離を測る `decideSnap` から見て **世界 1 周ぶん離れた点**になる（`worldToScreen` は
    // 折り返さない）。結果、継ぎ目の向こうの相手には吸着が一度も効かず、既存の頂点を
    // 動かして落としても **共有にならない**（ぴったり同じ座標のハンドルが 0 個になる）。
    // ここで掴んでいる点の周回へ寄せておけば、距離も、集合ドラッグで採用される確定位置も
    // 「見えているとおり」になる。共有の実体は頂点 id なので、周回を寄せても
    // どの頂点と共有するかは変わらない。
    const pushIfNear = (c: SnapCandidate): void => {
      if (!withinMargin(c.position, preview, margin)) return;
      snapCandidates.push({ vertexId: c.vertexId, position: alignedToBranch(c.position, preview) });
    };
    // **吸着先は、掴んでいる地物と同じ種類の地物の頂点だけ**（FR-30）。面なら面情報、線なら線情報。
    // 点情報は「そこにある 1 点」で、ほかの地物に連動して動くのは意味が通らないので、どの地物とも
    // 共有しない（掴んでいる側が点情報なら候補は無い）。持ち主が分からないときも候補を出さない。
    const snapKind =
      draggedFeature?.kind === FEATURE_KIND.Leaf || draggedFeature?.kind === FEATURE_KIND.Line
        ? draggedFeature.kind
        : null;
    // FR-32: 掴んだ頂点と同じ輪・線にある頂点へは吸着しない。付け替えると同じ頂点が 2 度並ぶ
    // （共有頂点なら隣の面の輪も見る。B100）。候補の持ち主は近い面なので、調べるのも近い面だけ。
    const ringMates = new Set<string>();
    const noteContainer = (ids: readonly VertexId[]): void => {
      if (session.draggedVertexId === undefined || !ids.includes(session.draggedVertexId)) return;
      for (const id of ids) ringMates.add(id);
    };
    for (const f of features) {
      if (f.kind === FEATURE_KIND.Line) noteContainer(f.vertexIds);
      else if (f.kind === FEATURE_KIND.Leaf && (f.id === draggedFeatureId || nearFeatureIds.has(f.id))) {
        for (const ring of f.shape.rings) noteContainer(ring.vertexIds);
      }
    }
    // 辺から足す頂点はまだ誰も引いていないので、足す先の輪・線がそのまま同じ入れ物になる。
    if (session.target.tool === EDIT_TOOL.EdgeAdd && draggedFeature !== undefined) {
      const addTo = session.target.ringId;
      if (draggedFeature.kind === FEATURE_KIND.Line) {
        for (const id of draggedFeature.vertexIds) ringMates.add(id);
      } else if (draggedFeature.kind === FEATURE_KIND.Leaf) {
        for (const id of draggedFeature.shape.rings.find((r) => r.id === addTo)?.vertexIds ?? []) {
          ringMates.add(id);
        }
      }
    }
    const pushSnapCandidates = (f: Feature): void => {
      for (const c of featureSnapCandidates(f, store)) {
        if (!ringMates.has(c.vertexId)) pushIfNear(c);
      }
    };
    if (snapKind !== null) {
      for (const f of features) {
        if (f.id === draggedFeatureId || f.kind !== snapKind) continue;
        // Area: only near terminals contribute vertices. Line: every vertex within the margin.
        if (f.kind === FEATURE_KIND.Leaf && !nearFeatureIds.has(f.id)) continue;
        pushSnapCandidates(f);
      }
    }

    // Hole / enclave containment for the dragged vertex (FR-89), when applicable.
    // `ringId` is only present on a vertex-move / edge-add target (not feature-move);
    // read it through the discriminant so the union stays type-safe.
    const ringId =
      'ringId' in session.target ? session.target.ringId : undefined;
    const draggedLeaf =
      draggedFeature !== undefined && draggedFeature.kind === FEATURE_KIND.Leaf
        ? draggedFeature
        : undefined;
    // ON THE GRID (HB4-2 review #1): the preview spliced into a parent ring must be the
    // SAME value `constrainSlide` will classify against it, and `constrainSlide` quantizes
    // its target first. Feeding the raw sub-grid preview here put the polygon's own vertex
    // up to 5e-8 off the point being tested, so the exact predicate answered Outside where
    // the truth is Boundary — and the containment pass, having correctly dropped the
    // incident parent edges, then found no crossing to slide along and pinned the vertex at
    // the press point for the whole gesture. 単一真実源: one grid, both ends of the compare.
    // LOW#3: quantize LAZILY (??=) — a point / line drag with no containment and no
    // companions never needs it, so the unconditional `quantizeCoordinate(preview)` widened
    // the throw surface (a non-finite preview) onto paths that do not use the grid value.
    let previewOnGridCache: WorldCoordinate | undefined;
    const previewOnGrid = (): WorldCoordinate =>
      (previewOnGridCache ??= quantizeCoordinate(preview));
    let movingPositionsCache: MovingPositions | undefined;
    const movingPositions = (): MovingPositions => {
      movingPositionsCache ??= movingPositionsFor(session, store, previewOnGrid());
      return movingPositionsCache;
    };

    // B173: all rings that will actually move with this vertex (shared by ID). Their own
    // parents need not be near the *target* of the drag; the local obstacle index cannot
    // answer this ownership question. Keep the grabbed ring first, then each distinct
    // parent, including a hole on the same feature when the grabbed ring is an outer ring.
    let byParent: Map<ParentGeometry, Map<number, ParentContainment>> | undefined;
    const containmentForOwner = ({ feature, parent }: ContainedRingOwner, ref: number): ParentContainment | undefined => {
      let cached = parentGeometry.get(feature);
      if (cached === undefined) { cached = new Map(); parentGeometry.set(feature, cached); }
      if (!cached.has(parent.id)) {
        const raw = ringCoordinates(parent, store);
        if (raw === undefined || raw.length < 3) cached.set(parent.id, undefined);
        else {
          // U05 supplies the closed continuous ring once per committed root/time.
          const continuous = unwrapRingClosed(raw);
          cached.set(parent.id, { raw, continuous, center: ringLonExtentCenter(continuous), otherTurns: new Map() });
        }
      }
      const geometry = cached.get(parent.id);
      if (geometry === undefined) return undefined;
      const turn = Math.round((anchorLonToRef(geometry.center, ref) - geometry.center) / LONGITUDE_PERIOD);
      byParent ??= new Map();
      let frame = byParent.get(geometry);
      if (frame === undefined) { frame = new Map(); byParent.set(geometry, frame); }
      let region = frame.get(turn);
      if (region === undefined) {
        // Preserve the raw coordinate representatives on the selected branch via U05.
        // At most two non-base turns survive between frames; never accumulate a history
        // of a cursor moving across many world replicas.
        let loop = turn === 0 ? geometry.continuous : geometry.otherTurns.get(turn);
        if (loop === undefined) {
          loop = unwrapRingAnchored(geometry.raw, ref);
          if (geometry.otherTurns.size >= 2) {
            const oldest = geometry.otherTurns.keys().next();
            if (!oldest.done) geometry.otherTurns.delete(oldest.value);
          }
          geometry.otherTurns.set(turn, loop);
        }
        region = containmentFor(feature, parent, loop, movingVertexIds, movingPositions(), edgeAddPair);
        frame.set(turn, region);
      }
      return region;
    };
    const combinedContainment = (owners: readonly ContainedRingOwner[], ref: number): ParentContainment | undefined => {
      if (owners.length === 0) return undefined;
      if (owners.length === 1) return containmentForOwner(owners[0]!, ref);
      const regions = new Set<ParentContainment>();
      for (const owner of owners) {
        const region = containmentForOwner(owner, ref);
        if (region !== undefined) regions.add(region);
      }
      const [first, ...additional] = regions;
      return first === undefined || additional.length === 0 ? first : { ...first, additional };
    };
    const noOwners: readonly ContainedRingOwner[] = [];
    const parentOwnersOf = (id: VertexId): readonly ContainedRingOwner[] => containedRings.get(id) ?? noOwners;
    let containment: ParentContainment | undefined;
    let checkSharedParentSnap = false;
    if (draggedLeaf !== undefined && session.draggedVertexId !== undefined) {
      // A reserved vertex does not belong to any committed ring yet. Only rings pulling
      // the EXACT shared edge will receive it at release (B71), not coincident geometry.
      let owners = edgeAddPair === undefined ? parentOwnersOf(session.draggedVertexId) :
        parentOwnersOf(edgeAddPair.startVertexId).filter(({ ring }) =>
          ring.vertexIds.some((id, i) => isEdgeAddSharedEdge(id, ring.vertexIds[(i + 1) % ring.vertexIds.length], edgeAddPair)),
        );
      const grabbed = owners.findIndex((owner) => owner.feature === draggedLeaf && owner.ring.id === ringId);
      const grabbedOwner = owners[grabbed];
      if (grabbed > 0) owners = [owners[grabbed]!, ...owners.slice(0, grabbed), ...owners.slice(grabbed + 1)];
      containment = combinedContainment(owners, session.start.lon);
      checkSharedParentSnap = containment !== undefined && (containment.additional !== undefined || grabbedOwner === undefined ||
        containment !== containmentForOwner(grabbedOwner, session.start.lon));
    }

    // N725-9: the COMPANION obstacle bundles (FR-80 × FR-28/FR-89). Built only for a
    // gesture that actually carries companions, so a single-vertex drag allocates nothing
    // and the adapter keeps taking the pre-N725-9 path (bit-identical behaviour).
    const companionIds = session.companionVertexIds;
    const primaryId = session.draggedVertexId;
    let movingSet: SlideSnapNeighbours['movingSet'];
    // 面に縛られない線・点の集合ドラッグは、一緒に引く頂点にも面の障害物を組まない（1-1）。
    if (!freeOfAreas && companionIds !== undefined && companionIds.size > 0 && primaryId !== undefined) {
      const primaryVertex = getVertex(store, primaryId);
      if (primaryVertex !== undefined) {
        const primaryFrom = primaryVertex.coordinate;
        // The GRAB OFFSET: the slide is judged from the PRESS point, the rigid vector is
        // measured from the committed position, and the two differ by up to the handle hit
        // radius. Measured on the shortest-wrapped longitude so a press on a ±360° wrap
        // replica does not report a 360° offset (R3).
        const pressOffset = rigidMoveDelta(primaryFrom, session.start);
        // How far the constrained position can travel from the press point this frame (see
        // {@link reachBox}). Measured on the same grid the constraint quantizes to.
        //
        // 必須2 (MED-3 whole-turn): the reach is the RAW (un-wrapped) start→preview distance,
        // NOT the shortest-wrapped gesture. `constrainSlide` has no longitude wrapping — on a
        // ±360° seam crossing it works the LONG way round (start 179.9° → target −179.9° is a
        // −359.8° motion to it), so the actual swept distance is the raw one. The wrapped
        // gesture collapses to a fraction of a degree there and undersized every companion
        // probe box, letting a companion sweep clear through an obstacle its box never saw.
        // The raw distance is exactly the projection bound |slid − start| ≤ |target − start|
        // the box relies on; it never UNDER-covers (raw ≥ wrapped always) and for a non-seam
        // drag raw == wrapped, so the common case is bit-identical.
        const gridPreview = previewOnGrid();
        const reach = Math.hypot(
          gridPreview.lon - session.start.lon,
          gridPreview.lat - session.start.lat,
        );

        const movers: { readonly id: string; readonly from: WorldCoordinate }[] = [];
        for (const id of companionIds) {
          const v = getVertex(store, id);
          if (v === undefined) continue; // unresolved companion: it commits nothing either.
          movers.push({ id: v.id as unknown as string, from: v.coordinate });
        }

        const boxOf = (from: WorldCoordinate): BBox =>
          reachBox(from, pressOffset.dLon, pressOffset.dLat, reach, REACH_BOX_PAD);
        const perVertexBoxes = movers.map((m) => boxOf(m.from));
        // The PRIMARY rides the same vector, so its swept box belongs in the union too
        // (phase 2b re-checks the shortened chord against the primary's own obstacles).
        const allBoxes = [...perVertexBoxes, boxOf(primaryFrom)];
        const union = unionBox(allBoxes);
        const sumArea = allBoxes.reduce((acc, b) => acc + boxArea(b), 0);
        const probeBoxes =
          union !== undefined && boxArea(union) <= UNION_AREA_SLACK * sumArea
            ? [union] // (A) constant number of searches
            : allBoxes; // (B) scattered selection: per-vertex probes, never a give-up

        // 索引の中身が、一緒に動く頂点のどれかの範囲にかかりうる周。下の探しと振り分けで使う。
        const setTurns =
          union === undefined ? [] : wholeTurnsOver(lonExtent.min, lonExtent.max, union.minX, union.maxX);

        // Materialise each near piece ONCE for the whole set (C).
        const pieces: NearPiece[] = [];
        if (entries.length > 0) {
          const seenTerminal = new Set<string>();
          for (const box of probeBoxes) {
            for (const dx of setTurns) {
              for (const hit of index.search(shiftBox(box, -dx))) {
                const near = hit.ref;
                if (near.featureId === draggedFeatureId) continue;
                if (seenTerminal.has(near.featureId)) continue;
                seenTerminal.add(near.featureId);
                const deformsNear = referencesAny(near.ownedVertexIds, movingVertexIds);
                const nearMoving = deformsNear ? movingVertexIds : NO_MOVING_VERTICES;
                for (let p = 0; p < near.polygons.length; p += 1) {
                  const polygon = near.polygons[p]!;
                  const ids = near.vertexIds[p];
                  pieces.push({
                    featureId: near.featureId,
                    bbox: near.pieceBoxes[p]!,
                    edges: polygonEdges(near.featureId, p, polygon, ids, nearMoving),
                    candidate: pieceReferencesMoving(ids, nearMoving)
                      ? undefined
                      : { featureId: near.featureId, polygon },
                  });
                }
              }
            }
          }
        }

        // Order the near pieces by latitude ONCE so each moving vertex scans a RANGE of
        // them instead of all of them. Latitude is the non-periodic axis (FR-05), so it is
        // the one that admits a total order; `maxPieceHeight` bounds how far BACK from a
        // box's own minY an overlapping piece can start, which makes that range contiguous.
        // Without this the assignment is moving-vertices × near-pieces, and a long thin
        // selection running alongside many neighbours (a coastline) hits exactly that
        // product — the frame cost measurably doubled at 500 × 400.
        pieces.sort((a, b) => a.bbox.minY - b.bbox.minY);
        let maxPieceHeight = 0;
        for (const piece of pieces) {
          const h = piece.bbox.maxY - piece.bbox.minY;
          if (h > maxPieceHeight) maxPieceHeight = h;
        }

        const containmentOf = (vertexId: string, ref: number): ParentContainment | undefined =>
          combinedContainment(parentOwnersOf(vertexId as VertexId), ref);

        const companions: MovingVertexConstraint[] = movers.map((mover, i) => {
          const box = perVertexBoxes[i]!;
          const cEdges: BoundaryEdge[] = [];
          const cCandidates: CandidateTerminal[] = [];
          const firstPiece = lowerBoundByMinY(pieces, box.minY - maxPieceHeight);
          for (let pi = firstPiece; pi < pieces.length; pi += 1) {
            const piece = pieces[pi]!;
            const pb = piece.bbox;
            if (pb.minY > box.maxY) break; // sorted by minY: nothing further can overlap.
            if (pb.maxY < box.minY) continue;
            // (D) SEAM: find the ±360° frame(s) in which this piece is near THIS vertex, and
            // hand the geometry over expressed in the vertex's own frame — `constrainSlide`
            // has no longitude wrapping of its own, so geometry 360° away would silently
            // never intersect anything. A piece wider than half the world can be near in two.
            //
            // A plain loop over the set's shared turn list (rather than {@link wholeTurnsOver} per
            // piece or the shared `bboxesIntersect` over shifted boxes) because this is THE inner
            // loop of the whole feature; allocating per iteration cost measurably more than the
            // comparisons themselves.
            for (const dx of setTurns) {
              if (box.minX > pb.maxX + dx || box.maxX < pb.minX + dx) continue;
              // 必須5 (MED-1): push edges in a LOOP, never `push(...piece.edges)`. A coastline /
              // dense piece can carry thousands of edges, and the spread both allocates an
              // arguments array per piece AND risks the call-argument cap; the loop keeps the
              // per-frame GC pressure flat (the dense-selection fixture's chief cost).
              if (dx === 0) {
                for (const e of piece.edges) cEdges.push(e);
                if (piece.candidate !== undefined) cCandidates.push(piece.candidate);
                continue;
              }
              for (const e of piece.edges) {
                cEdges.push({
                  featureId: e.featureId,
                  edgeKey: e.edgeKey,
                  a: translateCoordinate(e.a, dx),
                  b: translateCoordinate(e.b, dx),
                });
              }
              if (piece.candidate !== undefined) {
                cCandidates.push({
                  featureId: piece.candidate.featureId,
                  polygon: translatePolygon(piece.candidate.polygon, dx),
                });
              }
            }
          }
          const own = containmentOf(mover.id, mover.from.lon);
          return own === undefined
            ? { vertexId: mover.id, from: mover.from, edges: cEdges, candidates: cCandidates }
            : {
                vertexId: mover.id,
                from: mover.from,
                edges: cEdges,
                candidates: cCandidates,
                containment: own,
              };
        });

        if (companions.length > 0) movingSet = { primaryFrom, companions };
      }
    }

    return {
      edges,
      candidates,
      snapCandidates,
      ...(containment !== undefined ? { containment } : {}),
      ...(checkSharedParentSnap ? { checkSharedParentSnap: true as const } : {}),
      ...(movingSet !== undefined ? { movingSet } : {}),
    };
  };
}

/**
 * True iff `p` is within `margin` (world units, as a square — matching the query
 * rectangle) of `centre`, measuring LONGITUDE as the SHORTEST wrapped delta so the
 * ±180° seam is handled: a point at −179.5° is 1° from 179.5°, not 359° (R3 /
 * 単一真実源 5.29 — the bare lon difference wrongly excluded seam-adjacent snap
 * candidates). A zero margin keeps only an exactly-coincident point; the actual snap
 * proximity is decided in SCREEN space by decideSnap, so this is a conservative
 * pre-filter, never the snap rule.
 */
/** True iff any id in `moving` appears in `owned` (iterating the smaller set). */
function referencesAny(owned: ReadonlySet<string>, moving: MovingVertexIds): boolean {
  if (moving.size === 0 || owned.size === 0) return false;
  for (const id of moving) {
    if (owned.has(id)) return true;
  }
  return false;
}

/**
 * True iff ONE polygon piece (outer + its holes) references a vertex that moves this
 * frame — i.e. this piece DEFORMS and its outline therefore cannot serve as a static
 * point-in-polygon obstacle (HB4-2). Judged per PIECE, not per feature, so a
 * multi-polygon neighbour whose OTHER pieces stay put keeps guarding with those.
 */
function pieceReferencesMoving(
  polygonVertexIds: readonly (readonly VertexId[])[] | undefined,
  moving: MovingVertexIds,
): boolean {
  if (polygonVertexIds === undefined || moving.size === 0) return false;
  for (const ids of polygonVertexIds) {
    for (const id of ids) {
      if (moving.has(id)) return true;
    }
  }
  return false;
}

function withinMargin(p: WorldCoordinate, centre: WorldCoordinate, margin: number): boolean {
  return (
    Math.abs(shortestLonDeltaDeg(p.lon, centre.lon)) <= margin &&
    Math.abs(p.lat - centre.lat) <= margin
  );
}
