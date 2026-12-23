// UI layer (map): the ACTIVE-FEATURE edit-handles + live-drag PREVIEW render input
// (HB3-9 / HB3-4 / FR-87 / FR-88).
//
// WHY THIS FILE EXISTS (the missing render接続 — HB3-9 then HB3-4):
// `domain/editing/handles.computeHandles` resolves a selected feature's vertex /
// edge-midpoint handles in WORLD coordinates, but NOTHING in the render pipeline ever
// called it — the only consumer was its unit test (診断 HB3-9 / 教訓 5.7). This module
// is the ONE place that, given the live `(root, time, displayControl, activeFeature)`,
// resolves the active feature + its vertex store effective at the current time (the
// SAME single resolution the draw + hit-test share, 教訓 5.29) and runs `computeHandles`
// over it, then bridges the result into screen-fixed `HandlePrimitive`s via the render
// layer's `buildEditHandlePrimitives` (FR-17 applied at the render boundary).
//
// HB3-4 (ドラッグ中プレビュー欠落 = 確定後ジャンプ): a live drag NEVER mutates committed
// state during the gesture (教訓 5.22) — the moved geometry only exists in the transient
// {@link DragSession}. Before this, the handle layer (and the committed feature shape)
// kept drawing at the PRESS position for the whole drag, then the feature suddenly
// JUMPED to its new place on release. The fix: when a live session for the active
// feature is supplied, this module applies the session's preview to a TRANSIENT vertex
// store (via the SAME domain `move` helpers the release snapshot uses — single move-math
// source, 教訓 5.30) and draws (a) the handles AND (b) a preview OUTLINE of the moved
// geometry at the preview position, so the vertex / feature follows the cursor every
// frame and release does not jump.
//
// SINGLE TRUTH SOURCE (教訓 5.29): the feature object + vertex store come from
// `resolveDisplayFor` — the EXACT same resolution `committed-features` draws and the
// live hit-test grabs against — so a handle is positioned at the SAME world coordinate
// the renderer fills the feature's vertex at, and "drawn here ⇒ grab here" cannot drift.
//
// PER-FRAME (HB3-9 / 教訓 5.5): the composition root calls this on every composite while
// in 編集 mode with an active feature; the camera-independent handle world coords are
// memoised by resolveDisplayFor identity, and the screen-fixed projection happens in the
// renderer each frame, so the handles stay constant-size under zoom (FR-17).
//
// PURITY: builds a fresh array; inputs are never mutated.

