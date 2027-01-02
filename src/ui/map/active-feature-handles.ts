// 選んでいる地物の編集の印（頂点と辺のハンドル）と、ドラッグ中の形を描く。
//
// - 地物と頂点は `resolveDisplayFor` から取る。描画や当たり判定と同じなので、
//   見えている位置とつかめる位置がずれない。
// - ドラッグ中も記録は変えない。動いている形は {@link DragSession} から、確定と同じ計算で作る。
// - 描画のたびに呼ばれる。印の大きさは、描画側が画面で一定にする。

import { computeHandles, EMPTY_HANDLES, type EditHandles } from '../../domain/editing/handles';
import {
  EDIT_TOOL,
  dragDelta,
  movingVertexIds,
  type DragSession,
} from '../../domain/editing/drag-session';
import { alignedPreview } from '../../domain/editing/align-pole-corners';
import { ringEdgeWay, splitLongEdgesAroundAdded } from '../../domain/editing/edge-way';
import { addVertexToLine } from '../../domain/editing/edit-ops';
import { moveDraggedVertexSet, moveFeatureVertices, moveVertexSet } from '../../domain/editing/move';
import { insertSeamsIntoFeature, type CollinearEdge } from '../../domain/editing/shape-neutral-vertex';
import {
  FEATURE_KIND,
  type Feature,
} from '../../domain/feature';
import { createCoordinate } from '../../domain/coordinate';
import { unwrapLonSequence } from '../../domain/geo/longitude';
import { samePointKey, unwrapRingClosed } from '../../domain/geo/seam';
import { asVertexId, stringTupleKey, type FeatureId, type VertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import {
  FEATURE_HIGHLIGHT,
  classifyFeatureHighlights,
} from '../../domain/selection';
import { isWholeWorldOutline, RING_KIND, type Ring } from '../../domain/ring';
import type { TimePoint } from '../../domain/time/time-point';
import {
  createVertex,
  getVertex,
  setVertex,
  setVertices,
  type VertexStore,
} from '../../domain/vertex';
import { circlingCoast, circlingRing, isReadableRing } from '../../domain/world-ring/world-ring';

import { pointIconOf, pointSizeOf, DEFAULT_POINT_ICON, DEFAULT_POINT_SIZE } from '../../domain/point-appearance';
import { pointMarkerRadiusPx } from '../../render/point-marker';
import type { DisplayControlInput } from '../../render/display-pipeline';
import { worldToScreen, wrapTurnsForLonSpan, type Camera, type Viewport } from '../../render';
import {
  buildEditHandlePrimitives,
  DEFAULT_EDIT_HANDLE_STYLE,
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

/** ドラッグ中の輪郭の見た目。大きさは画面で一定。 */
export interface EditPreviewStyle {
  /** プレビュー輪郭の線の色。元の形状の上で目立つ、明るいアクセント色とする。 */
  readonly stroke: string;
  /** プレビュー輪郭の線幅（CSS px、画面固定）。 */
  readonly widthPx: number;
  /** プレビューの点マーカーの半径（点情報用、CSS px）。 */
  readonly pointRadiusPx: number;
  /** プレビューの点マーカーの塗り色。 */
  readonly pointFill: string;
}

/** 既定のプレビュー輪郭スタイル。下にある確定済みの形と見分けられる、明るい色の線にする。 */
export const DEFAULT_EDIT_PREVIEW_STYLE: EditPreviewStyle = {
  stroke: '#ff8a00',
  widthPx: 2,
  pointRadiusPx: 5,
  pointFill: '#ff8a00',
};

/**
 * ドラッグ中の頂点の表。確定と同じ `move` で動かす。`store` は変えない。計算できなければ、
 * `store` をそのまま返す。
 */
export function previewVertexStore(
  feature: Feature,
  store: VertexStore,
  session: DragSession,
): VertexStore {
  if (session.target.tool === EDIT_TOOL.VertexMove) {
    // 一緒に動く頂点も、同じ量だけ動かす。
    const moved = moveDraggedVertexSet(
      session.target.vertexId,
      session.companionVertexIds,
      store,
      session.preview,
    );
    if (moved === undefined) return store;
    // 頂点を 1 つずつ書き込まない。書くたびに全頂点の表をコピーするので、頂点の多い地図では、
    // カーソルの動きに間に合わない。
    return setVertices(store, moved);
  }
  if (session.target.tool === EDIT_TOOL.FeatureMove) {
    const delta = dragDelta(session);
    return setVertices(
      store,
      moveFeatureVertices(feature, store, { dLon: delta.dLon, dLat: delta.dLat }),
    );
  }
  // 辺に頂点を足すときは、予約した id の頂点を、カーソルの位置に置く。輪へ入れるのは
  // {@link previewFeature}。
  return setVertex(store, createVertex(session.target.newVertexId, session.preview));
}

/**
 * ドラッグ中に描く地物。辺に頂点を足すときは、予約した `newVertexId` を、押した辺の両端の間に
 * 入れたもの。頂点の表に足すだけでは、描かれない。
 *
 * 入れ方は確定と同じ関数を使う。入れる辺が無ければ、地物をそのまま返す。世界を一周する
 * 2 点の輪は、同じ両端の辺を 2 本持つので、押した辺の進み方（`pressed`）も合わせる。
 */
function previewFeature(
  feature: Feature,
  session: DragSession,
  vertices: VertexStore,
  pressed: PressedEdge | undefined,
): Feature {
  if (session.target.tool !== EDIT_TOOL.EdgeAdd) return feature;
  const { startVertexId, endVertexId, newVertexId } = session.target;
  if (feature.kind === FEATURE_KIND.Line) {
    // 隣の線では辺の向きが逆になることがある。確定処理は辺の向きを問わない。
    const result =
      addVertexToLine(feature, startVertexId, endVertexId, newVertexId) ??
      addVertexToLine(feature, endVertexId, startVertexId, newVertexId);
    return result !== undefined && result.kind === 'feature' ? result.feature : feature;
  }
  if (pressed === undefined) return feature;
  // 両端を結ぶ辺を持つすべてのリングに、同じ頂点を入れる。確定も同じである。
  const added = createVertex(newVertexId, session.preview);
  const seams = [{ vertex: added, coordinate: added.coordinate }];
  return insertSeamsIntoFeature(feature, pressed.edge, new Set([newVertexId]), seams, vertices, { areasOnly: true });
}

/** EdgeAdd で押した辺と、それを世界を一周する輪が持つか。 */
interface PressedEdge {
  readonly edge: CollinearEdge;
  readonly circling: boolean;
}

function pressedEdgeOf(feature: Feature, session: DragSession, vertices: VertexStore): PressedEdge | undefined {
  if (session.target.tool !== EDIT_TOOL.EdgeAdd || feature.kind !== FEATURE_KIND.Leaf) return undefined;
  const { startVertexId, endVertexId, ringId } = session.target;
  const ring = feature.shape.rings.find((r) => r.id === ringId);
  const way = ring === undefined ? undefined : ringEdgeWay(ring, startVertexId, endVertexId, vertices);
  return {
    edge: { a: new Set([startVertexId]), b: new Set([endVertexId]), way },
    circling: ring?.circlingSide !== undefined,
  };
}

/**
 * 辺に頂点を追加するドラッグ中の形状に、確定時に追加される点（経度の差が 180 度以上の辺を分ける点）
 * を足す。id は、この描画の中だけで使う。
 */
function withPreviewSplits(
  feature: Feature,
  vertices: VertexStore,
  session: DragSession,
  pressed: PressedEdge | undefined,
): { readonly feature: Feature; readonly vertices: VertexStore } {
  if (pressed === undefined || session.draggedVertexId === undefined) return { feature, vertices };
  const added = session.draggedVertexId;
  const split = splitLongEdgesAroundAdded(feature, vertices, pressed.edge, added, pressed.circling, (point) =>
    asVertexId(stringTupleKey([String(added), samePointKey(point)])));
  return split.vertices.length === 0
    ? { feature, vertices }
    : { feature: split.feature, vertices: setVertices(vertices, split.vertices) };
}

/**
 * ドラッグ中に描く形状。頂点を動かした後、確定時に加わる変更（長い辺を分ける・極に触れる
 * 頂点をそろえる）も適用する。`drawn` は頂点を足した後の地物、`vertices` は動かす前の頂点の表。
 */
function draggedShape(
  drawn: Feature,
  vertices: VertexStore,
  session: DragSession,
  pressed: PressedEdge | undefined,
): { readonly feature: Feature; readonly vertices: VertexStore } {
  const split = withPreviewSplits(drawn, previewVertexStore(drawn, vertices, session), session, pressed);
  return alignedPreview(split.feature, split.vertices, vertices);
}

function committedFeature(resolution: DisplayResolution, id: FeatureId): Feature | undefined {
  return resolution.areaFeaturesById.get(id) ?? resolution.features.find((f) => f.id === id);
}

// 辺を共有する隣の地物は、ドラッグ中は変わらないので、1 度だけ探す。
const edgeAddNeighbourCache = new WeakMap<DisplayResolution, Map<string, readonly Feature[]>>();

/** 辺に頂点を足すとき、一緒に形が変わる隣の地物に、足している頂点を入れたもの。輪郭だけを描く。 */
function edgeAddNeighbourFeatures(
  resolution: DisplayResolution,
  session: DragSession,
  pressed: PressedEdge | undefined,
): readonly Feature[] {
  if (session.target.tool !== EDIT_TOOL.EdgeAdd) return [];
  const { featureId, startVertexId, endVertexId, newVertexId } = session.target;
  // id は任意の文字列を許すので、区切り文字でつなぐと別の組が同じキーになりうる。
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
    const previewed = previewFeature(f, session, resolution.vertices, pressed);
    if (previewed !== f) out.push(previewed);
  }
  byKey.set(key, out);
  return out;
}

/** `feature` の、ドラッグ中の輪郭。面情報は輪ごとの折れ線、線情報は折れ線、点情報は点の印。 */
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
        radiusPx: pointMarkerRadiusPx(feature.pointSize, style.pointRadiusPx),
        ...(pointIconOf(feature) === DEFAULT_POINT_ICON && pointSizeOf(feature) === DEFAULT_POINT_SIZE
          ? {} : { icon: pointIconOf(feature) }),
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
 * 地物の輪郭の折れ線（世界の座標）。面情報は輪ごとに閉じた折れ線、線情報は 1 本。点情報と、
 * 形を持たない集約地物は空。
 *
 * ドラッグ中の輪郭と、点線の輪郭に使う。日付変更線では、描画と同じ関数で、短いほうを通る。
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
        // 世界の全部を囲む外周には、引く線が無い。
        if (isWholeWorldOutline(ring)) continue;
        const points = resolveRing(ring.vertexIds, store);
        const around = circlingOutline(ring, points);
        if (around !== undefined) {
          out.push(around);
          continue;
        }
        if (points.length < 2) continue;
        const unwrapped = unwrapRingClosedPoints(points);
        out.push([...unwrapped, unwrapped[0]!]);
      }
      break;
    }
    default:
      // 点情報（輪郭なし）および集約地物（独自形状なし）では輪郭を生成しない。
      break;
  }
  return out;
}

