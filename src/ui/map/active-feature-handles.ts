// UI 層（地図）: 選んでいる地物の編集ハンドルと、ドラッグ中のプレビューの描画要素を作る
// （HB3-9 / HB3-4 / FR-87 / FR-88）。
//
// - 地物と頂点の表は `resolveDisplayFor` から取る。確定済みの形の描画や当たり判定と同じ解決結果なので、
//   描いた位置と掴める位置がずれない（教訓 5.29）。
// - ドラッグ中も確定済みの状態は変えない（教訓 5.22）。動いている形は {@link DragSession} にだけあり、
//   確定と同じドメイン層の `move` で一時的な頂点の表に当てて描く（教訓 5.30）。
// - 編集モードで地物を選んでいる間は、合成のたびに呼ばれる。カメラによらない解決結果はキャッシュされ、
//   画面で一定の大きさにする投影はレンダラーが行う（FR-17 / 教訓 5.5）。
// - 入力は変更しない。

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

/** ドラッグ中プレビュー輪郭の画面固定の見た目（HB3-4 / FR-78）。 */
export interface EditPreviewStyle {
  /** プレビュー輪郭の線の色。元の形状の上で目立つ、明るいアクセント色とする。 */
  readonly stroke: string;
  /** プレビュー輪郭の線幅（CSS px、画面固定、FR-17）。 */
  readonly widthPx: number;
  /** プレビューの点マーカーの半径（点情報用、CSS px、FR-17）。 */
  readonly pointRadiusPx: number;
  /** プレビューの点マーカーの塗り色。 */
  readonly pointFill: string;
}

/** 既定のプレビュー輪郭スタイル（HB3-4）。下にある確定済みの形と見分けられる、明るい色の線にする。 */
export const DEFAULT_EDIT_PREVIEW_STYLE: EditPreviewStyle = {
  stroke: '#ff8a00',
  widthPx: 2,
  pointRadiusPx: 5,
  pointFill: '#ff8a00',
};

/**
 * {@link DragSession} を `store` の写しに適用した、プレビュー用の頂点表を返す。入力は変更しない
 * （教訓 5.17 / 5.22）。動かす計算は、確定と同じドメイン層の `move` を使う（教訓 5.30）。
 * 解決できないときは、中途半端な形を作らず `store` をそのまま返す（教訓 5.18）。
 */
export function previewVertexStore(
  feature: Feature,
  store: VertexStore,
  session: DragSession,
): VertexStore {
  if (session.target.tool === EDIT_TOOL.VertexMove) {
    // 一緒に動く頂点も同じ量だけ動かす（FR-80）。確定と同じ `moveDraggedVertexSet` を使う（教訓 5.29/5.30）。
    const moved = moveDraggedVertexSet(
      session.target.vertexId,
      session.companionVertexIds,
      store,
      session.preview,
    );
    if (moved === undefined) return store;
    // 頂点ごとに `setVertex` を繰り返さず、1 回でまとめて設定する。この処理は `pointermove` のたびに
    // 全頂点表（derle では 99,314 頂点）をコピーするので、選んだ頂点の数だけコピーすると 16.6ms に
    // 収まらない。FR-110 の上限はこの後に適用されるため、ここの負荷は減らない。
    return setVertices(store, moved);
  }
  if (session.target.tool === EDIT_TOOL.FeatureMove) {
    const delta = dragDelta(session);
    return setVertices(
      store,
      moveFeatureVertices(feature, store, { dLon: delta.dLon, dLat: delta.dLat }),
    );
  }
  // EdgeAdd（FR-87）: 足す頂点を、予約した ID でカーソルの位置に置く（HB3-4）。地物の ID の並びへ
  // 差し込むのは {@link previewFeature}。
  return setVertex(store, createVertex(session.target.newVertexId, session.preview));
}

