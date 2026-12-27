// U40・U24・U10 を接続するモジュールである。ライブ編集セッションのエッジ滑りおよび吸着の軽量パスに
// 渡す、フレームごとの近傍候補クエリ（`neighboursAt`）を提供する（受け入れ基準6 / 12、診断 HB3-20、
// 教訓 5.7「ロジックがあっても UI から呼ばれず機能しない」）。
//
// このファイルが必要な理由:
// `createEditSessionPort` は既に `constrainSlide`（排他）と `decideSnap`（吸着）を実行している。
// またリリース時の処理は、`buildEditSnapshot` に組み込まれた `decideSharePairAtRelease` で有効な
// 吸着を共有頂点ペアへ昇格させている。しかし `App.tsx` のコンポジションルートは、
// それらの処理に必要な 3 つの依存（`neighboursAt`、`worldToScreen`、`snapDistancePx`）を意図的に
// 渡していなかった。そのためアダプターはプレビュー表示だけの移動にフォールバックし、
// ドラッグ中の頂点が隣接する末端地物を突き抜け、隣接する境界頂点へ吸着したり
// 共有したりすることがなかった。エッジ滑りと吸着の規則はドメイン層に実装されて単体テストも
// 通っていたが、UI からは到達不能だった。これは HB3 全体で扱った教訓 5.7 と同じ構造の問題である。
//
// このモジュールは、現在の歴上点で解決された確定済みのドメイン状態を、1 フレームのドラッグ用の
// {@link SlideSnapNeighbours} に変換する単一の規則を管理する。
// - edges: プレビュー位置の付近にある他の末端地物の境界辺である。
//   `constrainSlide` の衝突判定に使う（FR-28）。
// - candidates: それらの末端地物のポリゴンである。t=0 や端点での点とポリゴンの包含判定に使う
//   （FR-28、FR-89）。
// - snapCandidates: プレビュー位置の付近にある他の地物の確定済み頂点である。
//   `decideSnap` の画面座標距離による共有頂点判定に使う（FR-31）。
// - containment: ドラッグ中の頂点が自身の地物の穴または飛び地の頂点である場合に、
//   その頂点が内側に留まるべき親領土である（FR-89）。
//
// 障害物として扱うもの（HB4-2、D56）:
// このフレームで静止している形状だけを障害物とする。ドラッグ対象の地物を除外するだけでは
// 不十分である。FR-30 では頂点を ID で共有するため、ドラッグ中の頂点を参照する隣接する地物も一緒に
// 変形する。その接続辺は壁ではない。また確定済みの輪郭はドラッグ開始と同時に古くなる。
// それらを `constrainSlide` に渡すと、頂点が共有されている自分自身の境界線に沿って滑ってしまう。
// これがユーザーから報告された「自辺に滑る」不具合である。
// そのため除外の規則は地物 ID ではなく頂点ごとの ID で判定する。
// 座標ではなく ID を使うのは、異なる 2 つの頂点が同じ座標に存在して実際に静止している場合があり、
// そこでは FR-28 に従ってエッジ滑りを働かせる必要があるためである。
// また日付変更線をまたぐと、座標が保存された代表値から ±360° ずれることもある。
// 変形する隣接末端地物を丸ごと捨てるわけではない。動かない辺はすべて壁として残し、
// 静止した部分で FR-28 を守り続ける。失うのは点とポリゴンの包含判定用の候補ポリゴンだけである。
// ドラッグ中の頂点自身が輪郭の頂点に含まれるため、確定済みの古い輪郭でもプレビューの輪郭でも
// 「ドラッグ中の頂点が内側にあるか」を正しく判定できない。詳細は候補の組み立て処理を参照すること。
//
// U10 の RBush（{@link SpatialIndex}）で候補を絞り込むため、5,000 個の末端地物を持つ
// プロジェクトでもフレームごとに全地物を走査することはない（教訓 5.3 / 5.4）。
// プレビュー位置を囲む検索矩形を世界座標の吸着距離と余白だけ広げ、近くの末端地物だけを選ぶ。
// 辺・候補ポリゴン・吸着候補に変換するのは選ばれた地物だけである。
//
// 純粋でテスト可能な構成にしており、React・ストア・レンダラーをインポートしない。
// 呼び出し側は、現在のドメインルート・歴上点・世界座標での吸着余白（画面座標の吸着距離を現在の
// カメラから換算した値）を渡す。当たり判定・描画・スナップショットと同じライブ参照ヘルパーで形状を
// 解決する。これによりエッジ滑りの対象、描画される形、確定される形が一致する（単一真実源、
// 教訓 5.29）。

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
import { shapeCirclesWorld, type Ring } from '../../domain/ring';
import type { RingId, VertexId } from '../../domain/ids';
import { getVertex, type VertexStore } from '../../domain/vertex';
import { quantizeCoordinate } from '../../domain/geometry/quantize';
import { leafShapePieces, resolveShapePieces } from '../../domain/hierarchy/resolve-shape';
import { expandBBox, multiPolygonBBox, type BBox } from '../../domain/spatial/bbox';
import { SpatialIndex, type IndexEntry } from '../../domain/spatial/rtree';
import { complete, completeEquals, type CompleteTimePoint } from '../../domain/time/time-point';
import { featuresAt, verticesAt } from '../live-lookup';
import { continuousCorners } from '../../domain/world-ring/pole-corner';
import { circlingWalls, type WallVertexIds } from './circling-walls';

/** 近傍クエリが参照する実行中のドメインコンテキストである。フレームごとに最新の状態を読む。 */
export interface NeighboursContext {
  /** 現在の確定済みドメインルートである。単一真実源として扱う（技術方針 2.3）。 */
  readonly getRoot: () => DomainProject;
  /** 形状を解決する現在の歴上点である（FR-57）。 */
  readonly getTime: () => TimePoint;
  /**
   * 現在のズーム倍率における吸着距離を世界座標の単位で表した値である。
   * 外接矩形のすぐ外にありながら画面上の吸着距離の内側にある頂点を候補から漏らさないよう、
   * 検索矩形を広げるためだけに使う。実際の吸着判定は画面座標で行う（`decideSnap`、FR-31）。
   * これは保守的な事前絞り込みの余白であり、吸着の規則そのものではない。
   * 有限でない値や負の値のときは余白を付けない。
   */
  readonly snapWorldMargin: () => number;
}

/**
 * 現在のドラッグのフレームで一緒に動く頂点の ID の集合である（HB4-2、D56）。
 *
 * ドラッグ操作に連動して動く境界は静的な障害物ではないため、`constrainSlide` に障害物として
 * 渡してはならない。FR-30 ではドラッグ中の頂点を隣接する地物と ID で共有するため、
 * 隣接する地物の接続辺も一緒に動く。別の地物に属するかどうかを調べるだけでは不十分であり、
 * 除外の判定は頂点ごとに ID で行う必要がある。
 *
 * 判定には常に ID を使い、座標は使わない。異なる 2 つの頂点が同じ座標に存在しても、
 * 共有されていなければ隣接する地物は実際に静止している。
 * その場合は FR-28 に従ってエッジ滑りを働かせる必要がある。
 * また日付変更線をまたぐと、座標が保存された代表値から ±360° ずれることがある。
 * ドラッグしたときにこの点が動くかどうかを示すのは ID だけである。
 */
type MovingVertexIds = ReadonlySet<string>;

/**
 * 辺に頂点を追加するドラッグ（B71）のための組である。追加する頂点はまだどのリングからも
 * 参照されていない ID を持つため、{@link MovingVertexIds} では隣接する共有辺を壁から外せない。
 * 確定時には、両端の辺を参照するすべてのリングに同じ頂点が入る（`applyEditProposal` の
 * `edgeInsert`）。そのため両端がちょうどこの組の辺だけを変形する辺として扱う。
 * 両端の ID を移動集合に加える近道は、隣接する辺まで壁ではなくなるため採らない。
 */
interface EdgeAddPair {
  readonly startVertexId: VertexId;
  readonly endVertexId: VertexId;
  readonly newVertexId: VertexId;
}

/** 2 つの頂点 ID が、ちょうど追加対象の辺の両端の組であるかを判定する。向きは問わない。 */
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

/**
 * ポリゴン片のどれかのリングが、追加対象の辺の両端を連続して参照しているかを判定する（B71）。
 * 該当する片はドラッグに伴って変形する。
 */