/**
 * 世界を一周する輪の輪郭。始点の 360 度先で終わり、始点へ戻る線は引かない。通常の輪と、ドラッグの
 * 途中で一周しなくなった輪は undefined を返す。
 */
function circlingOutline(
  ring: Ring,
  points: readonly { lon: number; lat: number }[],
): { lon: number; lat: number }[] | undefined {
  if (ring.circlingSide === undefined) return undefined;
  const circling = circlingRing(points.map((p) => createCoordinate(p.lon, p.lat)), ring.circlingSide);
  return isReadableRing(circling) ? circlingCoast(circling, { first: 0, last: 0 }) : undefined;
}

/** 選んだ頂点を持つ地物の、点線の輪郭の見た目。大きさは CSS px で、画面で一定。 */
export interface ContextOutlineStyle {
  /** 輪郭の線の色。 */
  readonly stroke: string;
  /** 輪郭の線幅（CSS px、画面固定）。 */
  readonly widthPx: number;
  /** 点線のパターン `[線の長さ, 空白の長さ, …]`（CSS px）。 */
  readonly dashPx: readonly number[];
}

/**
 * 既定の点線の輪郭。色は、選んだ頂点の印（`DEFAULT_EDIT_HANDLE_STYLE.selectedRing.stroke`）と
 * 同じ系統にする。
 */
