// UI 層（地図）で、アクティブ地物の編集ハンドルとドラッグ中のプレビュー描画入力を生成するモジュール
// （HB3-9 / HB3-4 / FR-87 / FR-88）。
//
// このファイルが存在する理由（描画への接続欠落の解消、HB3-9 と HB3-4）:
// `domain/editing/handles.computeHandles` は選択地物の頂点ハンドルおよび辺の中点ハンドルを世界
// 座標で求めるが、描画パイプラインからは一切呼ばれておらず、呼び出し側は単体テストのみだった（診断
// HB3-9 / 教訓 5.7）。このモジュールは `(root, time, displayControl, activeFeature)` を受け取り、
// 現在の歴上点で有効なアクティブ地物と頂点ストアを解決する。
// この解決処理は描画および当たり判定と共有している（教訓 5.29）。
// 続いて `computeHandles` を実行し、描画層の `buildEditHandlePrimitives` を介して画面座標で固定
// サイズの `HandlePrimitive` に変換する（FR-17 を描画境界で適用する）。
//
// HB3-4（ドラッグ中プレビュー欠落 = 確定後ジャンプ）: ドラッグ中は確定済みの状態を変更しない
// （教訓 5.22）。移動中の形状は一時的な {@link DragSession} の中にのみ存在する。
// 以前はドラッグ全体を通してハンドル層と確定済み形状が押下位置に描画されたままで、
// 離した瞬間に新しい位置へ急に飛んでいた。これに対し、アクティブ地物に対する有効なセッションが
// 渡された場合は、離したときのスナップショット作成と同じドメイン層の `move` ヘルパー（移動計算の
// 単一の真実源、教訓 5.30）を用いて一時的な頂点ストアにプレビューを適用する。
// そしてプレビュー位置にハンドルと移動後の輪郭のプレビューを描画する。
// これにより頂点や地物が毎フレームカーソルに追従し、離したときに位置が飛ばなくなる。
//
// 単一の真実源（教訓 5.29）: 地物オブジェクトと頂点ストアは `resolveDisplayFor` から取得する。
// これは `committed-features` の描画や当たり判定が使うものと完全に同じ解決結果である。
// そのためハンドルはレンダラーが頂点を描画する位置と同じ世界座標に配置され、
// 描画位置と掴める位置がずれない。
//
// 毎フレームの処理（HB3-9 / 教訓 5.5）: 編集モードでアクティブ地物がある間、
// 合成ルートは描画合成のたびにこのモジュールを呼び出す。
// カメラに依存しない解決結果は `resolveDisplayFor` が参照同一性を鍵にしてキャッシュし、
// ハンドルの世界座標はその結果から描画合成のたびに `computeHandles` で求める。
// 画面固定サイズの投影は毎フレームレンダラー側で行うため、拡大縮小してもハンドルの大きさは一定に
// 保たれる（FR-17）。
//
// 純粋関数として新しい配列を構築し、入力は変更しない。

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

/**
 * 既定のプレビュー輪郭スタイル（HB3-4）。確定済み地物の塗りの上で判別しやすい明るいアクセント色の
 * 線にし、ドラッグ中にカーソルに追従する形状と下にある静止した確定済み形状を区別できるようにする。
 */
export const DEFAULT_EDIT_PREVIEW_STYLE: EditPreviewStyle = {
  stroke: '#ff8a00',
  widthPx: 2,
  pointRadiusPx: 5,
  pointFill: '#ff8a00',
};

/**
 * {@link DragSession} のプレビューを一時的な `store` のコピーに適用し、プレビュー用の頂点ストアを
 * 返す。入力は変更しない（教訓 5.17 / 5.22）。移動計算には、離したときのスナップショット作成と同じ
 * ドメイン層の `move` ヘルパーを使う（教訓 5.30）。頂点移動ではドラッグ中の頂点を `preview` の
 * 位置へ移し、地物移動では地物の全頂点をドラッグの移動量だけ移す（FR-88）。
 * 結果を解決できないツールや地物に対しては、中途半端なプレビューを作らず（片落とし禁止、
 * 教訓 5.18）、`store` を変更せずにそのまま返す。
 */
export function previewVertexStore(
  feature: Feature,
  store: VertexStore,
  session: DragSession,
): VertexStore {
  if (session.target.tool === EDIT_TOOL.VertexMove) {
    // FR-80: 主頂点と連動する頂点を同じ移動量でまとめてプレビューする。
    // 確定時に使う `moveDraggedVertexSet` と同じ実装を共有することで（教訓 5.29/5.30）、
    // 複数頂点のドラッグ時に 1 頂点だけが離れず、選択全体がカーソルに追従するようにする。
    const moved = moveDraggedVertexSet(
      session.target.vertexId,
      session.companionVertexIds,
      store,
      session.preview,
    );
    if (moved === undefined) return store;
    // 移動した頂点ごとにストアをコピーするのではなく、`setVertices` で全体を 1 回で更新する。
    // この処理は `pointermove` のたびに、`verticesAt(root, time)` が返すその歴上点の全頂点（derle
    // では 99,314 頂点）に対して実行される。頂点ごとに `setVertex` を繰り返すと 1 フレームあたり O
    // (選択頂点数 × 全頂点数) のマップ要素コピーが発生し、ある程度の規模の FR-80 選択で 16.6ms の
    // 予算を超える。FR-110 のマーカー数上限はこの後で適用されるため、ここの負荷は防げない。
    return setVertices(store, moved);
  }
  if (session.target.tool === EDIT_TOOL.FeatureMove) {
    const delta = dragDelta(session);
    return setVertices(
      store,
      moveFeatureVertices(feature, store, { dLon: delta.dLon, dLat: delta.dLat }),
    );
  }
  // EdgeAdd（FR-87）: 新しい頂点は確定時に辺の上へ実体化されるが、ドラッグ中も辺の両端の間で新しい
  // 頂点ハンドルがカーソルに追従するよう、`session.preview` の位置でプレビューする（受け入れ基準 1
  // / HB3-4）。予約済みの ID（`session.target.newVertexId`）をプレビュー位置で一時的なストアに
  // 挿入し、確定済みの形状には触れない（教訓 5.22）。頂点本体だけでは不十分であり、
  // 地物の ID リストにもその ID を差し込む必要がある。差し込みは {@link previewFeature} が担う（同
  // 関数の不具合注記を参照）。
  return setVertex(store, createVertex(session.target.newVertexId, session.preview));
}