import { computeHandles, EMPTY_HANDLES, type EditHandles } from '../../domain/editing/handles';
import {
  EDIT_TOOL,
  dragDelta,
  movingVertexIds,
  type DragSession,
} from '../../domain/editing/drag-session';
import { addVertexToLeafRing, addVertexToLine } from '../../domain/editing/edit-ops';
import { moveDraggedVertexSet, moveFeatureVertices, moveVertexSet } from '../../domain/editing/move';
import {
  FEATURE_KIND,
  type Feature,
  type LeafFeature,
} from '../../domain/feature';
import { createCoordinate } from '../../domain/coordinate';
import { unwrapLonSequence } from '../../domain/geo/longitude';
import { unwrapRingClosed } from '../../domain/geo/seam';
import { stringTupleKey, type FeatureId, type VertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import {
  FEATURE_HIGHLIGHT,
  classifyFeatureHighlights,
} from '../../domain/selection';
import { RING_KIND } from '../../domain/ring';
import type { TimePoint } from '../../domain/time/time-point';
import {
  createVertex,
  getVertex,
  setVertex,
  setVertices,
  type VertexStore,
} from '../../domain/vertex';

import type { DisplayControlInput } from '../../render/display-pipeline';
import { worldToScreen, wrapTurnsForLonSpan, type Camera, type Viewport } from '../../render';
import {
  buildEditHandlePrimitives,
  isRingedVertex,
  type EditHandleStyle,
  type HandleHighlightInput,
} from '../../render/edit-handles-layer';
import type {
  DrawPrimitive,
  LinePrimitive,
  PointPrimitive,
} from '../../render/map-renderer';

import { DEFAULT_FILTER_STATE, type FilterState } from '../discovery/index';

import { aggregateMoveAt, type LiveAggregateMove } from './aggregate-move';
import { resolveDisplayFor, type DisplayResolution } from './display-resolution-cache';
import { isFeatureVisibleUnderFilter } from './filtered-display';
import { sharedVertexIdsFor } from './shared-vertex-derivation';

/** The screen-fixed visual style of the live-drag PREVIEW outline (HB3-4 / FR-78). */
export interface EditPreviewStyle {
  /** Preview outline stroke color (a bright dashed-look accent over the base shape). */
  readonly stroke: string;
  /** Preview outline stroke width in CSS px (screen-fixed, FR-17). */
  readonly widthPx: number;
  /** Preview point-marker radius in CSS px (for a point feature, FR-17). */
  readonly pointRadiusPx: number;
  /** Preview point-marker fill color. */
  readonly pointFill: string;
}

/**
 * The default preview outline style (HB3-4): a bright accent stroke that reads over the
 * committed feature's fill, so the user sees the geometry follow the cursor during a
 * drag distinct from the static committed shape underneath.
 */
export const DEFAULT_EDIT_PREVIEW_STYLE: EditPreviewStyle = {
  stroke: '#ff8a00',
  widthPx: 2,
  pointRadiusPx: 5,
  pointFill: '#ff8a00',
};

/**
 * Apply the live {@link DragSession}'s preview to a TRANSIENT copy of `store`, returning
 * the previewed vertex store (the input is never mutated — 教訓 5.17 / 5.22). The move
 * MATH is the domain `move` helpers (the SAME single source the release snapshot uses,
 * 教訓 5.30): a vertex-move shifts the single dragged vertex to its final `preview`; a
 * feature-move shifts every vertex of the feature by the drag delta (FR-88). Returns the
 * store unchanged for a tool / feature that resolves nothing (片落とし禁止 — never a half
 * preview, 教訓 5.18).
 */
export function previewVertexStore(
  feature: Feature,
  store: VertexStore,
  session: DragSession,
): VertexStore {
  if (session.target.tool === EDIT_TOOL.VertexMove) {
    // FR-80: the primary AND its companions preview together, by the SAME vector the
    // release snapshot will commit (`moveDraggedVertexSet` is the one implementation —
    // 教訓 5.29/5.30), so a multi-vertex drag shows the whole selection following the
    // cursor instead of one vertex tearing away from the rest.
    const moved = moveDraggedVertexSet(
      session.target.vertexId,
      session.companionVertexIds,
      store,
      session.preview,
    );
    if (moved === undefined) return store;
    // ONE store copy for the WHOLE set (`setVertices`), not one per moved vertex: this
    // runs on EVERY pointermove frame against `verticesAt(root, time)` — the entire
    // project's vertices at that time (99,314 for derle) — so folding the per-vertex
    // `setVertex` here cost O(選択頂点数 × 全頂点数) map-entry copies per frame and blew
    // the 16.6ms budget for any sizeable FR-80 selection (FR-110's marker cap is applied
    // AFTER this, so it does not protect it).
    return setVertices(store, moved);
  }
  if (session.target.tool === EDIT_TOOL.FeatureMove) {
    const delta = dragDelta(session);
    return setVertices(
      store,
      moveFeatureVertices(feature, store, { dLon: delta.dLon, dLat: delta.dLat }),
    );
  }
  // EdgeAdd (FR-87): the new vertex is materialised on the edge at confirm time, but the
  // in-flight drag previews it at `session.preview` so a NEW vertex handle follows the
  // cursor between the edge's two endpoints (受け入れ基準1 / HB3-4). We insert the reserved
  // id (session.target.newVertexId) at the preview position into the TRANSIENT store; the
  // committed geometry is untouched (教訓 5.22). The vertex BODY alone is not enough — the
  // id must ALSO be spliced into the feature's id list, which is {@link previewFeature}'s
  // job (see the bug note there).
  return setVertex(store, createVertex(session.target.newVertexId, session.preview));
}

/**
 * The FEATURE RECORD to draw during a live drag: unchanged for a move, and — for an
 * EdgeAdd (FR-87) — the record with the reserved `newVertexId` SPLICED between the pressed
 * edge's endpoints. The input is never mutated (a fresh record, 教訓 5.17).
 *
 * WHY (敵対レビュー MEDIUM, 実バグ): {@link previewVertexStore} put the in-flight EdgeAdd
 * vertex into the transient VertexStore only, but both `computeHandles` and
 * {@link buildEditPreviewPrimitives} walk the FEATURE RECORD's id list — which did not
 * contain it. So during an edge-handle drag the new vertex had NO handle (and therefore no
 * FR-82 ドラッグ中リング) and the preview outline still traced the OLD edge: nothing
 * followed the cursor, exactly the「確定後ジャンプ」HB3-4 set out to remove, and the
 * comment claiming the handle was drawn was false.
 *
 * The structural insert delegates to the domain's SINGLE source for it — `addVertexToLine`
 * / `addVertexToLeafRing`, the very ops the release snapshot uses to rewrite the id list —
 * so the previewed topology is exactly the topology confirm will produce (教訓 5.30 単一の
 * 構造挿入規則, never re-derived here). A stale edge (endpoints no longer adjacent), a leaf
 * without the named ring, or a point (no edge at all) resolves to `undefined` → the record
 * is returned UNCHANGED rather than half-inserted (片落とし禁止, 教訓 5.18).
 */
export function previewFeature(feature: Feature, session: DragSession): Feature {
  if (session.target.tool !== EDIT_TOOL.EdgeAdd) return feature;
  const { startVertexId, endVertexId, newVertexId } = session.target;
  if (feature.kind === FEATURE_KIND.Line) {
    // 隣の線では辺の向きが逆のことがある（確定の配りは向きを問わない）。
    const result =
      addVertexToLine(feature, startVertexId, endVertexId, newVertexId) ??
      addVertexToLine(feature, endVertexId, startVertexId, newVertexId);
    return result !== undefined && result.kind === 'feature' ? result.feature : feature;
  }
  if (feature.kind !== FEATURE_KIND.Leaf) return feature;
  // B71: 確定では両端の辺を引いている全部の輪に同じ頂点が入る（押した地物の別の輪も、
  // 共有辺の隣の輪も）。下書きも同じく、両端を続けて引く輪全部へ差し込む。
  let current: LeafFeature = feature;
  for (const ring of feature.shape.rings) {
    const result =
      addVertexToLeafRing(current, ring.id, startVertexId, endVertexId, newVertexId) ??
      addVertexToLeafRing(current, ring.id, endVertexId, startVertexId, newVertexId);
    if (result !== undefined && result.kind === 'feature' && result.feature.kind === FEATURE_KIND.Leaf) {
      current = result.feature;
    }
  }
  return current;
}

// B71: 共有辺を引く隣の特定は、解決済み束の同一性でメモ化する（ドラッグ中は束が
// 変わらないので、毎フレーム全地物の輪を走査しない。sharedVertexIdsFor と同じ形）。
const edgeAddNeighbourCache = new WeakMap<DisplayResolution, Map<string, readonly Feature[]>>();

/**
 * 辺に頂点を足すドラッグで、押した地物以外に下書きが曲がる地物（両端の辺を引く輪・線を
 * 持つもの）の、下書きの点を差し込んだ記録。ハンドルは出さず輪郭だけ描くための材料。
 */
function edgeAddNeighbourFeatures(
  resolution: DisplayResolution,
  session: DragSession,
): readonly Feature[] {
  if (session.target.tool !== EDIT_TOOL.EdgeAdd) return [];
  const { featureId, startVertexId, endVertexId, newVertexId } = session.target;
  // id は任意の文字列を許すので、区切りでつなぐと別の組が同じ鍵になりうる（B308）。
  const key = stringTupleKey([String(featureId), String(startVertexId), String(endVertexId), String(newVertexId)]);
  let byKey = edgeAddNeighbourCache.get(resolution);
  if (byKey === undefined) {
    byKey = new Map();
    edgeAddNeighbourCache.set(resolution, byKey);
  }
  const cached = byKey.get(key);
  if (cached !== undefined) return cached;
  const out: Feature[] = [];
  for (const f of resolution.features) {
    if (f.id === featureId) continue;
    const previewed = previewFeature(f, session);
    if (previewed !== f) out.push(previewed);
  }
  byKey.set(key, out);
  return out;
}

/**
 * Build the live-drag PREVIEW outline primitives for `feature` against the previewed
 * `store` (HB3-4): a polyline per drawn ring (territory / hole) for a leaf, a polyline
 * for a line, a point marker for a point. These follow the cursor every frame so the
 * geometry visibly tracks the drag and release does not jump. Pure: a fresh array.
 */
export function buildEditPreviewPrimitives(
  feature: Feature,
  store: VertexStore,
  style: EditPreviewStyle = DEFAULT_EDIT_PREVIEW_STYLE,
): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  if (feature.kind === FEATURE_KIND.Point) {
    const v = getVertex(store, feature.vertexId);
    if (v !== undefined) {
      out.push({
        kind: 'point',
        at: { lon: v.coordinate.lon, lat: v.coordinate.lat },
        radiusPx: style.pointRadiusPx,
        fill: style.pointFill,
      } satisfies PointPrimitive);
    }
    return out;
  }
  for (const polyline of outlinePolylines(feature, store)) {
    out.push(linePrimitive(polyline, style.stroke, style.widthPx));
  }
  return out;
}