/**
 * ドラッグ中に描く地物を返す。移動ではそのまま、EdgeAdd（FR-87）では、予約した `newVertexId` を押した辺の
 * 両端の間に差し込んだ写しを返す。ハンドルと輪郭は地物の ID の並びを読むので、頂点の表に足すだけでは
 * 新しい頂点が描かれない。
 *
 * 差し込みは、線は確定と同じ `addVertexToLine`、面は確定が隣のリングへ入れるときと同じ
 * `insertSeamsIntoFeature` を使い、プレビューと確定の形をそろえる（教訓 5.30）。差し込む辺が無ければ、
 * 地物をそのまま返す（教訓 5.18）。
 *
 * 末端地物の辺は、押した辺の進み方（`pressed`）も合わせて選ぶ。世界を一周する 2 点の輪は、同じ両端の
 * 辺を 2 本持つためである。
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
  // 両端を結ぶ辺を持つすべてのリングに、同じ頂点を入れる。確定も同じである（B71）。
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
 * 辺に頂点を追加するドラッグ中の形状に、確定時に入る「残った半周以上の辺を割る点」を追加する（技術方針 §
 * 6.27）。番号は、この描画の中だけで使う。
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
 * ドラッグ中に描画する形状。頂点を移動（追加）した形状に、確定時に加わる変更（残った半周以上の辺の分割と、極に触れる
 * 角をそろえること）を適用して返す。`drawn` は頂点を追加した後の地物、`vertices` は移動前の頂点表。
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

// ドラッグ中は解決結果が変わらないので、辺を共有する隣の地物は、解決結果ごとに 1 度だけ探す（B71）。
const edgeAddNeighbourCache = new WeakMap<DisplayResolution, Map<string, readonly Feature[]>>();

/**
 * 辺に頂点を追加するドラッグで、押した地物以外に形状が変わる地物（両端の辺を持つリングや
 * 線）について、作成中の頂点を差し込んだレコードを返す。
 * ハンドルは出さず、輪郭だけを描画するために使う。
 */
function edgeAddNeighbourFeatures(
  resolution: DisplayResolution,
  session: DragSession,
  pressed: PressedEdge | undefined,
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
    const previewed = previewFeature(f, session, resolution.vertices, pressed);
    if (previewed !== f) out.push(previewed);
  }
  byKey.set(key, out);
  return out;
}

/**
 * `feature` のドラッグ中のプレビューの輪郭を作る（HB3-4）。末端地物は領土と穴のリングごとの折れ線、
 * 線情報は折れ線、点情報は点の印になる。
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
 * 地物の輪郭の折れ線を世界座標で返す。末端地物は領土と穴のリングごとに閉じた折れ線、線情報は 1 本の折れ線。
 * 点情報と、独自の形を持たない集約地物（FR-35）は空配列。
 *
 * ドラッグ中のプレビュー（HB3-4）と点線の輪郭（FR-82）の両方がこれを使う（技術方針 R3 / 教訓 5.29）。
 * 日付変更線は、確定済みの描画と同じ関数で扱う。線は `unwrapLonSequence`、リングは `unwrapRingClosed` で、
 * どちらも短い側を通る（FR-07 / HB-14）。緯度は変えない。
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
      // 点情報（輪郭なし）および集約地物（独自形状なし、FR-35）では輪郭を生成しない。
      break;
  }
  return out;
}

/**
 * 世界を一周する輪の輪郭。描いた海岸線と同じ 1 周分で、始点の 360 度先で終わる（始点へ戻る線は引かない）。
 * 普通の輪と、ドラッグの途中で一周しなくなった輪は undefined。
 */
function circlingOutline(
  ring: Ring,
  points: readonly { lon: number; lat: number }[],
): { lon: number; lat: number }[] | undefined {
  if (ring.circlingSide === undefined) return undefined;
  const circling = circlingRing(points.map((p) => createCoordinate(p.lon, p.lat)), ring.circlingSide);
  return isReadableRing(circling) ? circlingCoast(circling, { first: 0, last: 0 }) : undefined;
}

/**
 * FR-82 頂点選択コンテキスト地物の輪郭（点線アウトライン）の画面固定スタイル。
 * 寸法はすべて CSS px であり（FR-17）、どの拡大率でも点線の間隔は一定になる。
 */
export interface ContextOutlineStyle {
  /** 輪郭の線の色。 */
  readonly stroke: string;
  /** 輪郭の線幅（CSS px、画面固定、FR-17）。 */
  readonly widthPx: number;
  /** 点線のパターン `[線の長さ, 空白の長さ, …]`（CSS px、FR-82）。 */
  readonly dashPx: readonly number[];
}

/**
 * 既定の点線の輪郭（FR-82）。色は、頂点の選択リング（`DEFAULT_EDIT_HANDLE_STYLE.selectedRing.stroke`）と同じ
 * 系統にする。点線なので、選択中の地物の実線やドラッグ中プレビューのオレンジの実線と区別できる。
 */
export const DEFAULT_CONTEXT_OUTLINE_STYLE: ContextOutlineStyle = {
  stroke: '#00e5ff',
  widthPx: 2,
  dashPx: [6, 4],
};

