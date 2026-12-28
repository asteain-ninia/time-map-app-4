// UI 層（地図）: ドラッグ中のエッジ滑りと吸着に渡す、近くの地物の検索（`neighboursAt`。受け入れ基準6 / 12、HB3-20）。
//
// いまの歴上点の確定済みの形から、1 フレームぶんの {@link SlideSnapNeighbours} を作る。
// - edges: 近くのほかの末端地物の境界の辺。`constrainSlide` の衝突判定に使う（FR-28）。
// - candidates: それらの末端地物のポリゴン。t=0 や端点での内外判定に使う（FR-28 / FR-89）。
// - snapCandidates: 近くのほかの地物の頂点。`decideSnap` の吸着の判定に使う（FR-31）。
// - containment: 引いている頂点が穴か飛び地のものなら、その頂点が留まるべき親の領土（FR-89）。
//
// 障害物にするのは、このフレームで動かない形だけである（HB4-2）。頂点は ID で共有されるので（FR-30）、引いている
// 地物を除くだけでは足りない。同じ頂点を使う隣の地物の辺も一緒に動き、それを壁にすると、頂点が自分の境界線に
// 沿って滑る。だから頂点の ID ごとに除く。座標では見ない。同じ座標の別の頂点は動かないので壁のままにする必要が
// あり（FR-28）、日付変更線をまたぐと座標が ±360° ずれることもある。隣の地物の動かない辺は、壁として残す。
//
// 候補は U10 の RBush で絞り、フレームごとに全地物を走査しない（教訓 5.3 / 5.4）。形は、当たり判定・描画・
// スナップショットと同じ関数で解決する（教訓 5.29）。React・ストア・レンダラーは読み込まない。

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
   * 吸着距離を、いまのズームで世界座標に直した値。画面上は吸着距離の内側にある頂点を漏らさないよう、検索矩形を
   * 広げるためだけに使う。吸着するかどうかは `decideSnap` が画面座標で決める（FR-31）。有限でない値や負の値なら
   * 広げない。
   */
  readonly snapWorldMargin: () => number;
}

/**
 * いまのフレームで一緒に動く頂点の ID（HB4-2）。これらの頂点につながる辺は、`constrainSlide` の障害物にしない。
 * 座標ではなく ID で見る理由は、ファイルの先頭にある。
 */
type MovingVertexIds = ReadonlySet<string>;

/**
 * 辺に頂点を足すドラッグで、押した辺の両端の頂点 ID の組（B71）。足す頂点の ID はまだどのリングにも無いので、
 * {@link MovingVertexIds} では隣と共有する辺を障害物から外せない。確定時には、この辺を持つすべてのリングに同じ
 * 頂点が入る（`applyEditProposal` の `edgeInsert`）。そのため、両端がちょうどこの組の辺だけを動く辺として
 * 扱う。両端の ID を {@link MovingVertexIds} に加えると、その先の辺まで障害物でなくなるので、そうしない。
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

/** ポリゴン片のどれかのリングが、頂点を足す辺を持つか（B71）。持つ片は、ドラッグで形が変わる。 */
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

/** 動く頂点が無いとき（地物全体の移動など）に使う、空の集合。 */
const NO_MOVING_VERTICES: MovingVertexIds = new Set<string>();

/**
 * 1 つのリングから、エッジ滑りの判定に使う境界の辺を返す。動く頂点につながる辺は除く（HB4-2）。`vertexIds` は
 * `ring` と同じ並び。無ければ、どの辺が動くか分からないので全部残す。
 *
 * `edgeKey` には元のリングの添字を使う。辺を除いても番号を振り直さないので、フレームをまたいでも同じ辺を指す。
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
    // B71: 追加する頂点が入る共有辺は隣接する地物でも変形するため、障害物として扱わない。隣接する
    // 辺は障害物のまま残す。
    if (isEdgeAddSharedEdge(aId, bId, edgeAddPair)) continue;
    // 出力する辺に頂点の ID を入れない。`constrainSlide` は、渡された辺を全部障害物として扱う。ID があると、
    // 動く辺かどうかを下の層で見分けられると誤解される。除くのは、この関数の役目である。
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
 * 末端地物のポリゴン片と、それに対応する頂点 ID を返す。形を持たないか、解決できなければ `undefined`（教訓 5.18）。
 *
 * 頂点 ID は、`resolveLeafShape` と同じ {@link leafShapePieces} から取る。だから `vertexIds[p][r][i]` は、必ず
 * `polygons[p][r][i]` の頂点になる（教訓 5.29）。
 */