/**
 * ドラッグ中に描画する地物レコードを返す。移動操作ではそのまま返し、EdgeAdd（FR-87）では予約済みの
 * `newVertexId` を押下した辺の両端の間に差し込んだ新しいレコードを返す。
 * 入力は変更しない（教訓 5.17）。
 *
 * 理由（敵対レビュー MEDIUM、実バグ）: {@link previewVertexStore} はドラッグ中の EdgeAdd 頂点を一時
 * 的な VertexStore だけに追加していたが、`computeHandles` と {@link buildEditPreviewPrimitives}
 * はどちらも地物レコードの ID リストを走査する。ID リストに新頂点が含まれていなかったため、
 * 辺ハンドルのドラッグ中に新頂点のハンドルも FR-82 のドラッグ中リングも表示されず、
 * プレビュー輪郭も古い辺をなぞったままになっていた。結果としてカーソルに何も追従せず、
 * HB3-4 で解消するはずだった「確定後ジャンプ」そのものが起きており、ハンドルが描画されるという
 * 注釈も誤りだった。
 *
 * 構造への挿入は、線は離したときのスナップショット作成と同じ `addVertexToLine`、面は確定が隣のリングへ
 * 入れるときと同じ `insertSeamsIntoFeature` に委譲する（教訓 5.30、単一の構造挿入規則）。これによりプレビューの接続構造が確定後の構造と完全に
 * 一致し、ここで規則を書き直す必要がない。両端がもはや隣接していない古い辺や、
 * 該当リングを持たない末端地物、辺を持たない点情報では差し込む辺が無いため、
 * 中途半端な挿入をせず（片落とし禁止、教訓 5.18）レコードを変更せずにそのまま返す。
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
  // B71: 確定時は、両端を結ぶ辺を持つすべてのリングに同じ頂点が入る。
  // 押した地物の別のリングも、共有辺を持つ隣のリングも対象である。
  // プレビューでも同様に、両端が連続するすべてのリングに差し込む。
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
 * 辺に頂点を足すドラッグの途中の形に、確定で入る「残った半周以上の辺を割る点」を入れる（技術方針 §6.27）。
 * 番号は、この描画の中だけで使う。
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
 * ドラッグ中に描画する形。頂点を動かした（足した）形に、確定で加わる変更（残った半周以上の辺の分割と、極に触れる角を
 * そろえること）を済ませて返す。`drawn` は頂点を足した後の地物、`vertices` は動かす前の頂点表。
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

// B71: 共有辺を持つ隣接要素の特定は、解決済み結果の同一性を鍵にしてキャッシュする。
// ドラッグ中は解決結果が変わらないため、毎フレーム全地物のリングを走査しない。
// `sharedVertexIdsFor` と同じ構成である。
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
 * プレビュー用の `store` に対して、`feature` のドラッグ中プレビュー輪郭の描画要素を構築する
 * （HB3-4）。末端地物では描画対象の各リング（領土・穴）ごとに折れ線、線情報では折れ線、
 * 点情報では点マーカーを生成する。これらは毎フレームカーソルに追従するため、
 * ドラッグ中の形状移動が見え、離したときに位置が飛ばない。純粋関数として新しい配列を返す。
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
 * 地物の輪郭の折れ線を世界座標で返す。末端地物では描画対象の各リング（領土・穴）ごとに始点を末尾に
 * 繰り返して閉じた折れ線を 1 本ずつ返し、線情報では 1 本の折れ線を返す。
 * 点情報には輪郭がなく、集約地物は独自の形状を持たない（FR-35）ため空配列を返す。
 *
 * 単一の真実源（技術方針 R3 / 教訓 5.29）: ドラッグ中プレビューの輪郭（HB3-4）と、
 * FR-82 の頂点選択コンテキスト地物の輪郭は、どちらも同じ折れ線を使う。
 * 両者の違いは線の見た目（実線のアクセントか点線か）だけである。
 * 共通の関数にまとめることで、日付変更線の処理が片方だけ誤るのを防ぐ。
 *
 * 確定済み描画との日付変更線処理の一致（FR-07 / HB-14）: 線は U04 の `unwrapLonSequence`
 * （`committed-features.ts` が使うものと同じ関数）を通し、リングは U05 の `unwrapRingClosed`（面
 * 描画経路の `unwrapShape` → `alignMultiPolygon` が通る関数）を通す。
 * これにより ±180° をまたぐ地物も、約 358° の長い線にはならず、確定済み形状と同じ短い側を通る。
 * 緯度は範囲変換しない。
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
 * 既定の FR-82 コンテキスト輪郭スタイル。シアン色の点線である。
 * 色相は頂点選択で使っているものと同系色（`DEFAULT_EDIT_HANDLE_STYLE.selectedRing.stroke`）にし、
 * 「これは選択に関係する地物」であることを一貫して表す。
 * 点線にすることで、アクティブ地物の実線ハイライト（FR-82 で別状態として定義）や、
 * オレンジ色の実線のドラッグ中プレビュー輪郭と区別する。
 */