/**
 * 頂点を選んでいる地物の、点線の輪郭を作る（FR-82）。形は {@link outlinePolylines} から取る。
 * 点情報は輪郭を持たず、選んだ頂点にはリングが付くので、何も返さない。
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

/** 開いた点列の経度を連続した値に直す。確定済みの線の描画と同じ `unwrapLonSequence` を使い、緯度は変えない。 */
function unwrapLonPoints(
  points: readonly { lon: number; lat: number }[],
): { lon: number; lat: number }[] {
  const lons = unwrapLonSequence(points.map((p) => p.lon));
  return points.map((p, i) => ({ lon: lons[i]!, lat: p.lat }));
}

/** 閉じたリングの経度を連続した値に直す。確定済みの面の描画と同じ `unwrapRingClosed` を使い、緯度は変えない。 */
function unwrapRingClosedPoints(
  points: readonly { lon: number; lat: number }[],
): { lon: number; lat: number }[] {
  const unwrapped = unwrapRingClosed(points.map((p) => createCoordinate(p.lon, p.lat)));
  return unwrapped.map((c) => ({ lon: c.lon, lat: c.lat }));
}

/**
 * 連続した経度に直した点列から、画面上で一定の太さの折れ線を作る（FR-17）。毎フレーム呼ばれるので、
 * `points` はコピーせずに保持する。呼び出し側は、後から変更される配列を渡さない。
 */
function linePrimitive(
  points: readonly { lon: number; lat: number }[],
  stroke: string,
  widthPx: number,
): LinePrimitive {
  return { kind: 'line', points, widthPx, stroke };
}

/**
 * ハンドルに付ける選択の情報（FR-80 / FR-82）。省略すると、強調なしのハンドルを描く。呼び出し側は U22 の
 * 選択状態を渡す。1 つの頂点のドラッグは {@link DragSession} から読むので、ここには入れない。
 */
export interface HandleSelectionInput {
  /** U22 の選択集合に含まれる頂点（FR-80）。 */
  readonly selectedVertexIds?: ReadonlySet<VertexId>;
  /** 進行中の複数頂点ドラッグで移動している頂点（FR-80 同時移動 / FR-82）。 */
  readonly draggingVertexIds?: ReadonlySet<VertexId>;
  /**
   * 選んだ頂点を持つ地物（`selection.vertexOwner`、FR-81）。リングはこの地物のハンドルにだけ付ける。
   * 共有頂点は複数の地物が同じ ID を持つので（FR-30）、絞らないと、選んでいない隣の地物にもリングが出る。
   *
   * 省略か `null` なら、渡された頂点の集合をそのまま使う。
   */
  readonly ownerFeatureId?: FeatureId | null;
}

const NO_HANDLE_SELECTION: HandleSelectionInput = {};
const NO_HIGHLIGHT: HandleHighlightInput = {};