export const DEFAULT_CONTEXT_OUTLINE_STYLE: ContextOutlineStyle = {
  stroke: '#00e5ff',
  widthPx: 2,
  dashPx: [6, 4],
};

/** 選んだ頂点を持つ地物の、点線の輪郭。点情報には輪郭が無いので、何も返さない。 */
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

/** 開いた点の列の経度を、連続した値に直す。線の描画と同じ `unwrapLonSequence` を使う。 */
function unwrapLonPoints(
  points: readonly { lon: number; lat: number }[],
): { lon: number; lat: number }[] {
  const lons = unwrapLonSequence(points.map((p) => p.lon));
  return points.map((p, i) => ({ lon: lons[i]!, lat: p.lat }));
}

/** 閉じた輪の経度を、連続した値に直す。面の描画と同じ `unwrapRingClosed` を使う。 */
function unwrapRingClosedPoints(
  points: readonly { lon: number; lat: number }[],
): { lon: number; lat: number }[] {
  const unwrapped = unwrapRingClosed(points.map((p) => createCoordinate(p.lon, p.lat)));
  return unwrapped.map((c) => ({ lon: c.lon, lat: c.lat }));
}

/**
 * 点の列から、画面で太さが一定の折れ線を作る。`points` はコピーせずに保持するので、後から変わる
 * 配列を渡さないこと。
 */