export const DEFAULT_CONTEXT_OUTLINE_STYLE: ContextOutlineStyle = {
  stroke: '#00e5ff',
  widthPx: 2,
  dashPx: [6, 4],
};

/**
 * FR-82「頂点選択コンテキスト地物は点線アウトライン」の描画要素を 1 地物ぶん構築する。
 * 末端地物では描画対象の各リング（領土・穴）ごとに点線の折れ線を、線情報では頂点列に沿った点線の
 * 折れ線を返す。点情報には点線にする輪郭がなく、選択された頂点にはすでに FR-80/82 のリングが
 * 表示されているため、別の表現を増やさないよう何も返さない。
 *
 * 形状はドラッグ中プレビューと同じ {@link outlinePolylines} から取得するため、
 * ±180° の日付変更線をまたぐ箇所を含め、点線輪郭は常に描画形状と一致し、ずれない。
 * 純粋関数として新しい配列を返し、入力は変更しない。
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
 * プレビュー用の開いた点列の経度を連続した値に直す。U04 の ±360° の周回数計算の単一の真実源である
 * `unwrapLonSequence`（`committed-features.ts` の `computeCommittedFeatures` が使うものと同じ
 * 関数）に委譲する。緯度は範囲変換せずそのままコピーする。純粋関数として新しい配列を返す。
 */
function unwrapLonPoints(
  points: readonly { lon: number; lat: number }[],
): { lon: number; lat: number }[] {
  const lons = unwrapLonSequence(points.map((p) => p.lon));
  return points.map((p, i) => ({ lon: lons[i]!, lat: p.lat }));
}

/**
 * プレビュー用の閉じたリングの経度を、暗黙のクロージング線を含めて連続した値に直す。
 * 確定済みの面描画経路（`resolve-display-shapes.unwrapShape` → `alignMultiPolygon` →
 * `unwrapRingClosed`）と同じ U05 の `unwrapRingClosed` に委譲する。緯度はそのままコピーする。
 * 純粋関数である。
 */
function unwrapRingClosedPoints(
  points: readonly { lon: number; lat: number }[],
): { lon: number; lat: number }[] {
  const unwrapped = unwrapRingClosed(points.map((p) => createCoordinate(p.lon, p.lat)));
  return unwrapped.map((c) => ({ lon: c.lon, lat: c.lat }));
}

/**
 * 経度を連続した値に直し済みの世界座標の点列から、画面固定の折れ線の描画要素を作る（FR-17）。
 *
 * 所有権: `points` はコピーせずそのまま保持する。呼び出し元の 2 か所はいずれも、
 * 同じフレーム内で {@link outlinePolylines} が新たに生成した配列を渡している（経度変換のヘルパーが
 * 新しい点オブジェクトを割り当てる）。そのため以前の `points.map(…)` によるコピーは不要な
 * 負荷であり、n 頂点の地物では選択輪郭を描画するたびに毎フレーム n 個の要素を持つ配列を余分に
 * 確保していた（敵対レビュー LOW、GC 負荷のみで動作に変化なし）。
 * `LinePrimitive.points` は `readonly` でレンダラーは読むだけなので保持しても安全だが、
 * 将来の呼び出し側も後から変更する配列を渡してはならない。
 */
function linePrimitive(
  points: readonly { lon: number; lat: number }[],
  stroke: string,
  widthPx: number,
): LinePrimitive {
  return { kind: 'line', points, widthPx, stroke };
}

/**
 * ハンドル層に渡す FR-80 / FR-82 の選択情報。アクティブ地物のうち選択中の頂点と、
 * 複数頂点の同時移動（FR-80）でドラッグ中の頂点を指定する。
 * どちらも省略可能で、省略時は従来どおり通常のハンドルを描画する。
 *
 * 呼び出し側は U22 の選択状態（`selection.vertexIds` と、`transient.phase === VertexDrag` の間は
 * 同じ集合）を渡す。単一頂点のドラッグ中の状態はこのモジュールが保持する {@link DragSession} から
 * 導出するため、リングの表示対象とプレビュー位置が食い違わない（単一の真実源）。
 */