/**
 * The OUTLINE polylines of a feature in world coordinates: one per drawn ring for a leaf
 * (territory / hole, each CLOSED by repeating its first point), one for a line, none for a
 * point (a point has no outline) or an aggregate (no own shape, FR-35).
 *
 * SINGLE SOURCE (技術方針 R3 / 教訓 5.29): both the live-drag preview outline (HB3-4) and
 * the FR-82 頂点選択コンテキスト地物 outline trace the SAME polylines — they differ only in
 * STYLE (solid accent vs. dashed). Keeping one tracer is what makes the seam handling
 * below impossible to get right in one place and wrong in the other.
 *
 * Seam parity with the COMMITTED draw (FR-07 / HB-14): a line goes through U04's
 * `unwrapLonSequence` (the exact helper committed-features.ts uses) and a ring through
 * U05's `unwrapRingClosed` (the helper the area path's unwrapShape → alignMultiPolygon
 * funnels through), so a ±180-straddling feature traces the SHORT way round exactly like
 * its confirmed geometry, never a ~358° world-crossing span. Latitude is never wrapped.
 */
function outlinePolylines(
  feature: Feature,
  store: VertexStore,
): { lon: number; lat: number }[][] {
  const out: { lon: number; lat: number }[][] = [];
  switch (feature.kind) {
    case FEATURE_KIND.Line: {
      const points = resolveRing(feature.vertexIds, store);
      if (points.length >= 2) out.push(unwrapLonPoints(points));
      break;
    }
    case FEATURE_KIND.Leaf: {
      for (const ring of feature.shape.rings) {
        if (ring.kind !== RING_KIND.Territory && ring.kind !== RING_KIND.Hole) continue;
        const points = resolveRing(ring.vertexIds, store);
        if (points.length < 2) continue;
        const unwrapped = unwrapRingClosedPoints(points);
        out.push([...unwrapped, unwrapped[0]!]);
      }
      break;
    }
    default:
      // Point (no outline) / Aggregate (no own shape, FR-35) — nothing to trace.
      break;
  }
  return out;
}

/**
 * The screen-fixed style of the FR-82 頂点選択コンテキスト地物 outline (点線アウトライン).
 * All measurements are CSS px (FR-17): the dash rhythm is identical at every zoom.
 */
export interface ContextOutlineStyle {
  /** Outline stroke color. */
  readonly stroke: string;
  /** Outline stroke width in CSS px (screen-fixed, FR-17). */
  readonly widthPx: number;
  /** Dash pattern `[dash, gap, …]` in CSS px — what makes it a 点線 (FR-82). */
  readonly dashPx: readonly number[];
}

/**
 * The default FR-82 context outline: a CYAN dashed stroke. The hue is the same family the
 * selection uses at vertex scale (`DEFAULT_EDIT_HANDLE_STYLE.selectedRing.stroke`), so
 *「これは選択に関係する地物」reads consistently; the DASH is what separates it from the
 * ACTIVE feature's solid highlight (FR-82 lists the two as distinct states) and from the
 * ORANGE solid live-drag preview outline.
 */
export const DEFAULT_CONTEXT_OUTLINE_STYLE: ContextOutlineStyle = {
  stroke: '#00e5ff',
  widthPx: 2,
  dashPx: [6, 4],
};

/**
 * Build the FR-82「頂点選択コンテキスト地物は点線アウトライン」primitives for ONE feature:
 * a DASHED polyline per drawn ring (territory / hole) of a leaf, or along a line's
 * vertices. A point feature yields NOTHING — it has no outline to dash, and its selected
 * vertex already carries the FR-80/82 ring, so inventing a marker here would put a second,
 * different encoding of the same state on screen.
 *
 * Geometry comes from {@link outlinePolylines} — the SAME tracer the live-drag preview
 * uses — so the dashed outline sits exactly on the drawn shape (including across the ±180
 * seam) and can never drift from it. Pure: a fresh array; inputs are never mutated.
 */
export function buildContextOutlinePrimitives(
  feature: Feature,
  store: VertexStore,
  style: ContextOutlineStyle = DEFAULT_CONTEXT_OUTLINE_STYLE,
): DrawPrimitive[] {
  return outlinePolylines(feature, store).map((polyline) => ({
    ...linePrimitive(polyline, style.stroke, style.widthPx),
    dashPx: style.dashPx,
  }));
}

function resolveRing(
  vertexIds: readonly VertexId[],
  store: VertexStore,
): { lon: number; lat: number }[] {
  const out: { lon: number; lat: number }[] = [];
  for (const id of vertexIds) {
    const v = getVertex(store, id);
    if (v === undefined) continue;
    out.push({ lon: v.coordinate.lon, lat: v.coordinate.lat });
  }
  return out;
}

/**
 * Longitude-unwrap an OPEN sequence of preview points into a continuous run,
 * delegating to U04's single ±360° turn-counting source (`unwrapLonSequence`) — the
 * SAME helper the committed line path uses (unwrapLonSequence in
 * computeCommittedFeatures, committed-features.ts). Latitude is
 * copied verbatim (never wrapped). Pure: a fresh array.
 */
function unwrapLonPoints(
  points: readonly { lon: number; lat: number }[],
): { lon: number; lat: number }[] {
  const lons = unwrapLonSequence(points.map((p) => p.lon));
  return points.map((p, i) => ({ lon: lons[i]!, lat: p.lat }));
}

/**
 * Longitude-unwrap a CLOSED ring of preview points so it is continuous across the
 * implicit closing edge as well, delegating to U05's `unwrapRingClosed` — the SAME
 * helper the committed area path funnels through (resolve-display-shapes.unwrapShape
 * → alignMultiPolygon → unwrapRingClosed). Latitude is copied verbatim. Pure.
 */
function unwrapRingClosedPoints(
  points: readonly { lon: number; lat: number }[],
): { lon: number; lat: number }[] {
  const unwrapped = unwrapRingClosed(points.map((p) => createCoordinate(p.lon, p.lat)));
  return unwrapped.map((c) => ({ lon: c.lon, lat: c.lat }));
}