/**
 * 1 つの地物のハンドルに付ける強調を求める（FR-82）。この地物の選択
 * （{@link HandleSelectionInput.ownerFeatureId}）と、いまのドラッグで動く頂点を合わせる。
 *
 * 1 つの頂点の移動と、EdgeAdd で足す頂点は、選択に入らず {@link DragSession} にだけある（教訓 5.22）。
 * どの頂点かは、吸着や共有化と同じ `draggedVertexId` で読む（教訓 5.29）。`FeatureMove` では undefined
 * なので、何も足さない。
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
  // 掴んだ頂点と、一緒に動く頂点にリングを付ける（FR-80）。プレビューの位置を決めるのと同じ集合である
  // （教訓 5.29）。
  const dragging = new Set<VertexId>(base.draggingVertexIds ?? []);
  for (const id of movingVertexIds(live)) dragging.add(id);
  return { ...base, draggingVertexIds: dragging };
}

/**
 * いまの歴上点で選んでいる地物の、編集ハンドルとドラッグ中のプレビューを作る（HB3-9 / HB3-4 / FR-87 / FR-88）。
 *
 * - `session` がその地物のドラッグなら、動かした後の位置でハンドルと輪郭を描く。それ以外は確定済みの位置で
 *   描く。`time` に存在しない地物は描かない（教訓 5.18）。
 * - `cap` は頂点の印の上限（FR-110、`appSettings.vertexMarkerCap`）。超えたら、先頭の N 件に絞るのではなく、
 *   頂点と辺のハンドルとプレビューの輪郭をまとめて消す。0 は全部消し、undefined は上限なし。選んだ頂点と
 *   動かしている頂点は消さない（`domain/selection/visual.ts`）。
 * - `selection` の頂点には、塗りとは別のリングを重ねる（FR-80 / FR-82）。共有頂点の色（FR-30）は下に残る。
 * - 選んだ頂点の持ち主が、選んでいる地物でないときは、持ち主の点線の輪郭と頂点ハンドルも描く（FR-82）。
 *   選んでいる地物には点線を重ねない。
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
  // 頂点は、選んでいない地物のものも掴めるが、掴んでもその地物は選ばれない（U22）。その頂点が属する地物の
  // 頂点ハンドルを描かないと、頂点を選んだことが画面に出ない。辺の中点を掴めるのは選んでいる
  // 地物だけなので（FR-87）、辺ハンドルは描かない。どの地物かは、ドメイン層の `classifyFeatureHighlights`
  // が判定する。
  const contextOwner = contextFeatureOf(activeFeature, selection);
  // 頂点は、選択中の地物に限らず、描画されているどの地物のものもつかめる。選択していない地物の頂点を
  // ドラッグしている間は、その地物も変更中の形状で描く。描かないと、離した瞬間に初めて形が変わって見える（B869）。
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
        // ドラッグ中の地物は上で描画した。ここでは確定済みの位置だけを描画し、プレビュー輪郭や
        // セッション由来のドラッグ中リングは表示しない。
        session: null,
        style,
        previewStyle,
        cap,
        selection,
        includeEdges: false,
        view,
        // 形を点線でなぞる（FR-82）。
        contextOutline: contextOutlineStyle,
      }),
    );
  }

  // 全部の地物の輪郭を描いてから、全部のハンドルを描く（教訓 5.14）。地物ごとに描くと、共有する境界（FR-30）で、
  // 隣の地物の点線が、操作するハンドルの上に重なる。
  const out: DrawPrimitive[] = [];
  for (const part of parts) out.push(...part.under);
  // 辺を共有する隣の地物の輪郭も、一緒に変形して描く（B71）。隣の辺は掴めないので、ハンドルは
  // 表示しない。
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
 * 「動かす」ツールで地物をドラッグしている間のプレビューを作る。このツールは頂点ハンドルを描かないので、
 * {@link buildActiveFeatureHandlePrimitives} は通らない。輪郭だけなので、頂点の印の上限（FR-110）は
 * 効かせない（理由は {@link featureHandleParts} の中）。ドラッグしていないか、対象が別の地物か、
 * 隠れていれば空配列を返す。
 *
 * 集約地物では、下位の末端地物すべての輪郭と、動かない頂点の印を描く（{@link aggregateMovePreviewPrimitives}）。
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

/**
 * 集約地物のドラッグ中に、移動しない頂点へ表示する印。プレビューの輪郭と見分けるための色である。
 */
export const AGGREGATE_MOVE_FIXED_MARK = { radiusPx: 4, fill: '#d32f2f' } as const;

/**
 * 集約地物のドラッグ中のプレビューを作る。動く頂点は移動先に、動かない頂点は元の位置に置いた輪郭を描く。
 * 動かない頂点の印は、上限を超えたら省く。輪郭は省かない（FR-110）。頂点表は計画が持つ小さいものを使い、
 * 毎フレーム全頂点をコピーしない。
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

/**
 * 選んだ頂点が属する地物が、選んでいる地物でなければ、その ID を返す（FR-82）。無ければ null。判定はドメイン
 * 層の`classifyFeatureHighlights` を使い、{@link FEATURE_HIGHLIGHT.Context} の地物を取得する（教訓 5.29）。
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

/** {@link featureHandleParts} における地物ごとのオプション。 */
interface FeatureHandleOptions {
  readonly session: DragSession | null | undefined;
  readonly style: EditHandleStyle | undefined;
  readonly previewStyle: EditPreviewStyle | undefined;
  readonly cap: number | undefined;
  readonly selection: HandleSelectionInput;
  /** 辺ハンドルも描くか（FR-87）。選んでいる地物だけ true。 */
  readonly includeEdges: boolean;
  /** 形をなぞる点線（FR-82）。undefined なら描かない。 */
  readonly contextOutline?: ContextOutlineStyle;
  /** いまのカメラと表示領域（FR-110）。 */
  readonly view: HandleView | undefined;
}

/**
 * ハンドルを絞り込むためのカメラと表示領域（FR-110）。表示領域内の頂点だけを描画し、上限も表示領域内の数で
 * 判定する。地図の合成と同じ値を渡す。省略すると絞り込まず、上限は地物の頂点の総数で判定する。
 */
export interface HandleView {
  readonly camera: Camera;
  readonly viewport: Viewport;
}