export interface HandleSelectionInput {
  /** U22 の選択集合に含まれる頂点（FR-80）。 */
  readonly selectedVertexIds?: ReadonlySet<VertexId>;
  /** 進行中の複数頂点ドラッグで移動している頂点（FR-80 同時移動 / FR-82）。 */
  readonly draggingVertexIds?: ReadonlySet<VertexId>;
  /**
   * FR-81 単一所有者: 選択集合が属する地物（`selection.vertexOwner`）。
   *
   * 正しさのために必要な理由（敵対レビュー LOW、実バグ）: 頂点 ID は全体の VertexStore の
   * キーであり、FR-30 の共有頂点では複数の地物が同じ ID を参照する。
   * アクティブ地物が変わってもストアが常に頂点選択を破棄するとは限らない（`setActiveFeature` は
   * 新しいアクティブ地物が所有者の場合に保持し、他の経路では所有者とアクティブ地物が一致しない
   * 状態が残りうる）。そのため地物 B の共有頂点を選択してから隣接する地物 A をアクティブにすると、
   * 選択していないはずの A の側にもシアンのリングが描かれていた。
   * リングは所有者のハンドルだけに適用する。
   *
   * 省略または `null` は所有者の指定なしを意味し、渡された集合をそのまま適用する（単一地物だけを
   * 描画する純粋な描画呼び出しや単体テストの挙動は変わらない）。
   */
  readonly ownerFeatureId?: FeatureId | null;
}

const NO_HANDLE_SELECTION: HandleSelectionInput = {};
const NO_HIGHLIGHT: HandleHighlightInput = {};