function resolveTerminalGeometry(
  feature: Feature,
  store: VertexStore,
): { polygons: readonly GeoPolygon[]; vertexIds: readonly (readonly WallVertexIds[])[]; ownedVertexIds: ReadonlySet<string> } | undefined {
  if (feature.kind !== FEATURE_KIND.Leaf) return undefined;
  const pieces = leafShapePieces(feature.shape);
  if (pieces === undefined) return undefined;
  // `resolveLeafShape` は使わない。使うと、すべての末端地物で `leafShapePieces` が 2 回走る。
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
 * このフレームで動く頂点の位置（FR-80）。プレビューや確定と同じ `moveDraggedVertexSet` で作るので、拘束の計算に使う形が、
 * 描く形や確定する形と一致する（教訓 5.29/5.30）。
 */
type MovingPositions = ReadonlyMap<string, WorldCoordinate>;

/**
 * 動く頂点を、このフレームの位置に置き換えたポリゴンを返す（HB4-2、FR-80）。引いている頂点が留まるべき親の領域
 * （{@link ParentContainment}）を作るのに使う。親のリングが動く頂点を持つときは、確定済みの輪郭ではなく、動いた
 * 後の輪郭が壁になる。
 *
 * - 位置は頂点ごとに {@link MovingPositions} から取る。まとめて主頂点の位置へ置くと、親のリングに動く頂点が 2 つ
 *   以上あるとき（穴と領土の頂点を一緒に選んだときなど）に輪郭がつぶれ、頂点が動かなくなるか、親の外へ出る（FR-89）。
 * - 主頂点の位置は、座標の格子に丸めてから渡す。`constrainSlide` は判定する点を格子に丸めるので、丸めていないと、
 *   「境界上」が「内側」や「外側」と判定される。
 * - 置き換える点は、元の座標に最も近い周回の経度で表す。日付変更線の反対側に保存された輪郭が裂けない（R3）。
 *
 * {@link CandidateTerminal} には使わない（理由は {@link createNeighboursQuery} の中）。動く頂点が無ければ、
 * 入力をそのまま返す。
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
 * このフレームで動くすべての頂点の位置を返す。主頂点は `previewOnGrid` に置き、一緒に動く頂点は、確定済みの位置を
 * 同じ量だけ動かす（FR-80）。計算はプレビューや確定と同じ `moveDraggedVertexSet`（教訓 5.29/5.30）。
 *
 * 辺に頂点を足すときは、予約した ID だけを返す。どのリングにもまだ無いので、置き換えは起きない。地物全体の移動では
 * 空を返す。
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

/** `p` を、`ref` に最も近い周回（±360°）の経度で表す。1 フレームの移動は小さいので、最も近い周回が正しい（R3）。 */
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
  // 集約地物は独自の形状や頂点を持たない。領域は下位領域から算出され、下位領域は別の地物として
  // 個別に処理される。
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
 * 引いている頂点が留まるべき親の領域 {@link ParentContainment} を作る（受け入れ基準6 第4項、FR-89）。穴の頂点は、
 * 穴を開けた領土の内側に、飛び地の頂点は、その穴の内側に留める。
 *
 * ポリゴンは親のリングの外周だけで作り、親が持つほかの穴は抜かない。必要なのは、越えてはならない直近の境界だけで
 * ある。滑ったときの強調表示に使う辺も返す。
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
  // 親のリングも動く頂点を持つことがある（穴が領土と接しているときや、一緒に動く頂点が親にあるとき）。そのときは
  // 親の境界も動くので、つながる辺を障害物から外し、輪郭は動いた後の形を使う（HB4-2）。
  const parentIds: readonly (readonly VertexId[])[] = [parent.vertexIds];
  let polygon = previewPolygon([parentRing], parentIds, movingPositions);
  // 動かない辺は、元の ID と座標の並びから取る。下で足す頂点を入れた後の並びを使うと、ほかの辺の添字が変わる。
  const edges = ringEdges(feature.id, `parent:${parentRingId}`, polygon[0]!, parent.vertexIds, moving, edgeAddPair);
  // B71: 親リングが追加対象の辺の両端を連続して参照している場合、確定時には親リングにも同じ頂点が
  // 入る。親の輪郭へ作成中の点を差し込み、その辺は障害物から外す（下の `ringEdges`）。
  if (edgeAddPair !== undefined) {
    const at = movingPositions.get(edgeAddPair.newVertexId);
    const ids = parent.vertexIds;
    const i = ids.findIndex((id, k) => isEdgeAddSharedEdge(id, ids[(k + 1) % ids.length], edgeAddPair));
    if (at !== undefined && i >= 0) {
      const ring = polygon[0]!;
      polygon = [[...ring.slice(0, i + 1), alignedToBranch(at, ring[i]!), ...ring.slice(i + 1)]];
    }
  }
  // 複数頂点をまとめて動かすときに、移動量ごとの親の領域を作るためのデータ（N725-9）。試している
  // 移動量のぶんだけ動く頂点を動かし、その形に対して内外を判定する。移動量のすべてを適用した `polygon` で
  // 判定すると、親の中に収まっている頂点まで外と判定することがある。`polygon` は、主頂点の最初の
  // `constrainSlide` に使う。親の輪が極に触れるときは、どちらの形も、確定時と同じく極の頂点を隣の頂点の真上へ
  // 移してから判定する。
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

/** リングの頂点 ID を、閉じた座標の列に変える。見つからない頂点があれば undefined。 */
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
 * 索引に入れる末端地物 1 件。引いている地物も含めて全部入れ、検索した後で除く。そうすると、どの地物を引いても同じ
 * 索引を使い回せる。
 */
interface NearTerminal {
  readonly featureId: string;
  /** 片ごとに経度を連続した値に直したポリゴン（{@link continuousPolygons}）。 */
  readonly polygons: readonly GeoPolygon[];
  /** {@link polygons} に対応する、片ごとの外接矩形。 */
  readonly pieceBoxes: readonly BBox[];
  /**
   * `vertexIds[p][r][i]` は、`polygons[p][r][i]` にある頂点の ID。動く境界と動かない境界を見分けるために持つ
   * （HB4-2）。
   */
  readonly vertexIds: readonly (readonly WallVertexIds[])[];
  /** この地物のリングが使う頂点の ID。ドラッグで形が変わるかを速く調べるために持つ。 */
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
  /** 頂点 ID ごとの、親のリングの拘束（B173）。 */
  readonly containedRings: ReadonlyMap<VertexId, readonly ContainedRingOwner[]>;
  /** 遅延計算される確定済みの親リングの形状。寿命は (root, time) と同じである。 */
  readonly parentGeometry: Map<LeafFeature, Map<RingId, ParentGeometry | undefined>>;
}

/**
 * 解決した片ごとに、経度を連続した値に直す（B543）。日付変更線を挟んで 180 と -150 のように並んだままだと、地図を
 * 逆向きに 330 度横切る帯として扱われ、遠くの頂点のドラッグまで止まる。
 *
 * 幅が 180 度未満の地物は、保存された値のままで連続しているので変えない。直した頂点は座標の格子に丸め、±360 で
 * 生じた端数を厳密な内外判定に渡さない（教訓 5.45）。頂点の並びは変わらない。
 */
function continuousPolygons(polygons: readonly GeoPolygon[]): readonly GeoPolygon[] {
  const box = multiPolygonBBox(polygons);
  if (box === undefined || box.maxX - box.minX < LONGITUDE_PERIOD / 2) return polygons;
  return alignMultiPolygon(polygons, 0).map((polygon, p) =>
    polygon.map((ring, r) => ring.map((c, i) => (c.lon === polygons[p]![r]![i]!.lon ? c : quantizeCoordinate(c)))),
  );
}

/**
 * (root, time) から {@link NeighboursBuild} を作る。`featuresAt` と `verticesAt` が読む入力はこの 2 つだけなので、
 * キャッシュのキーもこの 2 つでよい。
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
 * 線情報や点情報の頂点か。これらの頂点を引くときは、面情報の境界で止めない。
 *
 * 線情報と点情報は面情報と重なってよく（FR-29）、面情報と頂点を共有しない（FR-30）ので、動かしても面情報の形は
 * 変わらない。止めると、面情報の上に描いた線情報や点情報は、始点がすでに面の中にあるので、まったく動かなくなる。
 * 持ち主の地物が分からないときは、面情報として止める。
 */
function draggedLineOrPoint(draggedFeature: Feature | undefined): boolean {
  return draggedFeature?.kind === FEATURE_KIND.Line || draggedFeature?.kind === FEATURE_KIND.Point;
}

/**
 * {@link buildNeighbours} の結果を 1 件だけ持つキャッシュ。1 回のドラッグ中は root と time が変わらないので、同じ
 * 結果を使い回す。どちらかが変われば作り直す。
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

// --- 一緒に動く頂点の障害物（N725-9） ---
//
// FR-80 では N 個の頂点を同じ量だけ動かし、すべての頂点が FR-28 と FR-89 を満たす必要がある。そのため、一緒に動く
// 頂点にもそれぞれの障害物を渡す。計算量は次のように抑える。
//
// - (A) 索引の検索は、頂点の数によらず一定の回数にする。通る範囲の外接矩形は平行移動の関係にあるので、全部をまとめた
//   矩形で周回ごとに 1 回ずつ検索する。
// - (B) 選んだ頂点が散らばっていると、まとめた矩形が広くなりすぎる。面積の比が {@link UNION_AREA_SLACK} を超えたら
//   頂点ごとに検索する。頂点が多いことを理由に、拘束をやめることはしない。
//   未計測: 頂点ごとに検索した後の割り当ては、N ×（近くの片の数）に比例する。密集した選択では `lowerBoundByMinY` で
//   ほぼ線形に収まるが、多数の密集地に散らばった選択の上限は測っていない。
// - (C) 形は（片, 頂点）ごとでなく、片ごとに 1 回だけ作り、すべての頂点で使い回す。頂点ごとの仕事は、外接矩形の交差を
//   見ることだけになる。
// - (D) 日付変更線（R3）: 形は、各頂点と同じ周回の座標にして渡す。

/**
 * 頂点ごとの検索に切り替える、面積の比（まとめた矩形 / 各頂点の矩形の合計）。密集した選択では矩形が重なって合計が
 * 大きくなるので、余裕を持たせている。
 */
const UNION_AREA_SLACK = 16;

/**
 * 動く頂点がこのフレームで通りうる範囲を、すべて含む外接矩形を返す。
 *
 * `constrainSlide` は接線方向に滑らせて向きを変えるので、`from → from + rawDelta` の線分を囲むだけでは足りない。ただし
 * 接線方向の移動は射影なので、滑った後の位置が押した点から離れる距離は、目標の点までの距離を超えない
 * （`|slid − start| ≤ |target − start| = reach`）。だから、その頂点の押した点 `from + (start − primaryFrom)` を中心とする
 * 半径 `reach` の円と `from` を囲み、座標の丸めのぶん `pad` を足す。
 *
 * `reach` には、`start → preview` の、経度を折り返さない距離を渡す。`constrainSlide` は経度を折り返さず、日付変更線を
 * またぐと長いほうを通るので、折り返した距離では範囲が足りない。
 *
 * 吸着の余白では広げない。速いドラッグでは足りず、遅いドラッグでは広すぎる。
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

/** {@link reachBox} に足す余白。拘束は座標を 1e-7 の格子に丸めるので、その数マスぶんを取る。 */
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
  /** この片がドラッグで形を変えるときは undefined（内外判定をしない。HB4-2）。 */
  readonly candidate: CandidateTerminal | undefined;
}