/**
 * A screen-fixed (FR-17) polyline primitive over already-unwrapped world points.
 *
 * OWNERSHIP: `points` is ADOPTED, not copied. Both call sites feed it a FRESH array built
 * by {@link outlinePolylines} this very frame (the unwrap helpers allocate new point
 * objects), so the extra `points.map(…)` copy this used to make was pure churn: for an
 * n-vertex feature it allocated a second n-object array on EVERY frame the selection
 * outline was drawn (敵対レビュー LOW — GC 圧のみ, no behaviour change). `LinePrimitive.points`
 * is `readonly` and the renderer only reads it, so adoption is safe — but a future caller
 * must NOT pass an array it keeps mutating.
 */
function linePrimitive(
  points: readonly { lon: number; lat: number }[],
  stroke: string,
  widthPx: number,
): LinePrimitive {
  return { kind: 'line', points, widthPx, stroke };
}

/**
 * The FR-80 / FR-82 selection input for the handle layer: which vertices of the active
 * feature are SELECTED, and (for a multi-vertex simultaneous move, FR-80) which are being
 * dragged. Both optional — omitting them draws the plain handles exactly as before.
 *
 * The caller supplies the U22 selection truth (`selection.vertexIds`, and the same set
 * again while `transient.phase === VertexDrag`); the single-vertex live-drag case is
 * derived HERE from the {@link DragSession} this module already owns, so the ring can
 * never disagree with the preview position it is drawn at (単一真実源).
 */
export interface HandleSelectionInput {
  /** Vertices in the U22 selection set (FR-80). */
  readonly selectedVertexIds?: ReadonlySet<VertexId>;
  /** Vertices moved by an in-flight multi-vertex drag (FR-80 同時移動 / FR-82). */
  readonly draggingVertexIds?: ReadonlySet<VertexId>;
  /**
   * FR-81 一owner: the feature the selection set belongs to (`selection.vertexOwner`).
   *
   * WHY IT IS REQUIRED FOR CORRECTNESS (敵対レビュー LOW, 実バグ): a vertex id is a key in
   * the GLOBAL VertexStore and FR-30 共有頂点 means several features cite the SAME id. The
   * store does not always drop the vertex selection when the active feature changes
   * (setActiveFeature keeps it when the new active feature IS the owner; other paths can
   * leave owner ≠ active), so selecting 地物 B's shared vertex and then activating the
   * neighbouring 地物 A used to paint a cyan ring on A's copy of that vertex — a selection
   * A does not have. The ring is applied ONLY to the owner's handles.
   *
   * Omitted / `null` = "no owner named" → the sets apply as given (the pure-render callers
   * and unit tests that pass ids for the one feature they drew stay unchanged).
   */
  readonly ownerFeatureId?: FeatureId | null;
}

const NO_HANDLE_SELECTION: HandleSelectionInput = {};
const NO_HIGHLIGHT: HandleHighlightInput = {};

/**
 * Resolve the FR-82 highlight input for ONE feature's handles: the caller's selection set
 * (only when it belongs to THIS feature — FR-81 一owner, see
 * {@link HandleSelectionInput.ownerFeatureId}), plus the vertex the LIVE session is
 * dragging right now.
 *
 * The session-derived part matters because the single-vertex edit drags (`VertexMove`,
 * and the `EdgeAdd` vertex being born under the cursor) do NOT go through the U22
 * selection set — the moved vertex only exists in the transient {@link DragSession}
 * (教訓 5.22). We read it from the session's OWN `draggedVertexId` — the single source
 * `beginDrag` already fixes for exactly this "which vertex is this gesture moving?"
 * question (snap / 共有化候補 use the same field) — rather than re-deriving it per tool
 * (二重実装禁止, 教訓 5.29). A `FeatureMove` drags no individual vertex (the whole shape
 * moves and already shows a preview outline), so it leaves the field undefined and
 * contributes nothing. Returns a fresh set only when there is something to add.
 */
function highlightFor(
  selection: HandleSelectionInput,
  live: DragSession | null,
  featureId: FeatureId,
): HandleHighlightInput {
  const owned =
    selection.ownerFeatureId == null || selection.ownerFeatureId === featureId;
  const base: HandleHighlightInput = owned
    ? {
        ...(selection.selectedVertexIds === undefined
          ? {}
          : { selectedVertexIds: selection.selectedVertexIds }),
        ...(selection.draggingVertexIds === undefined
          ? {}
          : { draggingVertexIds: selection.draggingVertexIds }),
      }
    : NO_HIGHLIGHT;
  if (live === null || live.draggedVertexId === undefined) return base;
  // FR-80: the ring goes on EVERY vertex this gesture is moving — the grabbed one plus
  // its companions — from `movingVertexIds`, the SAME union the slide/snap obstacle
  // filter and (via moveDraggedVertexSet) the preview positions are derived from. So an
  // orange ring appears on a vertex if and only if that vertex is actually in motion and
  // is actually drawn at its preview position (単一真実源, 教訓 5.29).
  const dragging = new Set<VertexId>(base.draggingVertexIds ?? []);
  for (const id of movingVertexIds(live)) dragging.add(id);
  return { ...base, draggingVertexIds: dragging };
}

// FR-30 shared-vertex derivation (共有頂点の視覚区別) is the SAME single-source set the
// FR-96 右クリック「共有解除」出し分け and the FR-33 共有解除本体 use, extracted to
// `shared-vertex-derivation.sharedVertexIdsFor` so the visual marker can never drift from
// the menu offering or the unshare target (教訓 5.29 二重実装禁止). See that module.