function linePrimitive(
  points: readonly { lon: number; lat: number }[],
  stroke: string,
  widthPx: number,
): LinePrimitive {
  return { kind: 'line', points, widthPx, stroke };
}

/**
 * ハンドルに付ける選択情報。省略すると、強調しない。1 つの頂点のドラッグは {@link DragSession} から
 * 読むので、ここには入れない。
 */
export interface HandleSelectionInput {
  /** 選んでいる頂点。 */
  readonly selectedVertexIds?: ReadonlySet<VertexId>;
  /** 進行中の複数頂点ドラッグで移動している頂点。 */
  readonly draggingVertexIds?: ReadonlySet<VertexId>;
  /**
   * 選んだ頂点を持つ地物（`selection.vertexOwner`）。印は、この地物のハンドルにだけ付ける。
   * 共有頂点は複数の地物が持つので、絞らないと、隣の地物にも印が出る。
   *
   * 省略か `null` なら、渡された頂点をそのまま使う。
   */
  readonly ownerFeatureId?: FeatureId | null;
}

const NO_HANDLE_SELECTION: HandleSelectionInput = {};
const NO_HIGHLIGHT: HandleHighlightInput = {};

/**
 * 1 つの地物のハンドルに付ける強調。選んだ頂点と、ドラッグで動く頂点を合わせる。1 つの頂点の
 * 移動と、辺に足す頂点は、選択に入らず {@link DragSession} にだけある。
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
  // つかんだ頂点と、一緒に動く頂点に印を付ける。
  const dragging = new Set<VertexId>(base.draggingVertexIds ?? []);
  for (const id of movingVertexIds(live)) dragging.add(id);
  return { ...base, draggingVertexIds: dragging };
}

/**
 * 選んでいる地物の、編集のハンドルとドラッグ中の形を作る。`time` に存在しない地物は描かない。
 *
 * - `session` がその地物のドラッグなら、動かした後の位置で描く。
 * - `cap` は頂点の印の上限。超えたら、ハンドルとドラッグ中の輪郭をまとめて消す。
 *   0 はすべて消し、undefined は上限なし。選んだ頂点と、動かしている頂点は残す。
 * - `selection` の頂点には、別の印を重ねる。共有頂点の色は、下に残る。
 * - 選んだ頂点が、選んでいない地物のものなら、その地物の点線の輪郭と頂点のハンドルも描く。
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
  // 選んでいない地物の頂点もつかめるが、つかんでもその地物は選ばれない。頂点のハンドルを
  // 描かないと、選んだことが画面に出ない。辺をつかめるのは選んでいる地物だけなので、辺のハンドルは
  // 描かない。
  const contextOwner = contextFeatureOf(activeFeature, selection);
  // 選んでいない地物の頂点をドラッグしている間は、その地物も動かした形で描く。描かないと、
  // 離した瞬間に初めて形が変わる。
  const draggedOther =
    session != null && session.target.tool === EDIT_TOOL.VertexMove && session.target.featureId !== activeFeature
      ? session.target.featureId
      : null;
  if (activeFeature === null && contextOwner === null && draggedOther === null) return [];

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
  if (draggedOther !== null) {
    parts.push(
      featureHandleParts(resolution, filter, draggedOther, {
        session,
        style,
        previewStyle,
        cap,
        selection,
        includeEdges: false,
        view,
      }),
    );
  }
  if (contextOwner !== null && contextOwner !== draggedOther) {
    parts.push(
      featureHandleParts(resolution, filter, contextOwner, {
        // ドラッグ中の地物は、上で描いた。ここでは、記録の位置だけを描く。
        session: null,
        style,
        previewStyle,
        cap,
        selection,
        includeEdges: false,
        view,
        // 形を点線でなぞる。
        contextOutline: contextOutlineStyle,
      }),
    );
  }

  // すべての輪郭を描いてから、すべてのハンドルを描く。地物ごとに描くと、共有する境で、
  // 隣の点線がハンドルの上に重なる。
  const out: DrawPrimitive[] = [];
  for (const part of parts) out.push(...part.under);
  // 辺を共有する隣の輪郭も、一緒に変形して描く。隣の辺はつかめないので、ハンドルは出さない。
  if (
    session != null &&
    session.target.tool === EDIT_TOOL.EdgeAdd &&
    activeFeature !== null &&
    session.target.featureId === activeFeature
  ) {
    const active = committedFeature(resolution, activeFeature);
    const pressed = active === undefined ? undefined : pressedEdgeOf(active, session, resolution.vertices);
    for (const neighbour of edgeAddNeighbourFeatures(resolution, session, pressed)) {
      if (neighbour.id === contextOwner) continue;
      if (!isFeatureVisibleUnderFilter(resolution, filter, neighbour.id)) continue;
      const preview = draggedShape(neighbour, resolution.vertices, session, pressed);
      out.push(...buildEditPreviewPrimitives(preview.feature, preview.vertices, previewStyle));
    }
  }
  for (const part of parts) out.push(...part.handles);
  return out;
}

/**
 * 「動かす」ツールで地物をドラッグしている間の輪郭。頂点の印の上限は効かせない（理由は
 * {@link featureHandleParts}）。ドラッグしていないか、対象が別の地物か、隠れていれば空。
 *
 * 集約地物では、下位の末端地物の輪郭と、動かない頂点の印を描く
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
  const committed = committedFeature(resolution, activeFeature);
  if (committed === undefined) return [];
  const preview = draggedShape(committed, resolution.vertices, session, undefined);
  return buildEditPreviewPrimitives(preview.feature, preview.vertices, previewStyle);
}

/** 集約地物を動かすとき、動かない頂点に出す印。輪郭と見分けられる色にする。 */
export const AGGREGATE_MOVE_FIXED_MARK = { radiusPx: 4, fill: '#d32f2f' } as const;