/**
 * `bbox.minY` の昇順に並んだポリゴン片から、`threshold` 以上になる最初の添字を二分探索で返す。頂点ごとに近くの
 * ポリゴン片をすべて走査しないために使う。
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
 * `dx`（360 度の倍数）だけずらしたポリゴン片と、その辺を返す。長い距離のドラッグでは途中の
 * 面をすべて拾うため、フレームごとに作り直さず、ポリゴン片ごとに使い回す。索引を作り直すと、
 * ポリゴン片と一緒に破棄される。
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
 * 1 つの頂点を引いている間、アダプターが動くたびに呼ぶ検索関数 `neighboursAt(preview, session)` を作る。
 *
 * 始点から届く範囲（{@link sweptBox}）の末端地物を edges・candidates に、プレビューの点の周り（吸着の余白まで）の
 * 末端地物の頂点を snapCandidates に入れる。引いている地物自身は除く。引いている頂点が穴か飛び地のものなら、包含の
 * 拘束も入れる。
 */
export function createNeighboursQuery(
  ctx: NeighboursContext,
): (preview: WorldCoordinate, session: DragSession) => SlideSnapNeighbours {
  // 1 回のドラッグ中は (root, time) が変わらないので、そこから決まる部分（頂点・地物の一覧・索引）は使い回す。毎フレーム
  // 作り直すと、5,000 件の規模で O(n) かかる。編集すると `root` の参照が変わるので、古い索引は使われない。
  const memo = createNeighboursBuildMemo();

  return (preview, session): SlideSnapNeighbours => {
    const root = ctx.getRoot();
    const time = ctx.getTime();
    const build = memo(root, time);
    const { store, features, index, entries, lonExtent, containedRings, parentGeometry } = build;
    const draggedFeatureId = session.target.featureId;

    // 穴・飛び地の包含拘束に使うため、ドラッグ対象の地物自身を取得する。
    const draggedFeature = features.find((f) => f.id === draggedFeatureId);

    // このフレームで動く頂点の ID（HB4-2）。共有頂点は、使うすべてのリングで同じ ID なので、1 つの ID で一緒に動く地物が
    // 全部決まる（FR-30）。FR-80 で一緒に動く頂点も `movingVertexIdsOf` が加える。
    //
    // 辺に頂点を足すときは、予約した ID がまだどのリングにも無いので、これでは何も除けない。隣と共有する辺は、下の
    // `edgeAddPair` で障害物と内外判定から外す（B71）。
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

    // 吸着の候補を探す矩形。プレビューの点を中心に、吸着の余白だけ広げる。
    //
    // 日付変更線の反対側に保存された隣の地物（プレビューが 179.5°、隣が -179.5° など）も拾えるよう、索引の地物と
    // 重なりうる周回を全部検索し、地物ごとに重複を除く（R3）。カメラの経度は [-180, 180) に収めないので（FR-07）、
    // プレビューが保存された座標から何周も離れることがある。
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
          // 索引は引いている地物も含むので、ここで除く。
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
      // 動く頂点を使う隣の地物は、一緒に形が変わる（FR-30）。その頂点につながる辺だけを除き、ほかの辺は
      // 障害物として残す（FR-28）。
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
        // 形が変わる片は、内外判定の候補に入れない（HB4-2）。地物ごとではなく片ごとに決めるので、動かない片の判定は
        // 残る。次の理由で、どちらの輪郭も判定に使えない。
        //
        // - 確定済みの輪郭は、ドラッグが始まると古くなる。
        // - プレビューの輪郭では、引いている頂点が輪郭の頂点なので、答えは常に「境界上」になるはずだが、
        //   `constrainSlide` は目標を座標の格子に丸めるので「内側」になることがあり、無関係な辺に沿って滑る。
        //   また `constrainSlide` は押した位置の `start` も調べ、それが外側にあることを前提にしている。プレビューの輪郭が
        //   `start` を含むと、頂点が動かない辺に貼り付くか、ドラッグが止まる。
        //
        // 候補から外しても漏れは無い。形が変わる隣の地物へ入るときは、必ず動かない辺を通り、その辺は `edges` にある。
        // 残る候補は確定済みの形だけなので、`start` は必ずその外側にある（FR-28）。
        if (changes) continue;
        for (const { polygon } of placed) candidates.push({ featureId: near.featureId, polygon });
      }
    }

    // 候補は、ドラッグ中の点と同じ周回の座標で返す。`withinMargin` は日付変更線の向こう側の頂点も拾うが、
    // `worldToScreen` は経度を折り返さない。そのため、保存された座標のままでは `decideSnap` 上で 1 周ぶん
    // 離れてしまい、吸着が効かない。共有判定は頂点の ID で行うため、周回を合わせても相手は変わらない。
    const pushIfNear = (c: SnapCandidate): void => {
      if (!withinMargin(c.position, preview, margin)) return;
      snapCandidates.push({ vertexId: c.vertexId, position: alignedToBranch(c.position, preview) });
    };
    // 吸着先は、引いている地物と同じ種類の地物の頂点だけにする（面情報どうし・線情報どうし。FR-30）。点情報は、どの地物
    // とも共有しない。引いているのが点情報か、持ち主が分からなければ、候補は無い。
    const snapKind =
      draggedFeature?.kind === FEATURE_KIND.Leaf || draggedFeature?.kind === FEATURE_KIND.Line
        ? draggedFeature.kind
        : null;
    // 引いている頂点と同じリングや線情報の頂点には吸着しない（FR-32）。吸着すると、同じ頂点が 2 度並ぶ。共有頂点では、
    // 隣の面情報のリングも調べる（B100）。候補の持ち主は近くの面情報なので、調べるのも近くの面情報だけでよい。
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

    // ドラッグ中の頂点が穴か飛び地のものなら、包含関係も確認する（FR-89）。`ringId` は、頂点の移動と頂点の
    // 追加のときだけ存在する。
    const ringId =
      'ringId' in session.target ? session.target.ringId : undefined;
    const draggedLeaf =
      draggedFeature !== undefined && draggedFeature.kind === FEATURE_KIND.Leaf
        ? draggedFeature
        : undefined;
    // 親のリングに入れるプレビューの座標は、座標の格子に丸める。`constrainSlide` は目標を格子に丸めて判定するので、
    // 丸めずに渡すと「境界上」が「外側」になり、頂点が押した位置から動かなくなる。
    //
    // 丸めは、必要になったときにだけ行う。`quantizeCoordinate` は有限でない座標で例外を投げるので、使わない経路では
    // 呼ばない。
    let previewOnGridCache: WorldCoordinate | undefined;
    const previewOnGrid = (): WorldCoordinate =>
      (previewOnGridCache ??= quantizeCoordinate(preview));
    let movingPositionsCache: MovingPositions | undefined;
    const movingPositions = (): MovingPositions => {
      movingPositionsCache ??= movingPositionsFor(session, store, previewOnGrid());
      return movingPositionsCache;
    };

    // この頂点を共有して一緒に動くすべてのリングの、親を調べる（B173）。親は引く先の近くにあるとは限らないので、近くの
    // 索引からは求められない。引いているリングを先頭に、重複しない親を並べる。
    let byParent: Map<ParentGeometry, Map<number, ParentContainment>> | undefined;
    const grabbed: GrabbedVertex | undefined = edgeAddPair !== undefined || session.draggedVertexId === undefined || origin === undefined
      ? undefined : { id: session.draggedVertexId, from: origin };
    const containmentForOwner = ({ feature, parent }: ContainedRingOwner, ref: number): ParentContainment | undefined => {
      let cached = parentGeometry.get(feature);
      if (cached === undefined) { cached = new Map(); parentGeometry.set(feature, cached); }
      if (!cached.has(parent.id)) {
        const raw = ringCoordinates(parent, store);
        // 一周の親は、点をつないだだけでは閉じた領域にならない。ここでは止めず、外へ出たかどうかは確定時の
        // チェックで判定する。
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
        // 周回をずらした座標は、基準のほかに 2 つまでしか保持しない。カーソルが何周動いても増えない。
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
      // 足す頂点は、まだどのリングにも無い。確定で入るのは、同じ辺を持つリングだけである（B71）。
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

    // 一緒に動く頂点の障害物（FR-80 × FR-28/FR-89）。頂点が 1 つだけのドラッグでは作らない。
    const companionIds = session.companionVertexIds;
    const primaryId = session.draggedVertexId;
    let movingSet: SlideSnapNeighbours['movingSet'];
    // 面情報に制約されない線情報・点情報の集合ドラッグでは、一緒に動く頂点に対しても面情報の障害
    // 物を構築しない（1-1）。
    if (!freeOfAreas && companionIds !== undefined && companionIds.size > 0 && primaryId !== undefined) {
      const primaryVertex = getVertex(store, primaryId);
      if (primaryVertex !== undefined) {
        const primaryFrom = primaryVertex.coordinate;
        // 押した位置と、記録されている頂点の位置の差。エッジ滑りは押した位置を、移動量は記録された位置を基準にする。
        // 周回の複製を押しても 360° の差にならないよう、経度は最短の向きで測る（R3）。
        const pressOffset = rigidMoveDelta(primaryFrom, session.start);
        // 押した位置から動きうる最大の距離。拘束と同じく格子に丸めた座標で、経度を折り返さずに測る（理由は
        // {@link reachBox}）。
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

        // 索引内の要素が、一緒に動く頂点のいずれかの範囲に重なりうる周回。後続の検索と振り分けで
        // 使う。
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

        // 近くの片を緯度の順に並べ、各頂点が一部だけを走査するようにする。`maxPieceHeight` で、重なりうる片がどれだけ
        // 手前から始まるかを抑える。並べないと「動く頂点の数 × 近くの片の数」かかり、海岸線のような細長い選択で
        // 500 × 400 の規模だと、フレーム時間が 2 倍になる。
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
            // (D) この片が頂点の近くに来る周回を求め、その座標で形を渡す。`constrainSlide` は経度を折り返さないので、
            //     360° 離れた形とは交差しない。世界の半周より広い片は、2 つの周回で近くに来ることがある。
            //
            // ここは最も内側のループで、割り当ての負荷が比較そのものより大きいと実測した。{@link wholeTurnsOver} や
            // `bboxesIntersect` は使わず、周回の一覧をループで回す。
            for (const dx of setTurns) {
              if (box.minX > pb.maxX + dx || box.maxX < pb.minX + dx) continue;
              // `push(...piece.edges)` にしない。ポリゴン片が数千本の辺を持つことがあり、引数の配列の割り当てが最も
              // 重い負荷になるうえ、引数の数の上限に達するおそれがある。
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

/** `moving` のどれかの ID が `owned` に含まれるか。小さいほうの集合を走査する。 */
function referencesAny(owned: ReadonlySet<string>, moving: MovingVertexIds): boolean {
  if (moving.size === 0 || owned.size === 0) return false;
  for (const id of moving) {
    if (owned.has(id)) return true;
  }
  return false;
}

/**
 * ポリゴン片（外周と穴）が、このフレームで動く頂点を使っているか。使っていれば形が変わるので、内外判定に使わない
 * （HB4-2）。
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

/**
 * `p` が `centre` から `margin`（世界座標の単位、正方形で判定）以内にあれば true。経度は最短の向きで測る。
 * 179.5° と −179.5° の差は 1° である（R3）。吸着するかどうかは `decideSnap` が決める。
 */
function withinMargin(p: WorldCoordinate, centre: WorldCoordinate, margin: number): boolean {
  return (
    Math.abs(shortestLonDeltaDeg(p.lon, centre.lon)) <= margin &&
    Math.abs(p.lat - centre.lat) <= margin
  );
}