/**
 * Build the edit-handle (+ live-drag preview) draw primitives for the ACTIVE feature at
 * the current time (HB3-9 / HB3-4 / FR-87 / FR-88). Returns an EMPTY array when there is
 * no active feature, or the active feature does not exist at `time` (it ceased to exist /
 * was deleted) — in both cases nothing is editable, so no handle is drawn (受け入れ基準:
 * 非存在は描画指示に現れない, 教訓 5.18 absence-not-crash).
 *
 * When `session` is a LIVE drag of the active feature (HB3-4), the handles AND a preview
 * outline are computed against the previewed vertex positions, so the vertex / feature
 * follows the cursor every frame and release does not jump. The move math is the SAME
 * domain `move` helpers the release snapshot uses (単一の move 規則, 教訓 5.30). When
 * `session` is absent / for a different feature, the committed positions are drawn (the
 * static handle layer, HB3-9).
 *
 * The feature + its vertex store come from the SAME `resolveDisplayFor` bundle the
 * renderer / hit-test share, so the handles sit exactly on the drawn vertices (教訓
 * 5.29). The world→screen constant-size projection (FR-17) is the renderer's job.
 *
 * FR-110 表示上限 (vertexMarkerCap): the per-vertex edit handles are a PERFORMANCE
 * cost that scales with vertex count, so when a feature owns MORE than `cap`
 * vertices (or `cap === 0`) the handle path — vertex handles, edge handles AND
 * the live-drag preview outline — is suppressed WHOLESALE (a threshold, not a leading-N
 * slice), EXCEPT the SELECTED / DRAGGING vertices, which the cap contract explicitly
 * exempts (別経路 — see `domain/selection/visual.ts`) and which are bounded by the
 * selection size. This is the LIVE consumer of the setting (the domain classifier
 * `domain/selection/visual.ts` decides only the feature half — B2).
 * `cap === undefined` leaves handles unlimited; the caller supplies
 * `appSettings.vertexMarkerCap` (single source = U16). The default cap (2000) leaves
 * normal features unchanged and only guards pathologically large geometry. Feature-level
 * selection / move (feature-move) is a SEPARATE path and is unaffected by this gate.
 *
 * FR-80 / FR-82 選択頂点ハイライト: `selection` names the SELECTED (and multi-drag) vertices
 * so the corresponding handles are drawn with an outer highlight RING. Before this the
 * builder took no selection input at all, so selecting a vertex changed NOTHING on screen
 * (実機検証: 選択前後の接写が画素一致) — the classification existed in
 * `domain/selection/visual` but had no render consumer (教訓 5.7 ロジックはあるが UI から
 * 呼ばれない, the same shape of defect as HB3-9). The ring is a SEPARATE channel from the
 * fill so the FR-30 共有頂点 amber survives underneath (共有∧選択 が両方読める). The
 * single-vertex live-drag ring is derived from `session` here, so it always matches the
 * previewed handle position. `selection.ownerFeatureId` (FR-81) keeps the ring on the
 * OWNER's handles only, so a shared vertex selected on a neighbour never rings here.
 *
 * FR-82 頂点選択コンテキスト地物: when the selection's owner is NOT the active feature (the
 * U22 vertex branch does not promote it — and with no active feature at all this used to
 * draw nothing whatsoever), the owner is drawn with (a) a DASHED OUTLINE around its shape —
 * the「点線アウトライン」FR-82 names — and (b) its VERTEX handles, ringed on the selected
 * ones. Its edge handles are NOT drawn: FR-87 makes an edge midpoint grabbable only for the
 * active feature, so drawing one would break 描画==ヒット. The ACTIVE feature never gets the
 * dashed outline even when it also owns the vertex selection (合成規則: 選択スタイル優先 —
 * the two FR-82 feature states never stack on one feature).
 *
 * Pure over `(root, time, activeFeature, displayControl, session, style, previewStyle,
 * cap, filter, selection, contextOutlineStyle)`.
 */
export function buildActiveFeatureHandlePrimitives(
  root: DomainProject,
  time: TimePoint,
  activeFeature: FeatureId | null,
  displayControl: DisplayControlInput,
  session?: DragSession | null,
  style?: EditHandleStyle,
  previewStyle?: EditPreviewStyle,
  cap?: number,
  filter: FilterState = DEFAULT_FILTER_STATE,
  selection: HandleSelectionInput = NO_HANDLE_SELECTION,
  contextOutlineStyle: ContextOutlineStyle = DEFAULT_CONTEXT_OUTLINE_STYLE,
  view?: HandleView,
): DrawPrimitive[] {
  // FR-82 頂点選択コンテキスト地物 — the SECOND feature this layer may have to draw.
  //
  // WHY (敵対レビュー HIGH, 実バグ): U22's HIT_KIND.Vertex branch deliberately does NOT
  // promote the vertex's owner to activeFeature (FR-82 names「頂点選択コンテキスト地物」as a
  // state of its own, distinct from アクティブ地物), and the live hit-test hands back a
  // Vertex hit for EVERY drawn feature's vertices — not just the active one. So the very
  // first click of a session, straight onto a vertex, produced `activeFeature === null,
  // vertexOwner = A` … and this builder returned [] on the spot: the user's selection was
  // real, the store said so, and the screen showed absolutely nothing.
  //
  // We therefore also draw the OWNER of the vertex selection when it is not the active
  // feature — its VERTEX handles only. Edge handles are deliberately excluded: FR-87 makes
  // an edge midpoint grabbable ONLY for the active feature, so drawing one here would put
  // a handle on screen that cannot be grabbed (描画==ヒット を壊す). Vertex handles have no
  // such asymmetry — every drawn feature's vertices are grabbable — so they stay honest.
  //
  // WHICH feature that is, is NOT decided here: we ask `classifyFeatureHighlights`
  // (`domain/selection/visual.ts`, the ONE FR-82 feature classifier) and read the
  // feature it marks `Context`. Before this the builder re-derived「オーナーが active で
  // ないなら文脈地物」locally while the classifier held the same rule in the domain with no
  // consumer at all (教訓 5.7 / 二重実装禁止). Now the dashed outline, the context owner's
  // handles and the classification are one decision.
  const contextOwner = contextFeatureOf(activeFeature, selection);
  if (activeFeature === null && contextOwner === null) return [];

  const resolution = resolveDisplayFor(root, time, displayControl);
  const parts: FeatureHandleParts[] = [];
  if (activeFeature !== null) {
    parts.push(
      featureHandleParts(resolution, filter, activeFeature, {
        session,
        style,
        previewStyle,
        cap,
        selection,
        includeEdges: true,
        view,
      }),
    );
  }
  if (contextOwner !== null) {
    parts.push(
      featureHandleParts(resolution, filter, contextOwner, {
        // A live edit drag is owned by the ACTIVE feature's path; the context owner draws
        // its committed positions only (no preview outline, no drag ring from a session).
        session: null,
        style,
        previewStyle,
        cap,
        selection,
        includeEdges: false,
        view,
        // FR-82 本体: …and its shape is traced with the DASHED outline that names it as the
        // 頂点選択コンテキスト地物 (the active feature never gets one — see contextFeatureOf).
        contextOutline: contextOutlineStyle,
      }),
    );
  }

  // 描画順は FRAME 単位で決める (教訓 5.14) — 敵対レビュー MEDIUM（実バグ）.
  //
  // Every shape-tracing LINE (the FR-82 dashed context outline, the HB3-4 live-drag preview
  // outline) goes down FIRST, for ALL features, and only then every HANDLE. Laying each
  // feature's own outline under its own handles is NOT enough: the primitives were pushed
  // feature-by-feature, so the context owner B's dashed outline landed on top of the ACTIVE
  // feature A's whole handle set. That is not a rare frame — 「A がアクティブ・B の頂点を
  // 選択」 is exactly the FR-30 共有頂点 situation where A and B touch, so B's outline runs
  // along the shared boundary A's handles sit on and a 2px dashed stroke crosses the grab
  // targets. Grab targets must stay the topmost thing in this layer (描画==ヒットの可読性).
  const out: DrawPrimitive[] = [];
  for (const part of parts) out.push(...part.under);
  // B71: 共有辺の隣の輪郭も下書きで一緒に曲げる（輪郭だけ。ハンドルは出さないので
  // 描画==ヒットは保つ。フィルタで隠れた隣は描かない）。
  if (
    session != null &&
    session.target.tool === EDIT_TOOL.EdgeAdd &&
    activeFeature !== null &&
    session.target.featureId === activeFeature
  ) {
    for (const neighbour of edgeAddNeighbourFeatures(resolution, session)) {
      if (neighbour.id === contextOwner) continue;
      if (!isFeatureVisibleUnderFilter(resolution, filter, neighbour.id)) continue;
      out.push(
        ...buildEditPreviewPrimitives(
          neighbour,
          previewVertexStore(neighbour, resolution.vertices, session),
          previewStyle,
        ),
      );
    }
  }
  for (const part of parts) out.push(...part.handles);
  return out;
}