/**
 * 集約地物のドラッグ中の形。動く頂点は移動先に、動かない頂点は元の位置に置いて輪郭を描く。
 * 動かない頂点の印は、上限を超えたら省く。頂点の表は、計画が持つ小さいものを使う。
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
  for (const leaf of plan.leaves) {
    const preview = alignedPreview(leaf, store, vertices);
    out.push(...buildEditPreviewPrimitives(preview.feature, preview.vertices, previewStyle));
  }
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

/** 選んだ頂点を持つ地物が、選んでいる地物でなければ、その id。無ければ null。 */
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

/** {@link featureHandleParts} の、地物ごとの設定。 */
interface FeatureHandleOptions {
  readonly session: DragSession | null | undefined;
  readonly style: EditHandleStyle | undefined;
  readonly previewStyle: EditPreviewStyle | undefined;
  readonly cap: number | undefined;
  readonly selection: HandleSelectionInput;
  /** 辺ハンドルも描くか。選んでいる地物だけ true。 */
  readonly includeEdges: boolean;
  /** 形をなぞる点線。undefined なら描かない。 */
  readonly contextOutline?: ContextOutlineStyle;
  /** いまのカメラと表示領域。 */
  readonly view: HandleView | undefined;
}

/**
 * 見えているハンドルだけにするための、表示範囲。上限も、見えている数で判定する。
 * 省略すると絞らず、地物の頂点の総数で判定する。
 */