function pieceHasEdgeAddSharedEdge(
  polygonVertexIds: readonly WallVertexIds[] | undefined,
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

/**
 * 空の移動頂点集合である。地物全体の移動やドラッグ頂点がない場合など、何も除外しないときに使う。
 */
const NO_MOVING_VERTICES: MovingVertexIds = new Set<string>();

/**
 * 解決済みの 1 つのリングから、エッジ滑り判定用の境界辺を返す。
 * 移動中の頂点に接続する辺は除外する（HB4-2）。`vertexIds` は `ring` と同じ並びで対応しており、
 * 同じ添字の要素が同じ頂点を指す。`vertexIds` が無いときはどの辺が動くか判別できないため、
 * 以前と同じくすべての辺を残す。
 *
 * `edgeKey` には元のリングの添字を使う。辺を除外しても残った辺の番号は振り直さないため、
 * 強調表示のキーはフレームをまたいでも同じ辺を指す。
 */
function ringEdges(
  featureId: string,
  ringTag: string,
  ring: GeoRing,
  vertexIds: WallVertexIds | undefined,
  moving: MovingVertexIds,
  edgeAddPair?: EdgeAddPair,
): BoundaryEdge[] {
  const edges: BoundaryEdge[] = [];
  const n = ring.length;
  if (n < 2) return edges; // 辺を構成するには頂点が 2 個以上必要である。
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n; // 先頭頂点を繰り返さない暗黙の閉路である。
    const a = ring[i]!;
    const b = ring[j]!;
    const aId = vertexIds?.[i];
    const bId = vertexIds?.[j];
    // 一周の面を極までふさぐ辺は、本物の境ではないので壁にしない（`circling-walls.ts`）。
    if (vertexIds !== undefined && (aId === undefined || bId === undefined)) continue;
    // ドラッグ操作と一緒に動く辺は、このフレームでは障害物ではない。
    if ((aId !== undefined && moving.has(aId)) || (bId !== undefined && moving.has(bId))) {
      continue;
    }
    // B71: 追加する頂点が入る共有辺は隣接する地物でも変形するため、壁として扱わない。
    // 隣接する辺は壁のまま残す。
    if (isEdgeAddSharedEdge(aId, bId, edgeAddPair)) continue;
    // 頂点の ID はここで消費し、出力する辺には意図的にコピーしない。
    // `constrainSlide` の前提は、渡されたすべての辺が実際の障害物であることである。
    // 読まれない ID を辺に持たせると、下位の層が変形する候補と静的な候補を区別できると将来の保守
    // 者が誤解する恐れがある。下位の層は区別できないし、区別する必要もない。
    // 除外はこの呼び出し側の責務であり、ここで行う。
    edges.push({ featureId, edgeKey: `${ringTag}:${i}`, a, b });
  }
  return edges;
}