/**
 * 「動かす」の道具で地物を引いている間の下書きだけを描く（裁定 2026-11-01）。「動かす」は頂点の印を
 * 描かないので {@link buildActiveFeatureHandlePrimitives} を通らない。線で輪郭をなぞるだけなので、
 * 頂点の印の数を抑える上限（FR-110）は掛けない（理屈は {@link featureHandleParts} の注記と同じ）。
 * 引いていない・別の地物・隠れているときは空を返す。
 *
 * 集約地物を引いている間は、下位の末端地物の全部の輪郭と、動かない頂点の印を描く
 * （{@link aggregateMovePreviewPrimitives}）。
 */
export function buildFeatureMovePreviewPrimitives(
  root: DomainProject,
  time: TimePoint,
  activeFeature: FeatureId | null,
  displayControl: DisplayControlInput,
  session: DragSession | null,
  filter: FilterState = DEFAULT_FILTER_STATE,
  previewStyle?: EditPreviewStyle,
  fixedMarkerCap: number = Number.POSITIVE_INFINITY,
): DrawPrimitive[] {
  if (activeFeature === null || session === null) return [];
  if (session.target.tool !== EDIT_TOOL.FeatureMove) return [];
  if (session.target.featureId !== activeFeature) return [];
  const resolution = resolveDisplayFor(root, time, displayControl);
  if (!isFeatureVisibleUnderFilter(resolution, filter, activeFeature)) return [];
  const aggregate = aggregateMoveAt(root, time, activeFeature);
  if (aggregate !== undefined) {
    return aggregateMovePreviewPrimitives(aggregate, session, previewStyle, fixedMarkerCap);
  }
  const committed =
    resolution.areaFeaturesById.get(activeFeature) ??
    resolution.features.find((f) => f.id === activeFeature);
  if (committed === undefined) return [];
  return buildEditPreviewPrimitives(
    committed,
    previewVertexStore(committed, resolution.vertices, session),
    previewStyle,
  );
}

/** 集約地物を引いている間に、動かない頂点へ打つ印（下書きの輪郭と見分ける色）。 */
export const AGGREGATE_MOVE_FIXED_MARK = { radiusPx: 4, fill: '#d32f2f' } as const;

/**
 * 集約地物を引いている間の下書き。動く頂点は動いた先に、動かない頂点は元の場所に置いた輪郭を描くので、
 * 形の変わり方がそのまま見える。動かない頂点には印を打つ。印が上限を超えるときは印を省く（FR-110 と同じ
 * 理由で、輪郭は省かない）。頂点の表は計画が持つ小さな表で、全部の頂点を毎コマ写さない。
 */
function aggregateMovePreviewPrimitives(
  { plan, vertices }: LiveAggregateMove,
  session: DragSession,
  previewStyle: EditPreviewStyle | undefined,
  fixedMarkerCap: number,
): DrawPrimitive[] {
  const delta = dragDelta(session);
  const store = setVertices(vertices, moveVertexSet(plan.movingVertexIds, vertices, delta));
  const out: DrawPrimitive[] = [];
  for (const leaf of plan.leaves) out.push(...buildEditPreviewPrimitives(leaf, store, previewStyle));
  if (plan.fixedVertexIds.length <= fixedMarkerCap) {
    for (const id of plan.fixedVertexIds) {
      const body = getVertex(vertices, id);
      if (body === undefined) continue;
      out.push({
        kind: 'point',
        at: { lon: body.coordinate.lon, lat: body.coordinate.lat },
        ...AGGREGATE_MOVE_FIXED_MARK,
      } satisfies PointPrimitive);
    }
  }
  return out;
}

/**
 * The feature that must be drawn as the FR-82 頂点選択コンテキスト地物, or null.
 *
 * Delegates the decision to the domain classifier (`classifyFeatureHighlights`)
 * and picks the id it marks {@link FEATURE_HIGHLIGHT.Context}: an owner
 * with a NON-EMPTY selection that is NOT the active feature (an active feature reads as
 * Active only — 合成規則: 選択スタイル優先, never a dashed overlay on top of it). Keeping
 * the rule in the domain means the drawn outline and the classification cannot disagree
 * (教訓 5.29). Returns null when nothing classifies as Context.
 */
function contextFeatureOf(
  activeFeature: FeatureId | null,
  selection: HandleSelectionInput,
): FeatureId | null {
  const highlights = classifyFeatureHighlights({
    activeFeature,
    vertexOwner: selection.ownerFeatureId ?? null,
    vertexIds: selection.selectedVertexIds ?? EMPTY_VERTEX_IDS,
  });
  for (const [featureId, highlight] of highlights) {
    if (highlight === FEATURE_HIGHLIGHT.Context) return featureId;
  }
  return null;
}

const EMPTY_VERTEX_IDS: ReadonlySet<VertexId> = new Set<VertexId>();

/** Per-feature options for {@link featureHandleParts}. */
interface FeatureHandleOptions {
  readonly session: DragSession | null | undefined;
  readonly style: EditHandleStyle | undefined;
  readonly previewStyle: EditPreviewStyle | undefined;
  readonly cap: number | undefined;
  readonly selection: HandleSelectionInput;
  /** FR-87 edge (add-vertex) handles — active feature only (see the call sites). */
  readonly includeEdges: boolean;
  /**
   * FR-82 点線アウトライン: the style to trace this feature's shape with when it is the
   * 頂点選択コンテキスト地物. Undefined ⇒ no outline (the active feature's path), i.e. the
   * primitives are exactly what they were before (教訓 5.18: absence is a named default).
   */
  readonly contextOutline?: ContextOutlineStyle;
  /** FR-110 視野内カウント: the live camera view, when supplied (see {@link HandleView}). */
  readonly view: HandleView | undefined;
}