export interface HandleView {
  readonly camera: Camera;
  readonly viewport: Viewport;
}

/** 表示範囲の周りの余白（CSS px）。中心が画面の外でも、印が画面に掛かるハンドルを描く。 */
const HANDLE_VIEW_MARGIN_PX = 32;

/** 周回と余白を含めた表示範囲。描画と案内で同じ判定を使う。 */
function handleInView(view: HandleView): (at: { readonly lon: number; readonly lat: number }) => boolean {
  const { camera, viewport } = view;
  // 周回の候補は、頂点ごとではなく 1 回だけ計算する。
  const turns = wrapTurnsForLonSpan(-180, 180, camera, viewport);
  const maxX = viewport.widthCss + HANDLE_VIEW_MARGIN_PX;
  const maxY = viewport.heightCss + HANDLE_VIEW_MARGIN_PX;
  return (at: { readonly lon: number; readonly lat: number }): boolean => {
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
}

/**
 * `view` の中に見えるハンドルだけにする。360 度ずつずらした写しも数える。選んだ頂点と、
 * 動かしている頂点は、外にあっても残すが、上限の数には含めない。
 */
function filterHandlesToView(
  handles: EditHandles,
  view: HandleView,
  highlight: HandleHighlightInput,
  cap: number | undefined,
): { readonly handles: EditHandles; readonly overCap: boolean } {
  const inView = handleInView(view);
  let visibleVertexCount = 0;
  const vertices: EditHandles['vertices'][number][] = [];
  for (const v of handles.vertices) {
    if (inView(v.position)) {
      visibleVertexCount += 1;
      // 上限を超えたら選択・ドラッグの印だけを元の集合から拾うため、残りの範囲判定や辺は要らない。
      if (cap !== undefined && visibleVertexCount > cap) return { handles: EMPTY_HANDLES, overCap: true };
      vertices.push(v);
    } else if (isRingedVertex(v.vertexId, highlight)) {
      vertices.push(v);
    }
  }
  return {
    handles: { vertices, edges: handles.edges.filter((e) => inView(e.midpoint)) },
    overCap: cap !== undefined && visibleVertexCount > cap,
  };
}

/**
 * 1 つの地物の描画要素を、描画順に分けたもの。すべての地物の `under` を描いてから、`handles` を
 * 描く。
 */
interface FeatureHandleParts {
  /** 点線の輪郭と、ドラッグ中の輪郭。 */
  readonly under: readonly DrawPrimitive[];
  /** つかめるもの（頂点ハンドルと辺ハンドル）。 */
  readonly handles: readonly DrawPrimitive[];
}

const NO_PARTS: FeatureHandleParts = { under: [], handles: [] };

/** 1 つの地物の、ハンドルと輪郭を作る。隠れているか、その年に存在しなければ空。 */
function featureHandleParts(
  resolution: DisplayResolution,
  filter: FilterState,
  featureId: FeatureId,
  options: FeatureHandleOptions,
): FeatureHandleParts {
  // 絞り込みで隠れた地物には描かない。
  if (!isFeatureVisibleUnderFilter(resolution, filter, featureId)) return NO_PARTS;
  const { vertices } = resolution;
  const committed = committedFeature(resolution, featureId);
  if (committed === undefined) return NO_PARTS;

  // この地物のドラッグのときだけ、動かした後の形にする。別の地物の古いセッションは使わない。
  const { session } = options;
  const live = session != null && session.target.featureId === featureId ? session : null;
  const pressed = live === null ? undefined : pressedEdgeOf(committed, live, vertices);
  const { feature, vertices: previewStore } =
    live === null
      ? { feature: committed, vertices }
      : draggedShape(previewFeature(committed, live, vertices, pressed), vertices, live, pressed);

  // 集約地物は形を持たないので、`computeHandles` は空を返す。
  const all = computeHandles(feature, previewStore);
  const highlight = highlightFor(options.selection, live, featureId);
  const point = feature.kind === FEATURE_KIND.Point ? feature : undefined;
  const baseStyle = options.style ?? DEFAULT_EDIT_HANDLE_STYLE;
  const handleStyle = point === undefined ? options.style : {
    ...baseStyle, vertexRadiusPx: pointMarkerRadiusPx(point.pointSize, baseStyle.vertexRadiusPx),
  };
  const icon = point !== undefined && (pointIconOf(point) !== DEFAULT_POINT_ICON || pointSizeOf(point) !== DEFAULT_POINT_SIZE)
    ? pointIconOf(point) : undefined;
  const unfiltered: EditHandles = options.includeEdges
    ? all
    : { vertices: all.vertices, edges: [] };
  // 見えているハンドルだけを作り、上限もその数で判定する。頂点の多い地物も、拡大すれば編集できる。
  const { handles, overCap } =
    options.view === undefined
      ? { handles: unfiltered, overCap: options.cap !== undefined && unfiltered.vertices.length > options.cap }
      : filterHandlesToView(unfiltered, options.view, highlight, options.cap);

  // 輪郭には、次の 2 つを効かせない。
  //
  // - 薄く見せる絞り込み: 薄い地物の頂点もつかめるので、薄くすると、どれをつかんでいるか
  //   分からなくなる。
  // - 頂点の印の上限: 輪ごとに折れ線 1 本なので、重くない。
  const under: DrawPrimitive[] =
    options.contextOutline === undefined
      ? []
      : buildContextOutlinePrimitives(feature, previewStore, options.contextOutline);

  // 上限を超えたら、ハンドルとドラッグ中の輪郭をまとめて消す。選んだ頂点と動かしている頂点は残す。
  // 当たり判定に上限は無いので、それらまで消すと、動かしていても画面に何も出ない。
  if (overCap) {
    const ringed = unfiltered.vertices.filter((v) =>
      isRingedVertex(v.vertexId, highlight),
    );
    if (ringed.length === 0) return { under, handles: [] };
    return {
      under,
      handles: buildEditHandlePrimitives(
        { vertices: ringed, edges: [] },
        handleStyle,
        sharedVertexIdsFor(resolution),
        highlight,
        icon,
      ),
    };
  }

  const hasHandles =
    handles !== EMPTY_HANDLES &&
    (handles.vertices.length > 0 || handles.edges.length > 0);
  if (!hasHandles && live === null) return { under, handles: [] };

  // プレビューの輪郭も、ハンドルの下に描く。
  if (live !== null) {
    under.push(...buildEditPreviewPrimitives(feature, previewStore, options.previewStyle));
  }
  const out: DrawPrimitive[] = [];
  if (hasHandles) {
    // 共有頂点は別の色で塗る。選択とドラッグの印は重ねて描くので、両方を見分けられる。
    out.push(
      ...buildEditHandlePrimitives(
        handles,
        handleStyle,
        sharedVertexIdsFor(resolution),
        highlight,
        icon,
      ),
    );
  }
  return { under, handles: out };
}

/**
 * 選んでいる地物の頂点の印が上限で消えていれば、見えている頂点の数と上限。消えていなければ null。
 * 数え方は {@link featureHandleParts} と同じにすること。
 */
export function activeFeatureHandleCapStatus(
  root: DomainProject,
  time: TimePoint,
  activeFeature: FeatureId | null,
  displayControl: DisplayControlInput,
  cap: number | undefined,
  filter: FilterState,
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
  // 案内に辺の印や選択中の画面外の印は要らない。描画と同じ範囲で頂点だけ数える。
  const inView = handleInView(view);
  let counted = 0;
  for (const vertex of all.vertices) if (inView(vertex.position)) counted += 1;
  return counted > cap ? { counted, cap } : null;
}