/**
 * 1 地物のハンドルに適用する FR-82 のハイライト入力を求める。
 * 呼び出し側の選択集合（この地物に属する場合のみ。FR-81 単一所有者、
 * {@link HandleSelectionInput.ownerFeatureId} を参照）と、現在のセッションがドラッグしている頂点を
 * 合わせる。
 *
 * 単一頂点の編集ドラッグ（`VertexMove` と、カーソル下で生成中の `EdgeAdd` 頂点）は U22 の選択集合を
 * 経由せず、移動中の頂点は一時的な {@link DragSession} の中にのみ存在する（教訓 5.22）。
 * そのためセッションの `draggedVertexId` から読み取る。これは `beginDrag` が「この操作はどの頂点を
 * 動かすか」を定める単一の真実源であり、吸着や共有化候補でも同じフィールドを使っているため、
 * ツールごとに計算し直さない（二重実装禁止、教訓 5.29）。
 * `FeatureMove` は個別の頂点を動かさない（形状全体が移動し、プレビュー輪郭がすでに
 * 表示される）ため、このフィールドは `undefined` となり何も追加しない。
 * 追加する頂点がある場合のみ新しい集合を返す。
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
  // FR-80: この操作で動かしている頂点すべてにリングを付ける。
  // 対象は、つかんだ頂点と連動して動く頂点であり、`movingVertexIds` から取得する。
  // この和集合は、エッジ滑りや吸着の障害物フィルタ、および `moveDraggedVertexSet` を通じた
  // プレビュー位置の計算元と同じである。そのため、実際に移動中でプレビュー位置に描画されている
  // 頂点にだけオレンジ色のリングが表示される（単一真実源、教訓 5.29）。
  const dragging = new Set<VertexId>(base.draggingVertexIds ?? []);
  for (const id of movingVertexIds(live)) dragging.add(id);
  return { ...base, draggingVertexIds: dragging };
}

// FR-30 の共有頂点の導出（共有頂点の視覚区別）は、FR-96 の右クリックメニューにおける「共有解除」の
// 表示制御および FR-33 の共有解除処理と共通の単一の真実源である。
// 見た目の印、メニューの表示条件、共有解除の対象がずれないよう、
// `shared-vertex-derivation.sharedVertexIdsFor` に切り出している（教訓 5.29、二重実装禁止）。
// 詳細はそのモジュールを参照すること。

/**
 * 現在の歴上点におけるアクティブ地物の編集ハンドルとドラッグ中プレビューの描画要素を生成する（HB3-9
 * / HB3-4 / FR-87 / FR-88）。アクティブ地物が無い場合、または `time` 時点でアクティブ地物が
 * 存在しない場合（消滅または削除済み）は、いずれも編集不可のため空配列を返す（受け入れ基準: 非
 * 存在は描画指示に現れない、教訓 5.18）。
 *
 * `session` がアクティブ地物をドラッグ中のセッションである場合（HB3-4）、プレビュー用の頂点位置を
 * 使ってハンドルとプレビュー輪郭を計算する。これにより、頂点や地物が毎フレームカーソルに追従し、
 * 確定時に位置が飛ばない。移動計算には確定時のスナップショットと同じドメイン層の `move` ヘルパーを
 * 使う（単一の move 規則、教訓 5.30）。`session` が無い場合や別の地物を対象としている場合は、
 * 確定済みの位置を描画する（静的なハンドル層、HB3-9）。
 *
 * 地物と頂点ストアは、レンダラーや当たり判定と共通の `resolveDisplayFor` から取得するため、
 * ハンドルは描画された頂点と正確に一致する（教訓 5.29）。
 * 世界座標から画面座標への固定サイズ投影（FR-17）はレンダラー側で行う。
 *
 * FR-110 表示上限（`vertexMarkerCap`）: 頂点ごとの編集ハンドルは頂点数に応じて処理負荷が増える。
 * そのため、地物の頂点数が `cap` より大きい場合、または `cap === 0` の場合は、
 * 頂点ハンドル・辺ハンドル・ドラッグ中プレビュー輪郭をまとめて抑制する。
 * 先頭から N 件だけを切り出すのではなく、しきい値で全体を抑制する方式である。
 * 例外として、選択中またはドラッグ中の頂点は件数が選択サイズで抑えられるため、
 * 上限の規約により別経路で対象外となる（`domain/selection/visual.ts` を参照）。
 * 本関数は、この設定を実際に適用する箇所である。ドメイン層の分類関数 `domain/selection/visual.ts`
 * は地物側のみを判定する（B2）。`cap === undefined` の場合は無制限とする。
 * 呼び出し側は `appSettings.vertexMarkerCap` を渡す（単一の真実源は U16）。
 * 既定値の上限（2000）では通常の地物は影響を受けず、極端に大きい形状だけが抑制対象になる。
 * 地物単位の選択や移動（feature-move）は別経路であり、この上限検査の影響を受けない。
 *
 * FR-80 / FR-82 選択頂点ハイライト: `selection` で選択中および複数ドラッグ中の頂点を指定すると、
 * 対応するハンドルに外側のハイライトリングを描画する。以前はこのビルダーが選択情報を受け
 * 取っておらず、頂点を選択しても画面に変化がなかった（実機検証: 選択前後の接写が画素一致）。
 * `domain/selection/visual` に分類処理はあったが、描画側から呼ばれていなかった（教訓 5.7、
 * HB3-9 と同型の不具合）。リングは塗りとは別の描画要素として重ねるため、FR-30 の共有頂点のアンバー
 * 色が下に残る（共有と選択の両方を判別できる）。単一頂点のドラッグ中リングはここで `session` から
 * 導出するため、常にプレビュー中のハンドル位置と一致する。
 * `selection.ownerFeatureId`（FR-81）により、所有者のハンドルにだけリングを付けるため、
 * 隣接する地物で共有頂点が選択されていても、こちら側にはリングを付けない。
 *
 * FR-82 頂点選択コンテキスト地物: 頂点選択の所有者がアクティブ地物ではない場合（U22 の頂点分岐では
 * アクティブ地物へ昇格させず、アクティブ地物が無い場合は以前は一切何も描画されなかった）、
 * 所有地物には次の 2 つを描画する。1 つ目は形状を囲む「点線アウトライン」、
 * 2 つ目は頂点ハンドルである。選択された頂点にはリングを付ける。辺ハンドルは描画しない。
 * FR-87 では辺の中点をつかめるのはアクティブ地物だけと決まっているため、描画すると「描画
 * ==ヒット」に反する。アクティブ地物は頂点選択の所有者であっても点線アウトラインを描画しない（合成
 * 規則: 選択スタイル優先。FR-82 の 2 つの状態は 1 つの地物に重ねない）。
 *
 * `(root, time, activeFeature, displayControl, session, style, previewStyle, cap, filter, selection, contextOutlineStyle)` に対する純粋関数である。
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
  // FR-82 頂点選択コンテキスト地物: このレイヤーで描画する可能性がある 2 つ目の地物。
  //
  // 理由（敵対レビュー HIGH、実バグ）: U22 の `HIT_KIND.Vertex` 分岐は、頂点の所有者を意図的に
  // `activeFeature` へ昇格させない（FR-82 では「頂点選択コンテキスト地物」をアクティブ地物とは別の
  // 状態として定義している）。また、実行時の当たり判定はアクティブ地物に限らず、
  // 描画されているすべての地物の頂点に対してヒットを返す。
  // そのため、セッションの最初のクリックでいきなり頂点を選ぶと
  // `activeFeature === null, vertexOwner = A` の状態になり、本ビルダーは即座に空配列を返していた。
  // 結果として、ストアには選択が記録されているのに、画面上には何も表示されない不具合になっていた。
  //
  // そのため、頂点選択の所有者がアクティブ地物でない場合にも、その所有者の頂点ハンドルだけを
  // 描画する。辺ハンドルは意図的に除外する。FR-87 では辺の中点をつかめるのはアクティブ
  // 地物だけなので、ここに辺ハンドルを描画するとつかめないハンドルが表示され、
  // 「描画==ヒット」が崩れる。頂点ハンドルにはそのような非対称性がなく、描画されているすべての
  // 地物の頂点がつかめるため、この扱いで整合が保たれる。
  //
  // どの地物が対象かはここ独自では決めず、FR-82 の単一の分類関数 `classifyFeatureHighlights`
  // （`domain/selection/visual.ts`）に問い合わせ、`Context` とマークされた地物を取得する。
  // 以前は、分類関数がドメイン層にあるにもかかわらず一度も呼ばれておらず、このビルダーが
  // 「オーナーが active でないなら文脈地物」を独自に再計算していた（教訓 5.7、二重実装禁止）。
  // 現在は点線アウトライン、頂点選択コンテキスト地物のハンドル、分類結果が 1 つの判定でそろう。
  const contextOwner = contextFeatureOf(activeFeature, selection);
  // 頂点は、選んでいる地物に限らず、描かれているどの地物のものもつかめる。選んでいない地物の頂点を引いている間は、
  // その地物も作成中の形で描く。描かないと、離した瞬間に初めて形が変わって見える（B869）。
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
        // 引いている地物は上で描いた。ここでは確定済みの位置だけを描画し、プレビュー輪郭やセッション
        // 由来のドラッグ中リングは出さない。
        session: null,
        style,
        previewStyle,
        cap,
        selection,
        includeEdges: false,
        view,
        // FR-82 本体: 頂点選択コンテキスト地物であることを示すため、形状を点線
        // アウトラインでなぞる。アクティブ地物には付かない。`contextFeatureOf` を参照すること。
        contextOutline: contextOutlineStyle,
      }),
    );
  }

  // 描画順はフレーム単位で決める（教訓 5.14、敵対レビュー MEDIUM の実バグ）。
  //
  // すべての地物について、形状をなぞる線（FR-82 の点線アウトライン、HB3-4 のドラッグ中プレビュー
  // 輪郭）を先に描画し、その後にすべてのハンドルを描画する。
  // 地物ごとに自分の輪郭をハンドルの下に置くだけでは不十分だった。
  // 地物単位で描画要素を追加していたため、コンテキスト所有地物 B の点線アウトラインがアクティブ地物
  // A のハンドル群の上に重なっていた。「A がアクティブで B の頂点を選択している」状態は、
  // FR-30 の共有頂点で A と B が接しているまさにその場面である。
  // そのため B の輪郭が A のハンドルが乗る共有境界上を走り、幅 2px の点線が操作対象のハンドルを横
  // 切っていた。つかめるハンドルは常にこのレイヤーの最前面に保つ必要がある（描画==ヒットの
  // 可読性）。
  const out: DrawPrimitive[] = [];
  for (const part of parts) out.push(...part.under);
  // B71: 共有辺で隣接する地物の輪郭も、プレビューとして一緒に曲げて描画する。
  // 輪郭のみを描きハンドルは出さないため、描画==ヒットを保つ。
  // フィルタで非表示になっている隣接要素は描画しない。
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
 * 「動かす」ツールで地物をドラッグしている間のプレビューだけを描画する（裁定 2026-11-01）。
 * 「動かす」ツールでは頂点ハンドルを描画しないため、{@link buildActiveFeatureHandlePrimitives} は
 * 通らない。線で輪郭をなぞるだけなので、頂点ハンドルの表示上限（FR-110）は適用しない。
 * その理由は {@link featureHandleParts} の注記と同じである。
 * ドラッグしていない場合、対象が別の地物の場合、または非表示の場合は空配列を返す。
 *
 * 集約地物をドラッグしている間は、配下の末端地物すべての輪郭と、移動しない頂点の印を描画する。
 * 詳細は {@link aggregateMovePreviewPrimitives} を参照すること。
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
 * 集約地物のドラッグ中のプレビューを生成する。移動する頂点は移動先に、移動しない頂点は元の位置に
 * 置いた輪郭を描画するため、形状の変化がそのまま分かる。移動しない頂点には印を表示する。
 * 印の数が上限を超える場合は印を省略するが、FR-110 と同じ理由で輪郭は省略しない。
 * 頂点ストアは計画が保持する小さいものを使い、毎フレームすべての頂点をコピーしない。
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
 * FR-82 の頂点選択コンテキスト地物として描画すべき地物の ID を返す。
 * 該当するものがなければ null を返す。
 *
 * 判定はドメイン層の分類関数 `classifyFeatureHighlights` に委譲し、
 * {@link FEATURE_HIGHLIGHT.Context} と分類された ID を選ぶ。
 * 対象は、空でない頂点選択を持ち、かつアクティブ地物ではない所有者である。
 * アクティブ地物は Active としてのみ扱い、その上に点線アウトラインを重ねない（合成規則: 選択
 * スタイル優先）。規則をドメイン層に置くことで、描画するアウトラインと分類結果の食い違いを防ぐ
 * （教訓 5.29）。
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
  /**
   * FR-87 の辺ハンドル（頂点追加用）。アクティブ地物にのみ表示する。
   * 詳細は呼び出し側を参照すること。
   */
  readonly includeEdges: boolean;
  /**
   * FR-82 点線アウトライン: 頂点選択コンテキスト地物の形状をなぞる際の描画スタイル。
   * undefined の場合はアウトラインを描画しない。アクティブ地物の経路では未指定とし、
   * 描画要素は従来と変わらない（教訓 5.18、未指定は名前付きの既定値として扱う）。
   */
  readonly contextOutline?: ContextOutlineStyle;
  /**
   * FR-110 視野内カウント: 現在のカメラと表示領域。渡された場合に使用する。
   * 詳細は {@link HandleView} を参照すること。
   */
  readonly view: HandleView | undefined;
}