/**
 * The live camera view the FR-110 handle path filters against (視野内の頂点だけを描き、
 * cap も視野内の個数に掛ける). Supplied per composite by the composition root — the
 * SAME camera/viewport the frame composes with, so the filtered set and the drawn
 * frame can never disagree. Absent (legacy callers / tests) ⇒ no filtering and the
 * cap applies to the feature's TOTAL vertex count, exactly as before.
 */
export interface HandleView {
  readonly camera: Camera;
  readonly viewport: Viewport;
}

/**
 * Margin (CSS px) around the viewport within which a handle still counts as visible,
 * so a handle whose disc/ring straddles the screen edge pops in before its center
 * enters (radius + ring + stroke comfortably covered).
 */
const HANDLE_VIEW_MARGIN_PX = 32;

/**
 * Filter an {@link EditHandles} set to the handles visible in `view` (FR-110 視野内
 * カウント). A handle is kept when its world anchor projects into the viewport
 * (±margin) on ANY world-wrap replica turn (FR-07 無限横スクロール — the same
 * wrapTurnsForLonSpan the renderer's clip uses, so filter and draw agree at the seam).
 * RINGED (selected / dragging) vertices are kept REGARDLESS of visibility: their
 * always-styled contract (domain/selection/visual.ts) predates this filter and their
 * count is bounded by the selection size.
 */
function filterHandlesToView(
  handles: EditHandles,
  view: HandleView,
  highlight: HandleHighlightInput,
): EditHandles {
  const { camera, viewport } = view;
  // Candidate wrap turns for ANY longitude on screen (computed once, not per vertex).
  const turns = wrapTurnsForLonSpan(-180, 180, camera, viewport);
  const maxX = viewport.widthCss + HANDLE_VIEW_MARGIN_PX;
  const maxY = viewport.heightCss + HANDLE_VIEW_MARGIN_PX;
  const inView = (at: { readonly lon: number; readonly lat: number }): boolean => {
    for (const turn of turns) {
      const s = worldToScreen(
        { lon: at.lon + 360 * turn, lat: at.lat },
        camera,
        viewport,
      );
      if (
        s.x >= -HANDLE_VIEW_MARGIN_PX &&
        s.x <= maxX &&
        s.y >= -HANDLE_VIEW_MARGIN_PX &&
        s.y <= maxY
      ) {
        return true;
      }
    }
    return false;
  };
  return {
    vertices: handles.vertices.filter(
      (v) => isRingedVertex(v.vertexId, highlight) || inView(v.position),
    ),
    edges: handles.edges.filter((e) => inView(e.midpoint)),
  };
}

/**
 * ONE feature's contribution, split by DEPTH so the caller can interleave several features
 * correctly: `under` is the shape-tracing lines (FR-82 dashed context outline, HB3-4 live
 * preview outline) and `handles` is the grab targets. The caller emits every `under` before
 * any `handles` (see the 描画順 note in {@link buildActiveFeatureHandlePrimitives}) — the
 * split exists precisely because a per-feature ordering cannot express that.
 */
interface FeatureHandleParts {
  /** Shape-tracing lines — always drawn BENEATH every feature's handles. */
  readonly under: readonly DrawPrimitive[];
  /** Grab targets (vertex / edge handles) — always on top. */
  readonly handles: readonly DrawPrimitive[];
}

const NO_PARTS: FeatureHandleParts = { under: [], handles: [] };

/**
 * Build the handle (+ live-drag preview / FR-82 outline) primitives for ONE feature of the
 * resolved display bundle, split into {@link FeatureHandleParts}. Both halves are empty when
 * the feature is filter-hidden, not effective at the resolved time, or has nothing to draw
 * (教訓 5.18 absence-not-crash).
 */