/**
 * 表示領域の周りの余白（CSS px）。中心が画面の外でも、円やリングが画面に掛かるハンドルを描く。
 * 半径・リング・線幅を十分に覆う値にする。
 */
const HANDLE_VIEW_MARGIN_PX = 32;

/**
 * `view` の表示領域に見えるハンドルだけに絞り込む（FR-110）。周回の複製（FR-07）は、レンダラーと
 * 同じ `wrapTurnsForLonSpan` で数える。選んだ頂点と動かしている頂点は、表示領域の外でも残す
 * （`domain/selection/visual.ts`）。
 */
function filterHandlesToView(
  handles: EditHandles,
  view: HandleView,
  highlight: HandleHighlightInput,
): EditHandles {
  const { camera, viewport } = view;
  // 周回の候補は、頂点ごとではなく 1 回だけ計算する。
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
 * 1 つの地物の描画要素を、描く順に分けたもの。呼び出し側は、全部の地物の `under` を描いてから `handles` を描く
 * （理由は {@link buildActiveFeatureHandlePrimitives} の中）。
 */
interface FeatureHandleParts {
  /** 形をなぞる線（FR-82 の点線と、HB3-4 のプレビュー）。 */
  readonly under: readonly DrawPrimitive[];
  /** 掴めるもの（頂点ハンドルと辺ハンドル）。 */
  readonly handles: readonly DrawPrimitive[];
}

const NO_PARTS: FeatureHandleParts = { under: [], handles: [] };

/**
 * 1 つの地物の、ハンドル・プレビュー・点線の輪郭を作る。隠れているか、その歴上点に無ければ、どちらも空で返す
 * （教訓 5.18）。
 */
function featureHandleParts(
  resolution: DisplayResolution,
  filter: FilterState,
  featureId: FeatureId,
  options: FeatureHandleOptions,
): FeatureHandleParts {
  // 表示フィルタで隠れた地物には描かない（FR-113）。選択の修復がまだでも、隠れた地物のハンドルは出ない。
  if (!isFeatureVisibleUnderFilter(resolution, filter, featureId)) return NO_PARTS;
  const { vertices } = resolution;
  const committed = committedFeature(resolution, featureId);
  if (committed === undefined) return NO_PARTS;

  // この地物のドラッグのときだけ、動かした後の形にする。別の地物の古いセッションは使わない（教訓 5.6）。
  const { session } = options;
  const live = session != null && session.target.featureId === featureId ? session : null;
  const pressed = live === null ? undefined : pressedEdgeOf(committed, live, vertices);
  const { feature, vertices: previewStore } =
    live === null
      ? { feature: committed, vertices }
      : draggedShape(previewFeature(committed, live, vertices, pressed), vertices, live, pressed);

  // 集約地物は形を持たないので（FR-35）、`computeHandles` は空を返す。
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
  // 表示領域内のハンドルだけを作り、上限もその数で判定する（FR-110）。頂点が数万ある地物も、拡大すれば
  // 編集できる。
  const handles: EditHandles =
    options.view === undefined
      ? unfiltered
      : filterHandlesToView(unfiltered, options.view, highlight);

  // この輪郭には、次の 2 つを効かせない。
  // - FR-113 の薄表示: 薄い地物の頂点も掴める（`isFeatureVisibleUnderFilter`）。薄くすると、どの地物を
  //   掴んでいるのか分からなくなる。ハンドルとリングも同じである。
  // - FR-110 の上限: リングごとに折れ線 1 本で、確定済みの形を描くのと同じ規模の処理である。
  const under: DrawPrimitive[] =
    options.contextOutline === undefined
      ? []
      : buildContextOutlinePrimitives(feature, previewStore, options.contextOutline);

  // 上限を超えたら、ハンドルとプレビューの輪郭をまとめて消す（FR-110）。選んだ頂点と動かしている頂点は残す。
  // 当たり判定に上限は無いので、消すと、掴んで動かしても画面に何も出ない。
  if (options.cap !== undefined && handles.vertices.length > options.cap) {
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
    // 共有頂点は専用の色で塗る（FR-30）。選択とドラッグの強調は別のリングなので、両方を見分けられる
    // （FR-80 / FR-82）。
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
 * 選んでいる地物の頂点の印が上限で消えていれば、表示領域の中の頂点の数と上限を返す（設計書 §H.5）。
 * 消えていなければ null。
 *
 * 数え方は {@link featureHandleParts} の上限の判定と同じにする。`active-feature-handles.cap-status.test.ts` が、
 * 描いた結果と突き合わせて検査する（教訓 5.29）。上限の判定はドラッグで変わらないので、プレビューは見ない。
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