/**
 * FR-110 のハンドル処理でフィルタリングに使う現在のカメラと表示領域。
 * 表示領域内の頂点だけを描画し、上限値 `cap` も表示領域内の個数に適用する。
 * コンポジションルートから合成のたびに渡される。フレーム合成と同じカメラと表示領域を使うため、
 * フィルタ後の集合と描画フレームは食い違わない。未指定の場合（既存の呼び出し側やテスト）はフィルタ
 * リングを行わず、従来通り地物の総頂点数に上限を適用する。
 */
export interface HandleView {
  readonly camera: Camera;
  readonly viewport: Viewport;
}

/**
 * 表示領域の周囲に設ける余白（単位: CSS px）。この範囲内のハンドルは表示対象とみなす。
 * 中心が画面に入る前から、円盤やリングが画面端に掛かるハンドルを描画するためである。
 * 半径、リング、線幅を十分に覆う値にしている。
 */
const HANDLE_VIEW_MARGIN_PX = 32;

/**
 * {@link EditHandles} の集合を、`view` の表示領域内に見えるハンドルだけに絞り込む（FR-110 視野内
 * カウント）。世界座標上の基準点を投影したとき、いずれかの周回の複製で余白込みの表示領域内に入れば
 * 残す。FR-07 の無限横スクロールに対応するため、レンダラーのクリッピングと同じ
 * `wrapTurnsForLonSpan` を使い、日付変更線付近でフィルタ結果と描画結果を一致させる。
 * 選択中やドラッグ中でリングが付く頂点は、表示領域外でも常に残す。
 * 常に装飾する規約（`domain/selection/visual.ts`）がこのフィルタより先に決まっており、
 * 件数も選択サイズで抑えられるためである。
 */