function featureHandleParts(
  resolution: DisplayResolution,
  filter: FilterState,
  featureId: FeatureId,
  options: FeatureHandleOptions,
): FeatureHandleParts {
  // FR-113 (Codex F2, defense in depth): a feature the display filter HIDES draws no
  // handles — even if the selection-heal has not yet run, 描画==ヒットで hidden 地物には
  // ハンドルが出ない (不変条件). Inert filter ⇒ always visible ⇒ unchanged (zero overhead).
  if (!isFeatureVisibleUnderFilter(resolution, filter, featureId)) return NO_PARTS;
  const { features, areaFeaturesById, vertices } = resolution;
  // The feature among those effective at `time`. Points / lines are in `features`;
  // leaves / aggregates are additionally indexed in `areaFeaturesById` (the by-id lookup
  // the draw path already built — reuse it, no second O(n) scan).
  const committed =
    areaFeaturesById.get(featureId) ?? features.find((f) => f.id === featureId);
  if (committed === undefined) return NO_PARTS;

  // HB3-4: a live drag of THIS feature previews its moved geometry. The session is only
  // applied when it targets this feature, so a stale session for another feature can never
  // bleed in (教訓 5.6). The preview store + record feed BOTH the handles (so grab targets
  // follow) and the outline (so the shape follows).
  const { session } = options;
  const live = session != null && session.target.featureId === featureId ? session : null;
  const previewStore =
    live === null ? vertices : previewVertexStore(committed, vertices, live);
  // FR-87: an EdgeAdd drag also changes the RECORD (the reserved new id is spliced into
  // the id list) — without it neither the handle nor the outline can show the new vertex.
  const feature = live === null ? committed : previewFeature(committed, live);

  // `computeHandles` returns EMPTY_HANDLES for an aggregate (no own shape, FR-35); a
  // leaf / point / line yields its real handles. Either way we bridge through the SAME
  // render builder so an aggregate feature simply draws no handles.
  const all = computeHandles(feature, previewStore);
  const highlight = highlightFor(options.selection, live, featureId);
  const unfiltered: EditHandles = options.includeEdges
    ? all
    : { vertices: all.vertices, edges: [] };
  // FR-110 視野内カウント: when the composition root supplies the live view, only the
  // handles visible in the viewport (±margin) are built AND counted against the cap —
  // so a huge feature (デカい国ほど重要) becomes editable simply by zooming in: the
  // visible vertex count drops under the cap even though the feature owns tens of
  // thousands. Off-screen vertices still pay one project-and-test each (数十 ns/頂点,
  // arithmetic only), but the O(visible) primitive build + draw is what the cap guards.
  // Without a view (legacy callers / tests) nothing changes: cap on the total count.
  const handles: EditHandles =
    options.view === undefined
      ? unfiltered
      : filterHandlesToView(unfiltered, options.view, highlight);

  // FR-110 表示上限 (vertexMarkerCap) — the perf gate. When the feature owns MORE vertices
  // than `cap` (count = one vertex handle per vertex), the FR-79 style「全頂点ぶんのハンドル」
  // are suppressed WHOLESALE together with the edge handles and the live-drag preview
  // outline (a threshold, never a leading-N slice). `cap === 0` therefore suppresses them
  // all; `cap === undefined` leaves it unlimited.
  //
  // EXEMPTION (敵対レビュー MEDIUM, 実バグ): the SELECTED / DRAGGING vertices survive. The
  // cap's contract is that it gates ONLY
  // the FR-79 全頂点マーカー and that「選択済み頂点とドラッグ中頂点は別経路なので cap に
  // 関係なく常にスタイルされる」. Dropping them here contradicted that and made a huge
  // feature's edit invisible: you could still grab and drag a vertex (the hit-test is not
  // capped) with zero feedback. The survivors are bounded by the selection size, so the
  // perf guard the cap exists for is intact.
  // FR-82 点線アウトライン — an `under` primitive: the caller draws every feature's `under`
  // beneath every feature's handles (教訓 5.14 描画順, now decided per FRAME — see
  // {@link buildActiveFeatureHandlePrimitives}).
  //
  // FR-113 dim は編集アフォーダンスに掛けない (敵対レビュー MEDIUM への裁定): a filter-dimmed
  // feature draws its BODY at `verdict.opacity` (committed-features.ts bakes it into the
  // colour), but this outline — like every handle, ring and 共有頂点 fill in this layer —
  // stays at full strength. FR-113's grab-ability母集合 is `verdict.visible`, NOT opacity
  // (filtered-display.isFeatureVisibleUnderFilter), so a dimmed feature's vertices are
  // fully grabbable; fading the ONE mark that says WHICH feature you are grabbing to 0.25
  // would restore the「どの地物を掴んでいるのか分からない」invisibility that 86948d7 and the
  // FR-110 cap exemption below exist to end. Locked by a test.
  //
  // It is also NOT subject to the FR-110 cap below: the cap guards work that scales with
  // VERTEX COUNT (one handle primitive per vertex), whereas this is ONE polyline per ring —
  // the same order of path work the committed shape already pays for the very same feature
  // every frame.
  const under: DrawPrimitive[] =
    options.contextOutline === undefined
      ? []
      : buildContextOutlinePrimitives(feature, previewStore, options.contextOutline);

  // FR-110 の cap は「表示上限」— view があるときは視野内に入る頂点ハンドル数に掛ける
  // (ズームインすれば視野内個数が cap を下回り、巨大地物も編集できる)。view が無い
  // 従来経路では全頂点数に掛かる (挙動不変)。
  if (options.cap !== undefined && handles.vertices.length > options.cap) {
    const ringed = unfiltered.vertices.filter((v) =>
      isRingedVertex(v.vertexId, highlight),
    );
    if (ringed.length === 0) return { under, handles: [] };
    return {
      under,
      handles: buildEditHandlePrimitives(
        { vertices: ringed, edges: [] },
        options.style,
        sharedVertexIdsFor(resolution),
        highlight,
      ),
    };
  }

  const hasHandles =
    handles !== EMPTY_HANDLES &&
    (handles.vertices.length > 0 || handles.edges.length > 0);
  if (!hasHandles && live === null) return { under, handles: [] };

  // The live-drag preview outline is a shape tracer too, so it joins `under` — the grab
  // targets stay on top of EVERY outline in the frame, not just this feature's.
  if (live !== null) {
    under.push(...buildEditPreviewPrimitives(feature, previewStore, options.previewStyle));
  }
  const out: DrawPrimitive[] = [];
  if (hasHandles) {
    // FR-30: pass the SHARED vertex id set so a vertex cited by ≥2 shape references
    // (this feature + a neighbour, or two rings of this leaf) draws in the distinct
    // sharedVertexFill. Derived from the SAME resolved bundle (memoized by identity),
    // so the visual matches the linked-move behaviour exactly (単一真実源).
    // FR-80/82: …and the selection / live-drag highlight as an ORTHOGONAL ring channel,
    // so a vertex that is shared AND selected reads as both.
    out.push(
      ...buildEditHandlePrimitives(
        handles,
        options.style,
        sharedVertexIdsFor(resolution),
        highlight,
      ),
    );
  }
  return { under, handles: out };
}

/**
 * 増分 8A（V9 / 設計書 §H.5「次の一手をボタンにする」）: **いま選んでいる地物の頂点の印が
 * 上限のせいで出ていないか**。出ていなければ「視野内で数えた頂点の数」と上限を返し、
 * 出ている（または上限が掛からない・地物が無い・隠れている）なら null。
 *
 * 数え方は {@link featureHandleParts} の上限の判定と **同じ入力・同じ順**である ――
 * 表示の絞り込みで隠れていれば数えない → `computeHandles` → 視野内へ絞る（選択中の頂点は
 * 視野の外でも残す）→ 上限と比べる。「理由を出しているのに印が出ている／印が無いのに理由が
 * 出ない」の食い違いは `active-feature-handles.cap-status.test.ts` が描画の結果と突き合わせて
 * 見る（教訓 5.29）。ドラッグ中のプレビューは見ない（上限の判定はドラッグで変わらない）。
 */
export function activeFeatureHandleCapStatus(
  root: DomainProject,
  time: TimePoint,
  activeFeature: FeatureId | null,
  displayControl: DisplayControlInput,
  cap: number | undefined,
  filter: FilterState,
  selection: HandleSelectionInput,
  view: HandleView,
): { readonly counted: number; readonly cap: number } | null {
  if (activeFeature === null || cap === undefined) return null;
  const resolution = resolveDisplayFor(root, time, displayControl);
  if (!isFeatureVisibleUnderFilter(resolution, filter, activeFeature)) return null;
  const feature =
    resolution.areaFeaturesById.get(activeFeature) ??
    resolution.features.find((f) => f.id === activeFeature);
  if (feature === undefined) return null;
  const all = computeHandles(feature, resolution.vertices);
  const highlight = highlightFor(selection, null, activeFeature);
  const counted = filterHandlesToView(all, view, highlight).vertices.length;
  return counted > cap ? { counted, cap } : null;
}