/** 解決済みポリゴンの外周と穴にあるすべての境界辺を返す。キーはリングごとに振る。 */
function polygonEdges(
  featureId: string,
  polyIndex: number,
  polygon: GeoPolygon,
  polygonVertexIds: readonly WallVertexIds[] | undefined,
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
 * 現在の歴上点における末端地物の解決済みポリゴン片と、それに対応する頂点 ID の配列を返す。
 * 解決できない場合は `undefined` を返す。点情報・線情報・解決不能な形状は、
 * エッジ滑りや包含判定に使う形状を持たない。存在しないことは例外ではなく空の値で表す（教訓 5.18）。
 *
 * 頂点 ID は `resolveLeafShape` が片を出力するのと同じグループ分けである {@link leafShapePieces}
 * から取る。そのため `vertexIds[p][r][i]` は構造上必ず `polygons[p][r][i]` の座標に対応する
 * 頂点になる。ずれやすい別系統のグループ分けは作らない（単一真実源、教訓 5.29）。
 */
function resolveTerminalGeometry(
  feature: Feature,
  store: VertexStore,
): { polygons: readonly GeoPolygon[]; vertexIds: readonly (readonly WallVertexIds[])[]; ownedVertexIds: ReadonlySet<string> } | undefined {
  if (feature.kind !== FEATURE_KIND.Leaf) return undefined;
  const pieces = leafShapePieces(feature.shape);
  if (pieces === undefined) return undefined;
  // 既に得たグループ分けを使って解決する。ここで `resolveLeafShape` を呼ぶと、
  // すべての末端地物で `leafShapePieces` が二重に実行される（HB4-2 review #4）。
  const circling = shapeCirclesWorld(feature.shape) ? circlingWalls(feature, store) : undefined;
  const polygons = circling?.polygons ?? resolveShapePieces(pieces, store);
  if (polygons === undefined) return undefined;
  const vertexIds = circling?.vertexIds ?? pieces.map((piece) => piece.map((ring) => ring.vertexIds));
  const ownedVertexIds = new Set<string>();
  for (const piece of pieces) {
    for (const ring of piece) {
      for (const vid of ring.vertexIds) ownedVertexIds.add(vid);
    }
  }
  return { polygons, vertexIds, ownedVertexIds };
}

/**
 * このフレームで動く各頂点の位置を、ID をキーとして保持するマップである（FR-80）。
 * ライブプレビューのストアや確定時のスナップショットと同じ `moveDraggedVertexSet` で構築する。
 * これにより制約の計算に使う形状は、描画や確定に使われる形状と完全に一致する（単一真実源、
 * 教訓 5.29/5.30）。
 */
type MovingPositions = ReadonlyMap<string, WorldCoordinate>;

/**
 * プレビュー時点で再構築したリング集合である。解決済みリングに含まれる移動中の頂点を、
 * それぞれこのフレームにおける自身の位置へ置き換える（HB4-2、FR-80）。
 *
 * 置き換えは必ず頂点ごとに行い、すべての移動頂点を主頂点のプレビュー位置へまとめてはならない（FR-80
 * fix-forward）。複数頂点を選択した状態では、親リングに複数の移動頂点が含まれることがある。
 * 矩形選択では 1 つの末端地物の穴と領土の両方の頂点を同時に掴むのが普通である。
 * それらを主頂点のプレビュー位置へ一括で置き換えると 1 点につぶれ、自己交差や幅・面積が 0 の親
 * ポリゴンになって実際のドラッグ結果と食い違う。その結果 `constrainSlide` は実在しない形状に対して
 * ドラッグ点を分類する。交差が見つからずに押下位置で止まる（`pos = start` の代わりの処理）か、
 * 随伴頂点が実際の親領域の外へ出てしまう（FR-89 違反）。
 * そのため各頂点の位置は {@link MovingPositions} から取得する。
 *
 * この関数は、ドラッグ中の穴や飛び地の頂点を内側に留める親領域である {@link ParentContainment}
 * のためだけに使う。親リング自体が移動中の頂点を参照している場合（診断 H3）、
 * 親の境界もドラッグと一緒に変形する。そのため頂点が留まるべき壁は、確定済みの古い輪郭ではなく親の
 * 新しい輪郭である。
 *
 * {@link CandidateTerminal} のポリゴン構築には、現在は意図的に使っていない。
 * 変形する隣接末端地物が包含判定用のポリゴンを一切提供しない理由は、{@link createNeighboursQuery}
 * の候補組み立て処理を参照すること（HB4-2 review #1/#2）。
 *
 * マップ内の主頂点の位置は、あらかじめ世界座標の格子に丸めておく必要がある。
 * {@link constrainSlide} は点とポリゴンの内外判定のたびに判定対象を座標の格子に丸める。
 * 丸めていないプレビュー位置をリングへ差し込むと、ポリゴン自身の頂点が判定対象から最大で格子半マス
 * 分ずれる。その結果、厳密演算の述語は本来「境界上」と判定すべきところで「内側」または「外側」と
 * 返してしまう（HB4-2 review #1）。座標の格子は 1 つに統一する。
 * 随伴頂点は分類対象の点にならないため、確定時に配置される位置にあればよい。
 *
 * 差し替える各点は、リング側の ±360° の経度範囲のうち、置き換える元の座標に最も近い周回位置で表す。
 * これにより日付変更線の反対側に保存された隣接ポリゴンでも、360° 引き裂かれずに一貫した輪郭を保てる
 * （R3）。
 *
 * 動いた頂点が無い場合は、入力のポリゴンをそのままの参照で返す。
 * 移動頂点を参照しないリングが大多数を占めるため、フレームごとのメモリ確保を避けられる。
 */
function previewPolygon(
  polygon: GeoPolygon,
  polygonVertexIds: readonly WallVertexIds[] | undefined,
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
 * このフレームで動くすべての頂点の位置を返す。プレビューのストアや確定時のスナップショットと同じ
 * 規則（`moveDraggedVertexSet`）を使う。主頂点は `previewOnGrid` に置き、各随伴頂点は確定済みの
 * 位置に主頂点の移動量を加えた位置に置く（FR-80 同一ベクトル）。
 * 移動の実装を 1 つに統一し、全体で使い回す（教訓 5.29/5.30）。
 *
 * 辺への頂点追加のように主頂点の実体がまだ確定済みストアに存在しない操作でも、
 * 予約されたその 1 つの ID を `previewOnGrid` として返す。
 * これは FR-80 より前の振る舞いと同じである。既存のリングにはその ID が含まれないため、
 * 置き換えは起きない。地物全体の移動では移動頂点を指定しないため、空のマップを返す。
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
 * `p` を、`ref` に最も近い ±360° の経度の周回位置で表す。
 * 1 フレームのドラッグによる移動量はわずかなため、最も近い周回位置が常に意図した位置になる。
 * 差し込むプレビュー座標をリング本体と同じ周回位置にそろえるために使う（R3 日付変更線）。
 */
function alignedToBranch(p: WorldCoordinate, ref: WorldCoordinate): WorldCoordinate {
  const k = Math.round((ref.lon - p.lon) / LONGITUDE_PERIOD);
  return k === 0 ? p : { lon: p.lon + k * LONGITUDE_PERIOD, lat: p.lat };
}

/** ドラッグの前に頂点があった位置。辺に足す頂点は、辺の中点。押した点と同じ周の経度で返す。 */
function dragOrigin(session: DragSession, store: VertexStore): WorldCoordinate | undefined {
  const at = (id: VertexId): WorldCoordinate | undefined => {
    const p = getVertex(store, id)?.coordinate;
    return p === undefined ? undefined : alignedToBranch(p, session.start);
  };
  if (session.target.tool !== EDIT_TOOL.EdgeAdd) {
    return session.draggedVertexId === undefined ? undefined : at(session.draggedVertexId);
  }
  const a = at(session.target.startVertexId), b = at(session.target.endVertexId);
  if (a === undefined || b === undefined) return undefined;
  const near = alignedToBranch(b, a);
  return alignedToBranch({ lon: (a.lon + near.lon) / 2, lat: (a.lat + near.lat) / 2 }, session.start);
}

/** 線情報と末端地物が所有する世界座標の頂点を ID 付きで返す。点情報は頂点を共有しない。 */
function featureSnapCandidates(feature: Feature, store: VertexStore): SnapCandidate[] {
  const out: SnapCandidate[] = [];
  if (feature.kind === FEATURE_KIND.Line) {
    for (const vid of feature.vertexIds) {
      const v = getVertex(store, vid);
      if (v !== undefined) out.push({ vertexId: v.id, position: v.coordinate });
    }
    return out;
  }
  // 集約地物は独自の形状や頂点を持たない。領域は下位領域から算出され、下位領域は別の
  // 地物としてそれぞれの反復で処理される。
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

/** つかんだ頂点と、記録されている位置（押した点の周の経度）。 */
interface GrabbedVertex {
  readonly id: VertexId;
  readonly from: WorldCoordinate;
}

/**
 * 穴または飛び地のリングについて、解決済みの親リングから {@link ParentContainment} を構築する
 * （受け入れ基準6 第4項、FR-89）。
 *
 * 規則はエッジ滑りの包含ルールに対応する。穴リング上の頂点は、その穴が開けられた領土の内側に留まる
 * 必要がある。飛び地の領土リング（穴の内側に入れ子になった領土）上の頂点は、
 * その穴の領域の内側に留まる必要がある。親リング自身の閉路からポリゴンを組み立てる。
 * 外周は親リングそのものとし、親リングが持つ内側の穴はここでは抜かない。
 * 制約に必要なのは、頂点が越えてはならない直近の親の境界だけだからである。
 * 併せて、接線方向のエッジ滑り強調表示に使う辺も返す。
 */
function containmentFor(
  feature: LeafFeature,
  parent: Ring,
  parentRing: GeoRing,
  moving: MovingVertexIds,
  movingPositions: MovingPositions,
  grabbed: GrabbedVertex | undefined,
  edgeAddPair?: EdgeAddPair,
): ParentContainment {
  const parentRingId = parent.id;
  // HB4-2（診断 H3、文字通りの「自辺」のケース）: 親リング自体が移動中の頂点を参照している場合、
  // 親の境界もドラッグと一緒に動く。具体的には、穴リングが元の領土と境界で接している場合や、
  // FR-80 により掴んだ頂点の随伴頂点が親リング上にある場合である。
  // このときも他の末端地物と同じ頂点単位の規則を適用する。
  // 接続する親の辺は障害物から外し、親の輪郭は確定済みの古い形や主頂点へつぶれた形ではなく、
  // 各移動頂点をそれぞれの新しい位置へ動かしたプレビュー形状を使う。
  const parentIds: readonly (readonly VertexId[])[] = [parent.vertexIds];
  let polygon = previewPolygon([parentRing], parentIds, movingPositions);
  // 静止している壁の抽出には、元の対応する ID と座標の並びを使う。
  // 下の辺追加処理では作成中の点を 1 つ差し込むが、その共有辺は `ringEdges` で既に除外されている。
  // また他のすべての辺の添字は変更してはならない。
  const edges = ringEdges(feature.id, `parent:${parentRingId}`, polygon[0]!, parent.vertexIds, moving, edgeAddPair);
  // B71: 親リングが追加対象の辺の両端を連続して参照している場合、確定時には親リングにも同じ頂点が
  // 入る。親の輪郭へ作成中の点を差し込み、その辺は壁から外す（下の `ringEdges`）。
  if (edgeAddPair !== undefined) {
    const at = movingPositions.get(edgeAddPair.newVertexId);
    const ids = parent.vertexIds;
    const i = ids.findIndex((id, k) => isEdgeAddSharedEdge(id, ids[(k + 1) % ids.length], edgeAddPair));
    if (at !== undefined && i >= 0) {
      const ring = polygon[0]!;
      polygon = [[...ring.slice(0, i + 1), alignedToBranch(at, ring[i]!), ...ring.slice(i + 1)]];
    }
  }
  // （N725-9 必須1-c）親領域を集合の移動量オフセットの関数として表す。
  // 確定済みのリングに対し、動く親頂点だけをそのオフセット分だけ平行移動し、
  // 動かない頂点は元の位置に残す。集合拘束（admissibleScale / R2 の再検査）では、
  // 移動量全体を反映した親領域ではなく、試行中の同じオフセットでの親領域に対して内外判定を行う。
  // これにより、確定済みの位置が親領域の内部に正しく収まっている随伴頂点が、
  // 誤って外側と判定されて棄権してしまうのを防ぐ（N725-9 敵対レビュー HIGH「棄権の巻き添え」）。
  // 移動量全体を反映した `polygon` は、レイを走査しない主頂点の第 1 段階の constrainSlide 用に
  // 残す。呼び出し側の座標枠は個々の頂点を基準にしており、集合スライドでは主頂点の押下時の複製と
  // 確定済みの複製を区別して扱う。
  // 親の輪が極に触れるときは、どちらの形も、確定と同じく極の頂点を隣の頂点の真上へ移してから見る。
  const committedRing = parentRing;
  const movingMask = parent.vertexIds.map((vid) => moving.has(vid));
  const regionAtScaledDelta = (offset: { lon: number; lat: number }): GeoPolygon => [
    continuousCorners(committedRing.map((c, i) =>
      movingMask[i] === true ? { lon: c.lon + offset.lon, lat: c.lat + offset.lat } : c,
    )),
  ];
  // つかんだ頂点が `p` にあるときの親の形。つかんだ頂点そのものは、端数を出さないように `p` を置く。
  const regionWithVertexAt = (p: WorldCoordinate): GeoPolygon => [
    continuousCorners(committedRing.map((c, i) => {
      if (movingMask[i] !== true) return c;
      if (parent.vertexIds[i] === grabbed!.id) return alignedToBranch(p, c);
      return quantizeCoordinate({ lon: c.lon + p.lon - grabbed!.from.lon, lat: c.lat + p.lat - grabbed!.from.lat });
    })),
  ];
  return {
    featureId: feature.id,
    polygon: polygon.map(continuousCorners),
    edges,
    regionAtScaledDelta,
    ...(grabbed !== undefined && movingMask.includes(true) ? { regionWithVertexAt } : {}),
  };
}

/**
 * リングの頂点 ID を世界座標の閉じた列に変換する。1 つでも見つからない頂点があれば undefined を
 * 返す。
 */
function ringCoordinates(ring: Ring, store: VertexStore): GeoRing | undefined {
  const coords: WorldCoordinate[] = [];
  for (const vid of ring.vertexIds) {
    const v = getVertex(store, vid);
    if (v === undefined) return undefined; // 一部の頂点だけ欠けたリングは作らない（教訓 5.1）。
    coords.push(v.coordinate);
  }
  return coords;
}

/**
 * 索引に登録する末端地物 1 件を表す。葉地物の ID と、解決済みのポリゴン片を持つ。
 * 索引が (root, time) の純粋関数になり、ドラッグ中の複数フレームでキャッシュできるように、
 * ドラッグ対象だけでなくすべての末端地物を含めて構築する。
 * ドラッグ対象の地物は構築時ではなく検索結果を集める時に除外する。
 * これにより、同じ root と time であればどの地物をドラッグしても同じ索引を使い回せる（bughunt4
 * #3）。
 */
interface NearTerminal {
  readonly featureId: string;
  /** 片ごとに経度を連続した値に直したポリゴン（{@link continuousPolygons}）。 */
  readonly polygons: readonly GeoPolygon[];
  /** {@link polygons} に対応する、片ごとの外接矩形。 */
  readonly pieceBoxes: readonly BBox[];
  /**
   * {@link polygons} と対応する配列で、`vertexIds[p][r][i]` は `polygons[p][r][i]` にある頂点の ID
   * である。座標の比較では判別できないため、フレームごとの問い合わせで静止した境界とドラッグに
   * 伴って動く境界を見分けるために保持する（HB4-2、診断 H5 / R3 日付変更線）。
   */
  readonly vertexIds: readonly (readonly WallVertexIds[])[];
  /**
   * この末端地物のすべてのリングが参照する頂点 ID の集合。
   * ドラッグでこの地物が変形するかを高速に判定するために使う。
   */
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

/** 問い合わせのうち (root, time) から決まり、ドラッグ中の各フレームで変化しない部分。 */
interface NeighboursBuild {
  readonly store: VertexStore;
  readonly features: readonly Feature[];
  readonly index: SpatialIndex<NearTerminal>;
  readonly entries: readonly IndexEntry<NearTerminal>[];
  /** `entries` 全体の経度の範囲。索引を何周分検索するかを決める。 */
  readonly lonExtent: { readonly min: number; readonly max: number };
  /** B173: つかんだ地物や局所的な検索半径ではなく、頂点 ID をキーにした親リングの拘束情報。 */
  readonly containedRings: ReadonlyMap<VertexId, readonly ContainedRingOwner[]>;
  /** 遅延計算される確定済みの親リングの形状。寿命は (root, time) と同じである。 */
  readonly parentGeometry: Map<LeafFeature, Map<RingId, ParentGeometry | undefined>>;
}

/**
 * 解決した片ごとに、経度を連続した値に直す（B543）。保存された経度のままのリングは、
 * 日付変更線を挟んで 180 と -150 のように並ぶと、地図を逆向きに 330 度横切る帯として扱われる。
 * 外接矩形も辺も内外判定もその帯を基準に働くため、遠くの頂点のドラッグまで止めてしまう
 * 不具合があった。
 *
 * 幅が 180 度未満の地物は保存された値のままで連続しているため変更しない。
 * 補正した頂点は座標の格子に丸める。±360 の加算で生じる端数を、厳密な内外判定に渡さないためである
 * （教訓 5.45）。頂点の並び順は変わらないため、頂点 ID の表との対応は保たれる。
 */
function continuousPolygons(polygons: readonly GeoPolygon[]): readonly GeoPolygon[] {
  const box = multiPolygonBBox(polygons);
  if (box === undefined || box.maxX - box.minX < LONGITUDE_PERIOD / 2) return polygons;
  return alignMultiPolygon(polygons, 0).map((polygon, p) =>
    polygon.map((ring, r) => ring.map((c, i) => (c.lon === polygons[p]![r]![i]!.lon ? c : quantizeCoordinate(c)))),
  );
}

/**
 * 指定した (root, time) に対する {@link NeighboursBuild} を構築する。
 * 内容はその時点の頂点ストア、解決済みの地物一覧、すべての末端地物の解決済みポリゴンを収めた U10 の
 * RBush である。(root, time) に対する純粋関数であり、`featuresAt` と `verticesAt` が読む入力と
 * 完全に一致するため、この 2 つをキーにキャッシュしても古い値が残ることはない。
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
    // 一周の面は、ふさいだ時点で連続の経度になっている。
    const polygons = shapeCirclesWorld(f.shape) ? geometry.polygons : continuousPolygons(geometry.polygons);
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
 * 線情報や点情報の頂点をドラッグするときは、面情報の境界で止める拘束をかけない（バグ狩り 2026-11-08
 * の 4 回目 1-1）。
 *
 * 面情報どうしは重ならないため（FR-28）、面情報の頂点は隣の面情報の中に入れず、境界に沿って滑る。
 * 一方、線情報と点情報は面情報と重なってよい（FR-29「線情報・点情報は面情報と重なってよく、
 * 線・点に排他性はない」）。また、線情報や点情報の頂点はどの面情報とも共有しない。
 * 共有頂点を作れるのは面情報どうしと線情報どうしだけである（FR-30）。
 * したがって、線情報や点情報の頂点を動かしたり、辺から頂点を追加したりしても、
 * 面情報の形は変わらない。もし拘束をかけると、面情報の上に描かれた線情報や点情報では押下点がすでに
 * 面情報の内部にあるため、`constrainSlide` が始点で止めてしまい、移動量が 0px になる。
 * 面情報の頂点をドラッグするときや、持ち主の地物が分からないときは拘束をかける。
 */
function draggedLineOrPoint(draggedFeature: Feature | undefined): boolean {
  return draggedFeature?.kind === FEATURE_KIND.Line || draggedFeature?.kind === FEATURE_KIND.Point;
}

/**
 * (root, time) をキーに {@link buildNeighbours} の結果を 1 件だけ保持するキャッシュである。
 * 1 回のドラッグ中は root と time が変わらないため、複数の pointermove フレームで同じ結果を再
 * 利用する。確定された編集で root の参照が変わるか、time の値が変わると再構築する。
 * 1 つのドラッグで 2 つのドメインが混在することはないため、保持する件数は 1 件だけにする。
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

// --- N725-9 集合デルタ拘束（フレームごとの障害物問い合わせの随伴頂点側） ---
//
// 上記の主頂点向け経路は、主頂点 1 つが通りうる範囲だけを絞り込む。
// FR-80 では N 個の頂点を同じベクトルで動かし、すべての頂点について FR-28 と FR-89 を満たす
// 必要がある（裁定 N725-9）。そのため、各随伴頂点にもそれぞれの障害物情報が必要になる。
// 計算量は次の設計で抑えている。
//
// - (A) 索引の検索回数は N に対して定数とする。移動するすべての頂点は同じ移動量で動くため、
//   それぞれの通過領域の外接矩形は平行移動の関係にある。
//   集合全体の統合外接矩形を ±360° の 3 つの周回で検索すれば、N の大きさにかかわらず検索は 3 回で
//   済む。キャッシュされた RBush 自体は (root, time) の純粋関数であり、ドラッグごとに 1 回だけ
//   構築される。
// - (B) 選択範囲が散らばっている場合でも処理は悪化させず、代わりの処理に切り替える。
//   地図全体に散らばった矩形選択では統合外接矩形が各外接矩形の面積の合計より極端に大きくなり、
//   どの頂点からも遠い末端地物まで取得してしまう。その比率が {@link UNION_AREA_SLACK} を超えた
//   場合は、代わりに頂点ごとに検索する（3N 回の安価な O(log n) 検索）。
//   N が大きいことを理由に拘束自体を諦めることはしない。
//   拘束を諦めると UI から規則が実行されなくなる教訓 5.7 の形になるためである。
//   未計測の懸念（N725-9 敵対レビュー）: 頂点ごとの代わりの処理では、その後にポリゴン片を各頂点へ
//   割り当てるため、計算量は N ×（近傍の片数）に比例する。
//   密集した選択範囲では `lowerBoundByMinY` による範囲走査でほぼ線形に収まるが、
//   多数の密集地にまたがって散らばった選択範囲の上限はまだ計測していない。
//   修正済みの不具合ではなく既知の未計測ケースとして記録する。
//   後続の海岸線の性能テストは密集したケースのみを対象とする。
// - (C) ポリゴン形状の生成は（片, 頂点）ごとではなく、片ごとに 1 回だけ行う。
//   HB4-2 の移動頂点フィルターは操作全体で共通の集合であるため、1 つの辺リストをすべての随伴頂点で
//   使い回せる。頂点ごとの作業は近傍の片に対する外接矩形の交差判定だけになる。
// - (D) 日付変更線（R3）: 各随伴頂点には、それぞれの ±360° の周回に合わせた座標で形状を渡す。

/**
 * 統合外接矩形の利用をやめて頂点ごとの検索に切り替える倍率の閾値。
 * 各頂点の外接矩形の面積和に対する比で判定する。密集した選択範囲では外接矩形が重なり合って面積和が
 * 大きくなるため、この値には余裕を持たせてある。
 */
const UNION_AREA_SLACK = 16;

/**
 * 移動する頂点がこのフレーム内で通過しうる領域を確実にすべて含む外接矩形を返す。
 *
 * 確定する移動ベクトルはカーソルの生の移動ベクトルとは限らない。
 * `constrainSlide` が接線方向に滑らせて向きを変えるため、`from → from + rawDelta` の直線を
 * 囲むだけの矩形では角を曲がるスライドを包含できない。一方で移動距離には上限がある。
 * 接線方向の各ステップは射影なので、滑った後の位置が押下点から離れる距離は生の目標点を超えない
 * （`|slid − start| ≤ |target − start| = reach`）。したがって移動先は、その頂点に対応する押下点
 * `from + (start − primaryFrom)` を中心とする半径 `reach` の円内にあり、通過線分はその円と `from`
 * の和集合に収まる。この関数はその和集合に、拘束処理が両端で行う座標の丸め分の余白 `pad` を加えた
 * 外接矩形を返す。
 *
 * `reach` には、最短周回に折り返した距離ではなく、生の `start → preview` 距離を渡す必要がある（必須
 * 2 / MED-3）。`constrainSlide` は経度を折り返さないため、日付変更線をまたぐ操作では長い経路を
 * 通り、`|slid − start|` は生の距離になる。折り返した値を使うと数分の 1 度まで縮んでしまい、
 * 通過領域を含まなくなる。呼び出し側の実装も参照すること。
 * 日付変更線をまたがないドラッグでは生の距離と折り返した距離が等しいため、この矩形は以前より
 * 広くなることはあっても狭くなることはなく、通常の操作では動作は変わらない。
 *
 * 吸着用の余白では広げない。吸着の余白は吸着候補の事前絞り込みに使う値であり、
 * ここで使うと速いドラッグでは `reach` を下回って不足し、遅いドラッグでは逆に広すぎるためである。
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

/** つかんだ頂点が、押した点か記録されている位置（`origin`）から `preview` までに通りうる範囲を返す。 */
function sweptBox(start: WorldCoordinate, origin: WorldCoordinate | undefined, preview: WorldCoordinate): BBox {
  const from = (p: WorldCoordinate): BBox =>
    reachBox(p, 0, 0, Math.hypot(preview.lon - p.lon, preview.lat - p.lat), REACH_BOX_PAD);
  return origin === undefined ? from(start) : unionBox([from(start), from(origin)])!;
}

/**
 * すべての {@link reachBox} に加える余白。拘束処理は座標を 1e-7 の世界座標の格子に丸めるため（半
 * マス = 5e-8 の移動）、数マス分の余白を持たせることで丸め誤差に対しても安全に
 * 含められるようにする。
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

/** `b` を経度方向だけに平行移動する。緯度に周期性はない（FR-05）。 */
function shiftBox(b: BBox, dx: number): BBox {
  return { minX: b.minX + dx, minY: b.minY, maxX: b.maxX + dx, maxY: b.maxY };
}

/** 近傍のポリゴン片 1 つを表す。形状データは集合全体で 1 回だけ生成する（C）。 */
interface NearPiece {
  readonly featureId: string;
  readonly bbox: BBox;
  readonly edges: readonly BoundaryEdge[];
  /**
   * この片がドラッグに伴って変形する場合は undefined になる（HB4-2: 内外判定のガードを行わない）。
   */
  readonly candidate: CandidateTerminal | undefined;
}

/**
 * `bbox.minY` の昇順に並んだ配列から、`bbox.minY` が `threshold` 以上になる最初の片の添字を二分
 * 探索で返す。頂点ごとの割り当て処理で近傍の片をすべて走査せず、必要な範囲だけを走査してフレーム
 * 時間の N × 片数 の項を抑えるために使う。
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

/**
 * `dx`（360 度の倍数）だけ経度をずらす。±360 の加算で生じる端数は座標の格子に丸めて除く
 * （教訓 5.45）。
 */
function translateCoordinate(c: WorldCoordinate, dx: number): WorldCoordinate {
  return dx === 0 ? c : quantizeCoordinate({ lon: c.lon + dx, lat: c.lat });
}

function translatePolygon(polygon: GeoPolygon, dx: number): GeoPolygon {
  return dx === 0 ? polygon : polygon.map((ring) => ring.map((c) => translateCoordinate(c, dx)));
}

interface PlacedPiece {
  readonly polygon: GeoPolygon;
  /** 動く頂点が無いときの、全部の辺。 */
  readonly edges: readonly BoundaryEdge[];
}
const placedPieces = new WeakMap<GeoPolygon, Map<number, PlacedPiece>>();

/**
 * `dx`（360 度の倍数）だけずらした片と、その辺を返す。長い引きでは途中の面を全部拾うので、
 * フレームごとに作り直さず、片ごとに使い回す。索引を作り直すと、片と一緒に捨てられる。
 */
function placedPiece(near: NearTerminal, p: number, dx: number): PlacedPiece {
  const source = near.polygons[p]!;
  let byTurn = placedPieces.get(source);
  if (byTurn === undefined) placedPieces.set(source, (byTurn = new Map()));
  let placed = byTurn.get(dx);
  if (placed === undefined) {
    const polygon = translatePolygon(source, dx);
    placed = { polygon, edges: polygonEdges(near.featureId, p, polygon, near.vertexIds[p], NO_MOVING_VERTICES) };
    byTurn.set(dx, placed);
  }
  return placed;
}

/**
 * 編集セッションでフレームごとに使う {@link SlideSnapNeighbours} の問い合わせ関数を作成する。
 * 単一頂点をドラッグしている間、アダプターが移動のたびに呼び出す `neighboursAt(preview, session)`
 * を返す。
 *
 * 各呼び出しでは現在の歴上点の確定済みドメインを解決し、すべての末端地物を収めた U10 の RBush を
 * 検索する。索引は (root, time) が変わるまで再利用する。
 * ドラッグ中の地物自身は検索結果から除くため、スライドや吸着の候補にならない。
 * 始点から届く範囲（{@link sweptBox}）の末端地物を edges・candidates に、プレビュー点の周囲を吸着用の
 * 世界座標の余白で広げた矩形にかかる末端地物の頂点を snapCandidates に変換する。さらに、ドラッグ中の頂点が穴または飛び地のものである場合は
 * 包含拘束も加える。
 */
export function createNeighboursQuery(
  ctx: NeighboursContext,
): (preview: WorldCoordinate, session: DragSession) => SlideSnapNeighbours {
  // ドラッグ単位のキャッシュ（bughunt4 #3）。吸着・スライドの軽量経路はこのクロージャを pointermove
  // ごとに呼び出す。1 回のドラッグ中は確定済みドメインと作中時間軸の歴上点が変わらず、
  // 動くのはドラッグ中のプレビュー位置だけである。そのため、(root, time) から決まる部分（頂点
  // ストア、解決済みの地物一覧、他のすべての末端地物の解決済みポリゴンを収めた U10 の RBush）は全
  // フレームで同一になる。毎フレーム再構築すると、5,000 件規模ですべての葉地物の形状解決と索引の
  // 一括構築が走り、1 フレームあたり O(n) かかる。ここでは構築結果をクロージャ内に保持し、
  // (root, time) が変わらない間は再利用する。
  //
  // 正しさの根拠: `root` は確定済みの `DomainProject` の参照であり、U16 は編集のたびに不変の値
  // オブジェクトと構造共有で新しい `root` を差し替える。そのため、編集後の参照変化でキャッシュが
  // 無効になり、次のフレームで再構築される（古い索引は使われない）。
  // `time` は値で比較する（同じ年月日は resolveAt で同じスナップショットを返す）ため、
  // 時間スライダーの移動でも再構築される。この 2 つは `featuresAt` と `verticesAt` が読む
  // 入力そのものなので、キーとして過不足ない。
  const memo = createNeighboursBuildMemo();

  return (preview, session): SlideSnapNeighbours => {
    const root = ctx.getRoot();
    const time = ctx.getTime();
    const build = memo(root, time);
    const { store, features, index, entries, lonExtent, containedRings, parentGeometry } = build;
    const draggedFeatureId = session.target.featureId;

    // 穴・飛び地の包含拘束に使うため、ドラッグ対象の地物自身を取得する。
    const draggedFeature = features.find((f) => f.id === draggedFeatureId);

    // HB4-2 / D56: このフレームで移動する頂点の集合。`draggedVertexId` はセッションがすでに決定した
    // 単一の値である（vertex-move では移動する頂点、edge-add ではこの操作で新規に発行する頂点の予約
    // ID であり確定済みのリングからはまだ参照されないため何も除外しない、feature-move では
    // undefined になりアダプターはこの経路自体を通らない）。
    // 共有頂点（FR-30）は再計算する必要がない。共有頂点は参照するすべてのリングで同じ ID を
    // 持つため、1 つの ID で連動して動くすべての地物を特定できる（教訓 5.30: 確立済みの関係を二度
    // 導出しない）。複数選択（FR-80）で後から下記の規則を変えずに集合を広げられるよう Set
    // にしている。
    //
    // 範囲: edge-add は D56 の対象外である（HB4-2 review #5。
    // この修正による後退ではなく既存の挙動）。`newVertexId` は確定済みのどのリングからもまだ
    // 参照されていないため、edge-add ではこの集合によって何も除外されない。
    // そのため、隣接する地物と共有している辺（FR-30）から新しい頂点を引き出すと、
    // 隣の地物の同じ位置にある辺が静止した障害物として残り、edge-add は常に障害物辺の上から始まって
    // t=0 の既存接触経路に入る。
    //
    // 増分 8A の手直し（反証 重 2）以降、確定時の処理は追加した頂点を共有辺の隣のリングにも挿入する
    // （`applyEditProposal` の `edgeInsert`）。B71 では、この問い合わせでも「EdgeAdd の両端の辺を
    // 共有する隣の地物は変形する」ことを明示的に扱うようにした（下の `edgeAddPair`。
    // 該当する辺だけを障害物から外し、その片を内外判定の候補から外す）。
    // FR-80 でこの Set を広げる際は確定済みの頂点 ID を追加すべきであり、edge-add については別途
    // 明示的に判断する必要がある。
    //
    // FR-80（現在）: 集合の拡張は `movingVertexIdsOf` で行っており、上記の範囲に従っている。
    // 随伴頂点は描画済みかつ確定済みの頂点だけを持つ U22 の選択集合から取得し、
    // edge-add の予約 ID には随伴頂点が付かない（VertexMove の対象だけが随伴頂点を持つ）。
    // したがって、ここで追加されるすべての ID はこのフレームで実際に変形する形状を指しており、
    // それに接する辺を障害物から外す根拠になる。
    const movingVertexIds: MovingVertexIds = movingVertexIdsOf(session);
    // B71: 面情報の辺に頂点を追加するときだけ、両端の頂点 ID の組を保持する。
    // 線情報や点情報は面情報を障害物にしない。
    const edgeAddPair: EdgeAddPair | undefined =
      session.target.tool === EDIT_TOOL.EdgeAdd && draggedFeature?.kind === FEATURE_KIND.Leaf
        ? {
            startVertexId: session.target.startVertexId,
            endVertexId: session.target.endVertexId,
            newVertexId: session.target.newVertexId,
          }
        : undefined;
    // 線情報や点情報の頂点を動かしても面情報の形は変わらないため、面情報の辺もポリゴンも障害
    // 物にしない（1-1、FR-29）。
    const freeOfAreas = draggedLineOrPoint(draggedFeature);

    // 検索矩形は、プレビュー点を中心に吸着用の世界座標の余白だけ広げた範囲とする。
    // これにより、末端地物の外接矩形の外にあっても画面上の吸着距離内に収まる頂点を拾える。
    // RBush の検索境界は境界値を含むため、余白が 0 でも外接矩形がプレビュー点に接する地物は返り、
    // 微小な誤差補正（イプシロン）は不要である。
    //
    // 日付変更線（±360°、R3）: 日付変更線の反対側に保存された隣の地物（例: プレビューが 179.5°、
    // 隣が -179.5° で実際は 1° しか離れていない場合）は、プレビューと同じ周回の検索矩形だけでは外接
    // 矩形を見落とす。そのため、索引内の地物と重なりうるすべての整数周回で検索し、
    // 地物単位で重複を除く。これにより、日付変更線をまたぐスライドや吸着の挙動が、
    // 画面で見えている位置関係と一致する（単一真実源 5.29）。
    // カメラの中心経度は範囲 [-180, 180) に収めない（FR-07）ため、プレビューは保存データから何周も
    // 離れることがある。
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
          // キャッシュされた索引は (root, time) の純粋関数としてドラッグ間で再利用できるよう、
          // すべての末端地物を保持している。ドラッグ対象の地物自身はスライド・吸着の
          // 候補にしないようここでスキップする。以前の構築時除外と同じ結果になる（bughunt4 #3）。
          if (hit.ref.featureId === draggedFeatureId) continue;
          if (seenNear.has(hit.ref.featureId)) continue;
          seenNear.add(hit.ref.featureId);
          nearHits.push(hit);
        }
      }
    }
    // 障害物は、始点から終点までに通りうる範囲の全部から拾う（B939）。終点の近くだけで拾うと、
    // 途中にある面を飛び越える。始点は、押した点か、記録されている頂点の位置である（`origin`）。
    // 吸着の候補は、終点の近くの面だけから採る（`nearFeatureIds`）。
    const origin = dragOrigin(session, store);
    const sweep = freeOfAreas || session.draggedVertexId === undefined ? undefined : sweptBox(session.start, origin, preview);
    const sweptHits: IndexEntry<NearTerminal>[] = [];
    if (sweep !== undefined && entries.length > 0) {
      const seen = new Set(nearHits.map((hit) => hit.ref.featureId));
      for (const dx of wholeTurnsOver(lonExtent.min, lonExtent.max, sweep.minX, sweep.maxX)) {
        for (const hit of index.search(shiftBox(sweep, -dx))) {
          if (hit.ref.featureId === draggedFeatureId || seen.has(hit.ref.featureId)) continue;
          seen.add(hit.ref.featureId);
          sweptHits.push(hit);
        }
      }
    }
    // このドラッグが通る経度の範囲。`constrainSlide` は経度を折り返さないため、
    // ポリゴン片はこの範囲と同じ周回に合わせて渡す（B543）。
    const spanMinX = Math.min(session.start.lon, preview.lon, sweep?.minX ?? Infinity) - margin;
    const spanMaxX = Math.max(session.start.lon, preview.lon, sweep?.maxX ?? -Infinity) + margin;
    // 線情報や点情報をドラッグするときは、面情報は障害物にも吸着候補にもならない（1-1、
    // FR-29 / FR-30）。
    const nearFeatureIds = new Set(freeOfAreas ? [] : nearHits.map((hit) => hit.ref.featureId));
    for (const hit of freeOfAreas ? [] : [...nearHits, ...sweptHits]) {
      const near = hit.ref;
      // HB4-2: FR-30 の共有頂点によって移動中の頂点を参照する隣接する地物は、
      // 静的な障害物ではなくドラッグに合わせて変形する。その頂点に接続する辺は除外する。
      // それ以外の辺は障害物として残すため、実際に動かない部分については FR-28 が成り立つ。
      const deforms = referencesAny(near.ownedVertexIds, movingVertexIds);
      const moving = deforms ? movingVertexIds : NO_MOVING_VERTICES;
      for (let p = 0; p < near.polygons.length; p += 1) {
        const ids = near.vertexIds[p];
        const pieceBox = near.pieceBoxes[p]!;
        const isNear = nearFeatureIds.has(near.featureId);
        if (!isNear && (pieceBox.minY > sweep!.maxY || pieceBox.maxY < sweep!.minY)) continue;
        // 幅の広いポリゴン片は、2 つ以上の周回にわたって範囲にかかりうる。
        const turns = wholeTurnsOver(pieceBox.minX, pieceBox.maxX, spanMinX, spanMaxX);
        if (turns.length === 0) {
          if (!isNear) continue;
          // 範囲にかからないポリゴン片は、ドラッグ中の点に近い側の周回で渡す。
          // 同じ地物に属する離れたポリゴン片が該当する。
          const center = (pieceBox.minX + pieceBox.maxX) / 2;
          turns.push(anchorLonToRef(center, preview.lon) - center);
        }
        const changes = pieceReferencesMoving(ids, moving) || pieceHasEdgeAddSharedEdge(ids, edgeAddPair);
        const placed = turns.map((dx) => placedPiece(near, p, dx));
        for (const piece of placed) {
          const walls = changes ? polygonEdges(near.featureId, p, piece.polygon, ids, moving, edgeAddPair) : piece.edges;
          for (const e of walls) edges.push(e);
        }
        // 候補ポリゴンは、点の内外判定による包含チェックに使う。
        // このフレームで変形するポリゴン片からは候補ポリゴンを 1 つも追加しない（HB4-2 レビュー
        // #1/#2/#3）。判定は地物単位ではなくポリゴン片単位で行う。
        // これにより、複数のポリゴン片を持つ隣接する地物でも、動かない片によるチェックは
        // 維持される。
        //
        // - 確定済みの輪郭は、ドラッグが始まった瞬間に古くなる。これが D56 の趣旨である。
        // - プレビューの輪郭も判定に使えない。ドラッグ中の頂点は輪郭自身の頂点なので、
        //   点が内側にあるかという問いは常に「境界上」になるはずである。
        //   しかし、内外判定は厳密演算を使うのに対し、`constrainSlide` は目標座標を座標の格子へ
        //   丸める。そのため、座標の格子から外れたプレビューでは「内側」と判定され、
        //   無関係な静止辺に沿ったエッジ滑りが発生する（レビュー #1。座標の格子外の目標の約 40%）。
        // - `constrainSlide` は `start` もこれらのポリゴンに対して検査する。
        //   `start` は前フレームの位置だが、drag-session の `updateDrag` は `start` を
        //   更新しないため、操作中は押下位置に固定されたままである。
        //   作り直した輪郭がこの古い点を完全に含んでしまうと、既存の接触（t=0）の分岐に入り、
        //   そのドラッグの残り全体で頂点が静止辺に固定される（レビュー #2）。
        //   また、`constrainSlide` の前提条件である「`start` は常に外側」にも違反するため、
        //   代わりの処理である `pos = start` が働いてドラッグが完全に停止する（レビュー #3）。
        //
        // 変形する片を除外しても、`edges` で扱えない漏れは生じない。
        // 変形する隣接する地物へ侵入するときは、必ず動かない辺を通過する。
        // そのような辺はすべて `edges` に残っている。共有頂点を隣接する地物の反対側へドラッグする
        // FR-28 の回帰テストを参照すること。これにより、すべての候補ポリゴンは静的な確定済み
        // 形状になる。したがって、確定済みデータがすでに満たしている FR-28 の不変条件により、
        // `start` はすべての候補ポリゴンの外側にある。
        if (changes) continue;
        for (const { polygon } of placed) candidates.push({ featureId: near.featureId, polygon });
      }
    }

    // 吸着候補は、ドラッグ中の地物と同じ種類のほかの地物に属する頂点とする。
    // FR-30 により、共有頂点を作れるのは面情報どうしと線情報どうしだけであり、
    // 点情報はどの地物とも共有しない。面情報のドラッグでは外接矩形検索で選んだ末端地物に絞り、
    // 線情報のドラッグではプレビューから余白以内にある線情報の頂点を対象にする。
    //
    // 候補は、ドラッグ中の点と同じ周回の座標で返す（増分 3 の手直し A3。バグ狩り #2）。
    // `withinMargin` は最短方向で距離を測るため、日付変更線の向こう側の頂点も拾える。
    // しかし、返す座標を保存された周回のままにすると、画面座標へ変換して距離を測る `decideSnap`
    // から見て 1 周ぶん離れた点になる。`worldToScreen` は経度を折り返さない。
    // その結果、日付変更線の向こう側の頂点には吸着が一度も効かず、既存の頂点を移動して離しても共有
    // 頂点にならない。同じ座標に重なるハンドルが 0 個になる。
    // ここでドラッグ中の点の周回に合わせておけば、距離も、集合ドラッグで採用される確定位置も、
    // 画面上の見た目どおりになる。共有の実体は頂点 ID なので、周回を合わせても共有先の頂点は
    // 変わらない。
    const pushIfNear = (c: SnapCandidate): void => {
      if (!withinMargin(c.position, preview, margin)) return;
      snapCandidates.push({ vertexId: c.vertexId, position: alignedToBranch(c.position, preview) });
    };
    // 吸着先は、ドラッグ中の地物と同じ種類の地物の頂点だけとする（FR-30）。
    // 面情報なら面情報、線情報なら線情報である。点情報は単独の 1 点であり、ほかの地物と連動して
    // 動くことは仕様に合わないため、どの地物とも共有しない。
    // したがって、ドラッグ中の地物が点情報の場合や、所有する地物が不明な場合は候補を返さない。
    const snapKind =
      draggedFeature?.kind === FEATURE_KIND.Leaf || draggedFeature?.kind === FEATURE_KIND.Line
        ? draggedFeature.kind
        : null;
    // FR-32: ドラッグ中の頂点と同じリングまたは同じ線情報にある頂点へは吸着しない。
    // 付け替えると、同じ頂点が 2 度並ぶためである。共有頂点の場合は隣接する面情報のリングも調べる
    // （B100）。候補の持ち主は近くの面情報なので、調べる対象も近くの面情報に限定する。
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
    // 辺に追加する頂点はまだどのリングや線情報にも属していないため、追加先のリングまたは線情報に
    // 含まれる全頂点を除外対象にする。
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
        // 面情報は近くの末端地物の頂点だけを使い、線情報は余白以内の全頂点を使う。
        if (f.kind === FEATURE_KIND.Leaf && !nearFeatureIds.has(f.id)) continue;
        pushSnapCandidates(f);
      }
    }

    // 該当する場合、ドラッグ中の頂点に対する穴・飛び地の包含判定を行う（FR-89）。
    // `ringId` は頂点移動と辺への頂点追加の対象にのみ存在し、地物全体の移動には存在しないため、
    // 判別子で絞り込んで型安全に読み取る。
    const ringId =
      'ringId' in session.target ? session.target.ringId : undefined;
    const draggedLeaf =
      draggedFeature !== undefined && draggedFeature.kind === FEATURE_KIND.Leaf
        ? draggedFeature
        : undefined;
    // 座標の格子に揃えること（HB4-2 レビュー #1）: 親リングに組み込むプレビュー座標は、
    // `constrainSlide` が判定に使う値と一致させる必要がある。
    // `constrainSlide` は最初に目標座標を座標の格子へ丸める。
    // 丸める前のプレビューをここへ渡すと、ポリゴン自身の頂点が判定対象の点から最大 5e-8 ずれる。
    // その結果、厳密演算による内外判定は本来「境界上」とすべきところを「外側」と返す。
    // 包含チェックは接続する親の辺を正しく除外しているため、滑らせる交点が見つからず、
    // ドラッグ全体にわたって頂点が押下位置に固定される。単一真実源として、比較の両側で同じ座標の
    // 格子を使う。
    //
    // LOW#3: 丸め処理は `??=` で遅延実行する。包含チェックも追随する頂点も無い点情報・線情報の
    // ドラッグではこの値が不要である。無条件に `quantizeCoordinate(preview)` を呼ぶと、
    // 座標の格子の値を使わない経路まで、非有限なプレビューによる例外の対象に広がってしまう。
    let previewOnGridCache: WorldCoordinate | undefined;
    const previewOnGrid = (): WorldCoordinate =>
      (previewOnGridCache ??= quantizeCoordinate(preview));
    let movingPositionsCache: MovingPositions | undefined;
    const movingPositions = (): MovingPositions => {
      movingPositionsCache ??= movingPositionsFor(session, store, previewOnGrid());
      return movingPositionsCache;
    };

    // B173: ID で共有されているため、この頂点と一緒に実際に動くすべてのリングを調べる。
    // それらの親リングはドラッグ先の近くにあるとは限らないため、局所的な障害物の索引では所属関係を
    // 求められない。ドラッグ中のリングを先頭に置き、続いて重複しない各親リングを並べる。
    // ドラッグ中のリングが外周である場合は、同じ地物上の穴も含める。
    let byParent: Map<ParentGeometry, Map<number, ParentContainment>> | undefined;
    const grabbed: GrabbedVertex | undefined = edgeAddPair !== undefined || session.draggedVertexId === undefined || origin === undefined
      ? undefined : { id: session.draggedVertexId, from: origin };
    const containmentForOwner = ({ feature, parent }: ContainedRingOwner, ref: number): ParentContainment | undefined => {
      let cached = parentGeometry.get(feature);
      if (cached === undefined) { cached = new Map(); parentGeometry.set(feature, cached); }
      if (!cached.has(parent.id)) {
        const raw = ringCoordinates(parent, store);
        // 一周の親は、点をつないだだけでは閉じた領域にならない。ここでは止めず、外へ出たかは確定の関門が見る。
        if (raw === undefined || raw.length < 3 || parent.circlingSide !== undefined) cached.set(parent.id, undefined);
        else {
          // U05 は、確定済みのルートと時刻ごとに 1 回だけ、経度を連続した値に直した閉じたリングを
          // 返す。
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
        // U05 を使って、選択した周回上の元の座標の代表値を維持する。
        // フレーム間で保持する基準以外の周回は最大 2 つとする。
        // カーソルが多数の複製をまたいで移動しても、履歴を蓄積しない。
        let loop = turn === 0 ? geometry.continuous : geometry.otherTurns.get(turn);
        if (loop === undefined) {
          loop = unwrapRingAnchored(geometry.raw, ref);
          if (geometry.otherTurns.size >= 2) {
            const oldest = geometry.otherTurns.keys().next();
            if (!oldest.done) geometry.otherTurns.delete(oldest.value);
          }
          geometry.otherTurns.set(turn, loop);
        }
        region = containmentFor(feature, parent, loop, movingVertexIds, movingPositions(), grabbed, edgeAddPair);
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
      // 予約中の頂点はまだどの確定済みリングにも属していない。
      // 確定時にこの頂点を受け取るのは、座標が偶然一致する形状ではなく、まったく同じ共有辺を
      // 参照するリングだけである（B71）。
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

    // N725-9: 一緒に動く頂点用の障害物一式である（FR-80 × FR-28/FR-89）。
    // 実際に追随する頂点がある操作でのみ構築する。単独の頂点ドラッグではメモリを割り当てず、
    // アダプターは N725-9 以前の経路をそのまま使うため、動作はビット単位で一致する。
    const companionIds = session.companionVertexIds;
    const primaryId = session.draggedVertexId;
    let movingSet: SlideSnapNeighbours['movingSet'];
    // 面情報に制約されない線情報・点情報の集合ドラッグでは、一緒に動く頂点に対しても面情報の障害
    // 物を構築しない（1-1）。
    if (!freeOfAreas && companionIds !== undefined && companionIds.size > 0 && primaryId !== undefined) {
      const primaryVertex = getVertex(store, primaryId);
      if (primaryVertex !== undefined) {
        const primaryFrom = primaryVertex.coordinate;
        // 掴みオフセット。エッジ滑りの判定は押下位置を基準とし、剛体移動ベクトルは確定済みの位置を
        // 基準とする。この 2 点は最大でハンドルの当たり判定の半径だけずれる。
        // ±360° の周回の複製を押したときに 360° のオフセットとして扱われないよう、
        // 経度は最短方向で測る（R3）。
        const pressOffset = rigidMoveDelta(primaryFrom, session.start);
        // このフレームで制約後の位置が押下位置から移動しうる最大距離である（{@link reachBox} を
        // 参照）。制約が丸め処理で使うのと同じ座標の格子上で測る。
        //
        // 必須2（MED-3 周回全体）: 到達距離には、最短方向に折り返した移動量ではなく、
        // `start` から `preview` への生の（折り返さない）距離を使う。
        // `constrainSlide` は経度を折り返さないため、±360° の日付変更線をまたぐ操作では長い方へ回る
        // （`start` が 179.9°、目標が −179.9° のとき −359.8° の移動として扱う）。
        // そのため、実際に掃引される距離は生の距離である。最短方向で測ると、この場面で距離が 1°
        // 未満に縮み、追随する頂点の検索用の外接矩形がすべて小さくなりすぎる。
        // その結果、外接矩形に含まれなかった障害物を追随する頂点がすり抜ける。
        // 生の距離は、外接矩形の前提となる射影の上界 |slid − start| ≤ |target − start|
        // そのものである。生の距離は常に折り返した距離以上なので過小評価が起きず、
        // 日付変更線をまたがないドラッグでは両者が一致するため、通常の動作はビット単位で
        // 同じである。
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
        // 主頂点も同じ移動ベクトルで動くため、その掃引範囲の外接矩形も和に含める。
        // フェーズ 2b で、短縮した移動線分を主頂点自身の障害物に対して再検査するためである。
        const allBoxes = [...perVertexBoxes, boxOf(primaryFrom)];
        const union = unionBox(allBoxes);
        const sumArea = allBoxes.reduce((acc, b) => acc + boxArea(b), 0);
        const probeBoxes =
          union !== undefined && boxArea(union) <= UNION_AREA_SLACK * sumArea
            ? [union] // (A) 検索回数を定数回に抑える。
            : allBoxes; // (B) 頂点が散らばっているため頂点ごとに検索し、打ち切らない。

        // 索引内の要素が、一緒に動く頂点のいずれかの範囲にかかりうる周回である。
        // 後続の検索と振り分けで使う。
        const setTurns =
          union === undefined ? [] : wholeTurnsOver(lonExtent.min, lonExtent.max, union.minX, union.maxX);

        // 集合全体で共有できるよう、近くのポリゴン片は 1 回だけ実体化する（C）。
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

        // 近くのポリゴン片をあらかじめ緯度順に 1 回だけ並べておき、各移動頂点が全件ではなく一部の
        // 範囲だけを走査するようにする。緯度は周期を持たない軸（FR-05）であるため、
        // 全順序で並べられる。`maxPieceHeight` により、ある外接矩形の `minY` よりどれだけ手前から
        // 重なりうるポリゴン片が始まりうるかを抑えられるため、走査範囲が連続する。
        // これを行わないと、割り当ての計算量が「移動頂点数 × 近くのポリゴン片数」になり、
        // 海岸線のように多くの隣接要素に沿った細長い選択では、そのままその積のコストが発生する。
        // 500 × 400 の規模でフレーム時間が実際に 2 倍になった。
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
            if (pb.minY > box.maxY) break; // minY 順なので、これ以降は重なりえない。
            if (pb.maxY < box.minY) continue;
            // (D) 日付変更線: このポリゴン片がこの頂点の近くに来る ±360° の周回を求め、
            //     その頂点と同じ周回の座標系で形状を渡す。`constrainSlide` は経度を折り
            //     返さないため、360° 離れた形状は黙って交差しない扱いになる。
            //     世界の半周より広いポリゴン片は、2 つの周回で近くに来ることがある。
            //
            // ポリゴン片ごとに {@link wholeTurnsOver} を呼んだり、ずらした外接矩形に共有の
            // `bboxesIntersect` を使ったりせず、集合で共有する周回リストを単純なループで回す。
            // ここは機能全体の最内ループであり、反復ごとのメモリ割り当てのコストが比較
            // 処理そのものを実測で上回ったためである。
            for (const dx of setTurns) {
              if (box.minX > pb.maxX + dx || box.maxX < pb.minX + dx) continue;
              // 必須5（MED-1）: `push(...piece.edges)` ではなく、ループで辺を追加する。
              // 海岸線など頂点が密なポリゴン片は数千本の辺を持つことがある。
              // スプレッド構文を使うと、ポリゴン片ごとに引数配列が割り当てられるうえ、
              // 引数の上限に達するおそれがある。ループにすれば、フレームあたりのガベージ
              // コレクション負荷を抑えられる。これが密な選択のフィクスチャで最大のコスト
              // 要因だった。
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
      ...(origin === undefined ? {} : { origin }),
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
 * `p` が `centre` から `margin`（世界座標の単位。検索矩形に合わせて正方形で判定する）以内にある
 * 場合に true を返す。±180° の日付変更線を正しく扱うため、経度は最短方向に折り返した差分で測る。
 * たとえば −179.5° の点は 179.5° から 359° ではなく 1° 離れているとみなす（R3 / 単一真実源 5.29。
 * 単純な経度差では、日付変更線に隣接する吸着候補を誤って除外していた）。
 * `margin` が 0 のときは完全に一致する点だけを残す。実際の吸着距離は `decideSnap` が画面座標で
 * 判定するため、この関数は安全側の事前フィルタにすぎず、吸着の判定ルールそのものではない。
 */
/**
 * `moving` 内のいずれかの ID が `owned` に含まれる場合に true を返す。小さい側の集合を走査する。
 */
function referencesAny(owned: ReadonlySet<string>, moving: MovingVertexIds): boolean {
  if (moving.size === 0 || owned.size === 0) return false;
  for (const id of moving) {
    if (owned.has(id)) return true;
  }
  return false;
}

/**
 * 1 つのポリゴン片（外周とその穴）が、このフレームで移動する頂点を参照している場合に true を返す。
 * このときポリゴン片は変形するため、その輪郭を点の内外判定における静的な障害物として使えない
 * （HB4-2）。地物単位ではなくポリゴン片単位で判定するため、複数のポリゴン片を持つ隣接する地物でも、
 * 動かないほかのポリゴン片は引き続き障害物として機能する。
 */
function pieceReferencesMoving(
  polygonVertexIds: readonly WallVertexIds[] | undefined,
  moving: MovingVertexIds,
): boolean {
  if (polygonVertexIds === undefined || moving.size === 0) return false;
  for (const ids of polygonVertexIds) {
    for (const id of ids) {
      if (id !== undefined && moving.has(id)) return true;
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