function filterHandlesToView(
  handles: EditHandles,
  view: HandleView,
  highlight: HandleHighlightInput,
): EditHandles {
  const { camera, viewport } = view;
  // 画面に映り得るすべての経度に対する周回数の候補を、頂点ごとではなく 1 回だけ計算する。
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
 * 1 つの地物分の描画要素を、描画順の階層ごとに分割したもの。
 * `under` は形状をなぞる線（FR-82 の点線アウトライン、HB3-4 のドラッグ中プレビュー輪郭）、
 * `handles` はつかめるハンドルである。呼び出し側はすべての `under` を出力してからすべての `handles`
 * を出力する。地物単位の順序ではこれを表現できないため、この分割を設けている。
 * 詳細は {@link buildActiveFeatureHandlePrimitives} の描画順の注記を参照すること。
 */
interface FeatureHandleParts {
  /** 形状をなぞる線。すべての地物のハンドルより下層に描画する。 */
  readonly under: readonly DrawPrimitive[];
  /** つかめる対象（頂点ハンドルおよび辺ハンドル）。常に最上層に描画する。 */
  readonly handles: readonly DrawPrimitive[];
}

const NO_PARTS: FeatureHandleParts = { under: [], handles: [] };

/**
 * 解決済みの表示データに含まれる 1 つの地物について、ハンドル、ドラッグ中プレビュー、
 * および FR-82 アウトラインの描画要素を生成し、{@link FeatureHandleParts} に分けて返す。
 * フィルタで非表示の場合、解決した歴上点で存在しない場合、または描画するものが無い場合は、
 * `under` と `handles` の両方を空にする（教訓 5.18、非存在でクラッシュさせない）。
 */
function featureHandleParts(
  resolution: DisplayResolution,
  filter: FilterState,
  featureId: FeatureId,
  options: FeatureHandleOptions,
): FeatureHandleParts {
  // FR-113（Codex F2、多層防御）: 表示フィルタで非表示にした地物にはハンドルを描画しない。
  // 選択状態の修復が未実行でも、描画==ヒットの不変条件により非表示の地物にハンドルは出ない。
  // フィルタが無効な場合は常に表示扱いとなり、挙動も計算コストも変わらない。
  if (!isFeatureVisibleUnderFilter(resolution, filter, featureId)) return NO_PARTS;
  const { vertices } = resolution;
  // `time` 時点で有効な地物の中から対象を取得する。点情報と線情報は `features` にある。
  // 末端地物と集約地物は描画経路が既に構築した `areaFeaturesById` にも登録されているため、
  // 再度の O(n) 走査を避けてそれを再利用する。
  const committed = committedFeature(resolution, featureId);
  if (committed === undefined) return NO_PARTS;

  // HB3-4: この地物をドラッグ中の場合は、移動後の形状をプレビューする。
  // セッションの対象がこの地物である場合のみ適用し、別の地物の古いセッションが混入するのを防ぐ
  // （教訓 5.6）。プレビュー用の頂点ストアと地物データは、ハンドルと輪郭の両方に渡す。
  // これにより、操作対象と形状の両方が移動に追従する。
  const { session } = options;
  const live = session != null && session.target.featureId === featureId ? session : null;
  // FR-87: EdgeAdd のドラッグでは、確保された新規 ID が ID リストに挿入されるため地物データ自体も
  // 変化する。これを反映しないと、ハンドルにも輪郭にも新しい頂点が表示されない。
  const pressed = live === null ? undefined : pressedEdgeOf(committed, live, vertices);
  const { feature, vertices: previewStore } =
    live === null
      ? { feature: committed, vertices }
      : draggedShape(previewFeature(committed, live, vertices, pressed), vertices, live, pressed);

  // `computeHandles` は集約地物（自身に形状を持たない、FR-35）に対して `EMPTY_HANDLES` を返し、
  // 末端地物・点情報・線情報に対しては実際のハンドルを返す。
  // いずれの場合も同じ描画ビルダーへ渡すため、集約地物は単にハンドルを描画しないだけになる。
  const all = computeHandles(feature, previewStore);
  const highlight = highlightFor(options.selection, live, featureId);
  const unfiltered: EditHandles = options.includeEdges
    ? all
    : { vertices: all.vertices, edges: [] };
  // FR-110 視野内カウント: コンポジションルートから現在のカメラと表示領域が渡された場合、
  // 余白込みの表示領域内にあるハンドルだけを構築し、上限値 `cap` に対してもその個数だけを数える。
  // これにより、数万頂点を持つ巨大な地物でも、拡大して表示領域内の頂点数を上限未満にすれば
  // 編集できるようになる。画面外の頂点にも 1 回ずつの投影と判定（1 頂点あたり数十 ns の算術
  // 計算のみ）は発生するが、上限で抑える対象は表示数 O(visible) に比例する描画要素の構築と描画
  // 処理である。カメラと表示領域が未指定の場合（既存の呼び出し側やテスト）は従来通り、
  // 総頂点数に上限を適用する。
  const handles: EditHandles =
    options.view === undefined
      ? unfiltered
      : filterHandlesToView(unfiltered, options.view, highlight);

  // FR-110 の表示上限（vertexMarkerCap）は性能上の検査である。
  // 地物の頂点数が `cap` より多いときは、FR-79 形式の「全頂点ぶんのハンドル」を、
  // 辺ハンドルとドラッグ中のプレビューの輪郭ごと一括で非表示にする。
  // 頂点数は頂点ハンドル 1 つにつき 1 と数える。これはしきい値による切り替えであり、
  // 先頭 N 件の切り出しではない。そのため `cap === 0` ならすべて非表示になり、
  // `cap === undefined` なら無制限になる。
  //
  // 例外（敵対レビュー MEDIUM、実バグ）として、選択中とドラッグ中の頂点は残す。
  // 上限の仕様は、FR-79 の全頂点マーカーのみを制御することと、「選択済み頂点とドラッグ中頂点は別
  // 経路なので cap に関係なく常にスタイルされる」ことである。
  // ここでそれらを落とすと仕様と矛盾し、巨大な地物の編集が見えなくなる。
  // 当たり判定には上限が掛からないため頂点を掴んでドラッグできるのに、画面上の反応が一切
  // 出なくなるためである。残す頂点の数は選択数に収まるため、性能保護という上限の目的は保たれる。
  //
  // FR-82 の点線アウトラインは `under` の描画要素である。
  // 呼び出し側は、すべての地物の `under` をすべての地物のハンドルの下に描画する。
  // これは教訓 5.14 の描画順に従い、現在はフレームごとに決まる。
  // 詳細は {@link buildActiveFeatureHandlePrimitives} を参照。
  //
  // FR-113 の薄表示は、編集用の表示要素には適用しない（敵対レビュー MEDIUM への裁定）。
  // フィルタで薄表示になった地物の本体は、`verdict.opacity` で描画される。
  // これは `committed-features.ts` が色に焼き込む。しかし、この輪郭は、この層のハンドル、リング、
  // 共有頂点の塗りと同様に元の濃さで描画する。FR-113 で掴める対象は不透明度ではなく
  // `verdict.visible`（`filtered-display.isFeatureVisibleUnderFilter`）で決まるため、
  // 薄表示の地物の頂点も通常どおり掴める。どの地物を掴んでいるかを示す唯一の印を 0.25 まで
  // 薄くすると、`86948d7` と後述の FR-110 の上限例外で解消した「どの地物を掴んでいるのか
  // 分からない」状態が再発する。この挙動はテストで固定されている。
  //
  // また、この輪郭は後述の FR-110 の上限の対象外である。上限が防ぐのは頂点数に比例する処理であり、
  // 具体的には頂点ごとのハンドル描画要素の生成である。一方、この輪郭はリングごとに折れ線 1
  // 本であり、確定済みの形状が同じ地物に対して毎フレーム行っている描画処理と同じ規模である。
  const under: DrawPrimitive[] =
    options.contextOutline === undefined
      ? []
      : buildContextOutlinePrimitives(feature, previewStore, options.contextOutline);

  // FR-110 の `cap` は「表示上限」である。`view` があるときは、視野内に入る頂点ハンドルの数に
  // 適用する。ズームインして視野内の数が `cap` を超えなくなれば、巨大な地物も編集できる。
  // `view` が無い従来の経路では全頂点数に適用し、挙動は変わらない。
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

  // ドラッグ中のプレビューの輪郭も形状をなぞる線であるため、`under` に加える。
  // これにより、掴める対象は、この地物だけでなくフレーム内のすべての輪郭より手前に表示される。
  if (live !== null) {
    under.push(...buildEditPreviewPrimitives(feature, previewStore, options.previewStyle));
  }
  const out: DrawPrimitive[] = [];
  if (hasHandles) {
    // FR-30: 共有頂点の ID 集合を渡し、2 つ以上の形状参照から参照される頂点が専用の
    // `sharedVertexFill` で描画されるようにする。対象となるのは、この地物と隣接する地物、
    // またはこの末端地物の 2 つのリングで共有される頂点である。
    // この集合は同じ解決結果から導き出し、参照の同一性でキャッシュしているため、
    // 見た目と連動移動の挙動が完全に一致する（単一真実源）。
    //
    // FR-80/82: 選択およびドラッグ中の強調表示は、独立したリングとして重ねる。
    // そのため、共有頂点かつ選択中の頂点は両方の状態として判別できる。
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
 * 増分 8A（V9 / 設計書 §H.5「次の一手をボタンにする」）: 現在選択している地物の頂点の印が、
 * 上限によって非表示になっていないかを判定する。非表示になっていれば、視野内で数えた頂点数と上限を
 * 返す。表示されている場合や、上限が掛からない場合、地物が無い場合、隠れている場合は null を返す。
 *
 * 数え方は {@link featureHandleParts} の上限判定と同じ入力、同じ順序である。
 * 表示の絞り込みで隠れていれば数えず、`computeHandles` を呼んで視野内に絞り込み、上限と比較する。
 * 選択中の頂点は視野外でも残す。「理由を出しているのに印が出ている」や「印が無いのに理由が
 * 出ない」といった食い違いは、`active-feature-handles.cap-status.test.ts` が描画結果と突き合わせて
 * 検証する（教訓 5.29）。上限の判定はドラッグで変わらないため、ドラッグ中のプレビューは参照しない。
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
