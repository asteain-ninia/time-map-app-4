// 頂点のドラッグ中に、辺に沿って滑らせる処理と吸着に渡す、近くの地物を探す
// （{@link SlideSnapNeighbours}）。
//
// - `edges`: 近くのほかの末端地物の辺。壁になる。
// - `candidates`: それらの末端地物の多角形。内側か外側かを調べる。
// - `snapCandidates`: 近くのほかの地物の頂点。吸着の候補。
// - `containment`: 穴か飛び地の頂点なら、出てはいけない上位の輪。
//
// 壁にするのは、いま動かない辺だけ。共有頂点につながる隣の辺も一緒に動くので、頂点の id で見分けて
// 除く。残すと、頂点が自分の境に沿って滑ってしまう。座標では見分けない。同じ座標の別の頂点は
// 動かないので、壁のままにする必要がある。
//
// 候補は索引で絞り、全部の地物は調べない。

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
import type { DisplayControlInput } from '../../render/display-pipeline';
import type { FilterState } from '../discovery/index';
import { resolveDisplayFor } from './display-resolution-cache';
import { vertexOwnersWithOmitted } from './filtered-display';

/** 近くの形を探すときに読む、いまの記録と年。描画のたびに読み直す。 */
export interface NeighboursContext {
  /** いまの確定済みの記録。 */
  readonly getRoot: () => DomainProject;
  /** 形を調べる歴上点。 */
  readonly getTime: () => TimePoint;
  /** 吸着だけに適用する表示条件。省略する呼び出しでは、全地物を候補にする。 */
  readonly getSnapDisplay?: () => { readonly control: DisplayControlInput; readonly filter: FilterState };
  /**
   * 吸着の許容範囲を、いまの拡大率で度に直したもの。探す矩形を広げるためだけに使う。吸着するかは
   * `decideSnap` が画面の座標で決める。有限でないか負なら、広げない。
   */
  readonly snapWorldMargin: () => number;
}

/** 一緒に動く頂点の id。つながる辺は、壁にしない。 */
type MovingVertexIds = ReadonlySet<string>;

/**
 * 辺に頂点を足すドラッグで、押した辺の両端の頂点の id。足す頂点はまだどの輪にも無いので、
 * {@link MovingVertexIds} では、隣と共有する辺を壁から外せない。両端がこの組の辺だけを、
 * 動く辺とする。両端を {@link MovingVertexIds} に入れると、その先の辺まで壁でなくなる。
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

/** ポリゴン片のどれかのリングが、頂点を足す辺を持つか。持つ片は、ドラッグで形が変わる。 */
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
 * 1 つの輪の、壁になる辺。動く頂点につながる辺は除く。`vertexIds` は `ring` と同じ並び。
 * 無ければ、全部残す。`edgeKey` には元の番号を使い、除いても振り直さない。フレームをまたいでも
 * 同じ辺を指すためである。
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
    // 世界を一周する面を極までふさぐ辺は、本物の境ではないので、壁にしない（`circling-walls.ts`）。
    if (vertexIds !== undefined && (aId === undefined || bId === undefined)) continue;
    // ドラッグ操作と一緒に動く辺は、このフレームでは障害物ではない。
    if ((aId !== undefined && moving.has(aId)) || (bId !== undefined && moving.has(bId))) {
      continue;
    }
    // 足す頂点が入る共有辺は、隣でも形が変わるので、壁にしない。その両隣の辺は、壁のまま残す。
    if (isEdgeAddSharedEdge(aId, bId, edgeAddPair)) continue;
    // 返す辺に、頂点の id は入れない。`constrainSlide` は、渡された辺をすべて壁とする。
    // 動く辺を除くのは、この関数の役目である。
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
 * 末端地物の多角形と、同じ並びの頂点の id。形を求められなければ `undefined`。
 * `vertexIds[p][r][i]` は、`polygons[p][r][i]` の頂点になる。
 */
function resolveTerminalGeometry(
  feature: Feature,
  store: VertexStore,
): { polygons: readonly GeoPolygon[]; vertexIds: readonly (readonly WallVertexIds[])[]; ownedVertexIds: ReadonlySet<string> } | undefined {
  if (feature.kind !== FEATURE_KIND.Leaf) return undefined;
  const pieces = leafShapePieces(feature.shape);
  if (pieces === undefined) return undefined;
  // `resolveLeafShape` は使わない。使うと、`leafShapePieces` が 2 回走る。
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

/** 動く頂点の、いまの位置。確定と同じ `moveDraggedVertexSet` で作る。 */
type MovingPositions = ReadonlyMap<string, WorldCoordinate>;

/**
 * 動く頂点を、いまの位置に置き換えた多角形。穴や飛び地の頂点が、出てはいけない上位の
 * 輪（{@link ParentContainment}）に使う。
 *
 * - 頂点ごとに {@link MovingPositions} の位置を使う。全部を主な頂点の位置に置くと、
 *   上位の輪に動く頂点が 2 つ以上あるとき、輪郭がつぶれる。
 * - 主な頂点の位置は、座標の目盛りに丸めてから渡す。`constrainSlide` は丸めた点で調べるので、
 *   丸めないと「境界の上」が「内側」や「外側」になる。
 * - 経度は、元の座標に最も近い周に合わせる。日付変更線の反対側で、輪郭が裂けないようにする。
 *
 * {@link CandidateTerminal} には使わない。動く頂点が無ければ、そのまま返す。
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
 * 動くすべての頂点の位置。主な頂点は `previewOnGrid` に置き、一緒に動く頂点は同じ量だけ動かす。辺に
 * 頂点を足すときは、予約した id だけを含める。地物全体の移動では空になる。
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

/** `p` の経度を、`ref` に最も近い周（±360 度）に直す。 */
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
  // 集約地物は、自分の形も頂点も持たない。下位領域は、別の地物として扱う。
  if (feature.kind !== FEATURE_KIND.Leaf) return out;
  // すべての輪の頂点。輪どうしで共有する頂点は、1 度だけ入れる。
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
 * 穴か飛び地の頂点が、出てはいけない範囲。穴の頂点は領土の内側、飛び地の頂点はその穴の内側に
 * 留める。
 *
 * 使うのは、上位の輪の外周だけ。ほかの穴は抜かない。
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
  // 上位の輪も、動く頂点を持つことがある。そのときは、つながる辺を壁から外し、動いた後の輪郭を
  // 使う。
  const parentIds: readonly (readonly VertexId[])[] = [parent.vertexIds];
  let polygon = previewPolygon([parentRing], parentIds, movingPositions);
  // 動かない辺は、頂点を足す前の並びから取る。足した後の並びでは、ほかの辺の番号が変わる。
  const edges = ringEdges(feature.id, `parent:${parentRingId}`, polygon[0]!, parent.vertexIds, moving, edgeAddPair);
  // 上位の輪が、押した辺を持っていれば、確定のときにその輪にも同じ頂点が入る。輪郭に追加中の点を
  // 含め、その辺は壁から外す。
  if (edgeAddPair !== undefined) {
    const at = movingPositions.get(edgeAddPair.newVertexId);
    const ids = parent.vertexIds;
    const i = ids.findIndex((id, k) => isEdgeAddSharedEdge(id, ids[(k + 1) % ids.length], edgeAddPair));
    if (at !== undefined && i >= 0) {
      const ring = polygon[0]!;
      polygon = [[...ring.slice(0, i + 1), alignedToBranch(at, ring[i]!), ...ring.slice(i + 1)]];
    }
  }
  // 複数の頂点を一緒に動かすとき、移動の量ごとの範囲を作る材料。全部を動かした `polygon` で
  // 調べると、収まっている頂点まで外と判定することがある。`polygon` は、主な頂点の最初の
  // `constrainSlide` に使う。
  //
  // 上位の輪が極に触れるときは、確定と同じように、極の頂点を隣の真上へ動かしてから調べる。
  const committedRing = parentRing;
  const movingMask = parent.vertexIds.map((vid) => moving.has(vid));
  const regionAtScaledDelta = (offset: { lon: number; lat: number }): GeoPolygon => [
    continuousCorners(committedRing.map((c, i) =>
      movingMask[i] === true ? { lon: c.lon + offset.lon, lat: c.lat + offset.lat } : c,
    )),
  ];
  // つかんだ頂点が `p` にあるときの、上位の輪の形。つかんだ頂点には、端数が出ないように `p`
  // をそのまま置く。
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

/** 輪の頂点の id を、閉じた座標の列に直す。見つからない頂点があれば undefined。 */
function ringCoordinates(ring: Ring, store: VertexStore): GeoRing | undefined {
  const coords: WorldCoordinate[] = [];
  for (const vid of ring.vertexIds) {
    const v = getVertex(store, vid);
    if (v === undefined) return undefined; // 一部の頂点だけ欠けたリングは作らない。
    coords.push(v.coordinate);
  }
  return coords;
}

/**
 * 索引に入れる末端地物。動かしている地物も入れ、探した後で除く。どの地物を動かしても、
 * 同じ索引を使える。
 */
interface NearTerminal {
  readonly featureId: string;
  /** 経度を連続した値に直した多角形（{@link continuousPolygons}）。 */
  readonly polygons: readonly GeoPolygon[];
  /** {@link polygons} に対応する、片ごとの外接矩形。 */
  readonly pieceBoxes: readonly BBox[];
  /** `vertexIds[p][r][i]` は、`polygons[p][r][i]` の頂点の id。 */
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

/** (root, time) だけで決まり、ドラッグ中は変わらない材料。 */
interface NeighboursBuild {
  readonly store: VertexStore;
  readonly features: readonly Feature[];
  readonly index: SpatialIndex<NearTerminal>;
  readonly entries: readonly IndexEntry<NearTerminal>[];
  /** `entries` 全体の経度の範囲。索引を何周分検索するかを決める。 */
  readonly lonExtent: { readonly min: number; readonly max: number };
  /** 頂点 ID ごとの、親のリングの拘束。 */
  readonly containedRings: ReadonlyMap<VertexId, readonly ContainedRingOwner[]>;
  /** 遅延計算される確定済みの親リングの形状。寿命は (root, time) と同じである。 */
  readonly parentGeometry: Map<LeafFeature, Map<RingId, ParentGeometry | undefined>>;
}

/**
 * 多角形の経度を、連続した値に直す。日付変更線をはさんで 180 と -150 のように並んだままだと、
 * 地図を 330 度横切る面とみなされ、遠くの頂点のドラッグまで止まる。
 *
 * 幅が 180 度未満なら、そのままで連続している。直した頂点は座標の目盛りに丸め、360 度を足した
 * 端数を残さない。頂点の並びは変わらない。
 */
function continuousPolygons(polygons: readonly GeoPolygon[]): readonly GeoPolygon[] {
  const box = multiPolygonBBox(polygons);
  if (box === undefined || box.maxX - box.minX < LONGITUDE_PERIOD / 2) return polygons;
  return alignMultiPolygon(polygons, 0).map((polygon, p) =>
    polygon.map((ring, r) => ring.map((c, i) => (c.lon === polygons[p]![r]![i]!.lon ? c : quantizeCoordinate(c)))),
  );
}

/** (root, time) から {@link NeighboursBuild} を作る。 */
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
 * 線情報か点情報の頂点か。面情報と重なってよいので、面の境で止めない。止めると、面の上に描いた
 * 線情報や点情報が動かせない。どの地物か分からなければ、面情報として止める。
 */
function draggedLineOrPoint(draggedFeature: Feature | undefined): boolean {
  return draggedFeature?.kind === FEATURE_KIND.Line || draggedFeature?.kind === FEATURE_KIND.Point;
}

/**
 * {@link buildNeighbours} の結果を 1 件だけ覚える。1 回のドラッグ中は、root も
 * time も変わらない。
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

// 一緒に動く頂点の壁。すべての頂点が FR-28 と FR-89 を守る必要があるので、頂点ごとに渡す。
// 計算の量は、次のように抑える。
//
// - 通る範囲は、どの頂点も同じ形なので、全部をまとめた矩形で 1 回だけ索引を探す。
// - 頂点が散らばっていると、まとめた矩形が広くなりすぎる。面積の比が {@link UNION_AREA_SLACK} を
//   超えたら、頂点ごとに探す。頂点が多くても、壁を調べるのはやめない。
// - 形は面の片ごとに 1 回だけ作り、すべての頂点で使い回す。
//
// 多くの所に散らばった選択で、どこまで遅くなるかは測っていない。

/** 頂点ごとに探すほうへ切り替える面積の比（まとめた矩形 ÷ 頂点ごとの矩形の合計）。 */
const UNION_AREA_SLACK = 16;

/**
 * 動く頂点が通りうる範囲を、すべて含む矩形。
 *
 * `constrainSlide` は辺に沿って向きを変えるので、まっすぐな線を囲むだけでは足りない。ただし、
 * 押した点からの距離は `reach` を超えない。だから、押した点を中心とする半径 `reach` の円と
 * `from` を囲み、丸めの分 `pad` を足す。
 *
 * `reach` には、経度を折り返さない距離を渡す。`constrainSlide` は経度を折り返さないので、
 * 折り返した距離では足りない。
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

/** つかんだ頂点が、押した点か記録の位置（`origin`）から `preview` までに通りうる範囲。 */
function sweptBox(start: WorldCoordinate, origin: WorldCoordinate | undefined, preview: WorldCoordinate): BBox {
  const from = (p: WorldCoordinate): BBox =>
    reachBox(p, 0, 0, Math.hypot(preview.lon - p.lon, preview.lat - p.lat), REACH_BOX_PAD);
  return origin === undefined ? from(start) : unionBox([from(start), from(origin)])!;
}

/** {@link reachBox} に足す余白。座標の目盛り（1e-7 度）の数個分。 */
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

/** `b` を経度方向だけに平行移動する。緯度に周期性はない。 */
function shiftBox(b: BBox, dx: number): BBox {
  return { minX: b.minX + dx, minY: b.minY, maxX: b.maxX + dx, maxY: b.maxY };
}

/** 近傍のポリゴン片 1 つを表す。形状データは集合全体で 1 回だけ生成する（C）。 */
interface NearPiece {
  readonly featureId: string;
  readonly bbox: BBox;
  readonly edges: readonly BoundaryEdge[];
  /** この片の形がドラッグで変わるときは undefined。内側か外側かを調べない。 */
  readonly candidate: CandidateTerminal | undefined;
}

/** `bbox.minY` の順に並んだ片から、`threshold` 以上になる最初の番号を二分探索で返す。 */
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

/** 経度を `dx`（360 度の倍数）だけずらす。端数は、座標の目盛りに丸めて除く。 */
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
 * `dx`（360 度の倍数）だけずらした片と、その辺。長いドラッグでは多くの面を拾うので、作り直さずに
 * 使い回す。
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
 * 頂点を動かすたびに呼ぶ関数 `neighboursAt(preview, session)` を作る。
 *
 * 通りうる範囲（{@link sweptBox}）の末端地物を `edges` と `candidates` に、いまの点の周りの
 * 頂点を `snapCandidates` に入れる。動かしている地物は除く。穴か飛び地の頂点なら、出てはいけない
 * 範囲も入れる。
 */
export function createNeighboursQuery(
  ctx: NeighboursContext,
): (preview: WorldCoordinate, session: DragSession) => SlideSnapNeighbours {
  // 1 回のドラッグ中は、(root, time) で決まるデータを使い回す。毎フレーム作り直すと、件数に比例して
  // 遅くなる。
  const memo = createNeighboursBuildMemo();

  return (preview, session): SlideSnapNeighbours => {
    const root = ctx.getRoot();
    const time = ctx.getTime();
    const build = memo(root, time);
    const { store, features, index, entries, lonExtent, containedRings, parentGeometry } = build;
    const draggedFeatureId = session.target.featureId;

    // 穴・飛び地の包含拘束に使うため、ドラッグ対象の地物自身を取得する。
    const draggedFeature = features.find((f) => f.id === draggedFeatureId);

    // 一緒に動く頂点の id。共有頂点は、どの輪でも同じ id なので、これだけで一緒に動く地物が決まる。
    //
    // 辺に足す頂点は、まだどの輪にも無い。隣と共有する辺は、下の `edgeAddPair` で壁から外す。
    const movingVertexIds: MovingVertexIds = movingVertexIdsOf(session);
    // 面情報の辺に頂点を足すときだけ持つ。
    const edgeAddPair: EdgeAddPair | undefined =
      session.target.tool === EDIT_TOOL.EdgeAdd && draggedFeature?.kind === FEATURE_KIND.Leaf
        ? {
            startVertexId: session.target.startVertexId,
            endVertexId: session.target.endVertexId,
            newVertexId: session.target.newVertexId,
          }
        : undefined;
    // 線情報と点情報の頂点を動かすときは、面情報を壁にしない。
    const freeOfAreas = draggedLineOrPoint(draggedFeature);

    // 吸着の候補を探す矩形。日付変更線の反対側にある隣（179.5 度と -179.5 度など）も拾えるように、
    // 重なりうる周をすべて探す。地図は何周も動かせるので、いまの点が、記録の座標から何周も
    // 離れていることもある。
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
    // 壁は、始点から終点までに通りうる範囲から拾う。終点の近くだけでは、途中の面を飛び越える。
    // 吸着の候補は、終点の近くだけから採る（`nearFeatureIds`）。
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
    // このドラッグが通る経度の範囲。`constrainSlide` は経度を折り返さないので、片はこの範囲と同じ
    // 周に合わせて渡す。
    const spanMinX = Math.min(session.start.lon, preview.lon, sweep?.minX ?? Infinity) - margin;
    const spanMaxX = Math.max(session.start.lon, preview.lon, sweep?.maxX ?? -Infinity) + margin;
    // 線情報と点情報のドラッグでは、面情報は壁にも吸着の候補にもならない。
    const nearFeatureIds = new Set(freeOfAreas ? [] : nearHits.map((hit) => hit.ref.featureId));
    for (const hit of freeOfAreas ? [] : [...nearHits, ...sweptHits]) {
      const near = hit.ref;
      // 動く頂点を使う隣の地物は、一緒に形が変わる。その頂点につながる辺だけを除き、
      // ほかの辺は壁のまま残す。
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
          // 範囲にかからない片（同じ地物の離れた片）は、いまの点に近い周で渡す。
          const center = (pieceBox.minX + pieceBox.maxX) / 2;
          turns.push(anchorLonToRef(center, preview.lon) - center);
        }
        const changes = pieceReferencesMoving(ids, moving) || pieceHasEdgeAddSharedEdge(ids, edgeAddPair);
        const placed = turns.map((dx) => placedPiece(near, p, dx));
        for (const piece of placed) {
          const walls = changes ? polygonEdges(near.featureId, p, piece.polygon, ids, moving, edgeAddPair) : piece.edges;
          for (const e of walls) edges.push(e);
        }
        // 形が変わる片は、内側か外側かを調べる候補に入れない。前の輪郭は、動かし始めると古くなる。
        // 動かした輪郭では、つかんだ頂点が輪郭の頂点なので、丸めで「内側」と判定され、
        // 関係のない辺に沿って滑ることがある。
        //
        // 外しても漏れは無い。形が変わる隣へ入るときは、必ず動かない辺を通り、その辺は
        // `edges` にある。片ごとに決めるので、動かない片の判定は残る。
        if (changes) continue;
        for (const { polygon } of placed) candidates.push({ featureId: near.featureId, polygon });
      }
    }

    // 吸着の候補は、いまの点と同じ周の座標で返す。`decideSnap` は経度を折り返さないので、
    // 日付変更線の向こうの頂点が、1 周離れて見えてしまう。
    const pushIfNear = (c: SnapCandidate): void => {
      if (!withinMargin(c.position, preview, margin)) return;
      snapCandidates.push({ vertexId: c.vertexId, position: alignedToBranch(c.position, preview) });
    };
    // 吸着先は、同じ種類の地物の頂点だけ。点情報か、どの地物か分からなければ、候補は無い。
    const snapKind =
      draggedFeature?.kind === FEATURE_KIND.Leaf || draggedFeature?.kind === FEATURE_KIND.Line
        ? draggedFeature.kind
        : null;
    // 同じ輪や同じ線情報の頂点には吸着しない。吸着すると、同じ頂点が 2 度並ぶ。共有頂点では、
    // 隣の輪も調べる。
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
    // 辺に足す頂点は、まだどの輪にも無いので、足す先の輪か線情報の頂点を、すべて除く。
    // その辺を共有する隣の輪・線にも確定で同じ頂点が入るので、隣がすでに持つ頂点も除く
    // （B1529。吸着すると隣の側で同じ頂点が 2 度並び、共有していた辺が離れる）。
    if (session.target.tool === EDIT_TOOL.EdgeAdd && draggedFeature !== undefined) {
      const addTo = session.target.ringId;
      if (draggedFeature.kind === FEATURE_KIND.Line) {
        for (const id of draggedFeature.vertexIds) ringMates.add(id);
      } else if (draggedFeature.kind === FEATURE_KIND.Leaf) {
        for (const id of draggedFeature.shape.rings.find((r) => r.id === addTo)?.vertexIds ?? []) {
          ringMates.add(id);
        }
      }
      const pair: EdgeAddPair = {
        startVertexId: session.target.startVertexId,
        endVertexId: session.target.endVertexId,
        newVertexId: session.target.newVertexId,
      };
      const noteSharedEdgeContainer = (ids: readonly VertexId[], cyclic: boolean): void => {
        const n = ids.length;
        const pairs = cyclic ? n : n - 1;
        for (let i = 0; i < pairs; i += 1) {
          if (isEdgeAddSharedEdge(ids[i], ids[(i + 1) % n], pair)) {
            for (const id of ids) ringMates.add(id);
            return;
          }
        }
      };
      for (const f of features) {
        if (f.kind === FEATURE_KIND.Line) noteSharedEdgeContainer(f.vertexIds, false);
        else if (f.kind === FEATURE_KIND.Leaf) {
          for (const ring of f.shape.rings) noteSharedEdgeContainer(ring.vertexIds, true);
        }
      }
    }
    if (snapKind !== null) {
      // 作図と同じ頂点の表を使う。表示条件と深さが変わらなければ、描画・当たり判定の
      // キャッシュから受け取る。隠れた面も、壁・重なりの判定と同じ輪を調べる相手には残す。
      const display = ctx.getSnapDisplay?.();
      const owners = display === undefined ? undefined
        : vertexOwnersWithOmitted(resolveDisplayFor(root, time, display.control), display.filter);
      for (const f of features) {
        if (f.id === draggedFeatureId || f.kind !== snapKind) continue;
        // 面情報は近くの末端地物の頂点だけを使い、線情報は余白以内の全頂点を使う。
        if (f.kind === FEATURE_KIND.Leaf && !nearFeatureIds.has(f.id)) continue;
        for (const c of featureSnapCandidates(f, store)) {
          if (!ringMates.has(c.vertexId) && (owners === undefined || owners.has(c.vertexId))) pushIfNear(c);
        }
      }
    }

    // 穴か飛び地の頂点なら、出てはいけない範囲も調べる。`ringId` があるのは、頂点の移動と
    // 追加のときだけ。
    const ringId =
      'ringId' in session.target ? session.target.ringId : undefined;
    const draggedLeaf =
      draggedFeature !== undefined && draggedFeature.kind === FEATURE_KIND.Leaf
        ? draggedFeature
        : undefined;
    // 上位の輪に置く座標は、目盛りに丸める。丸めないと、「境界の上」が「外側」になり、頂点が
    // 動かなくなる。`quantizeCoordinate` は有限でない座標で例外を投げるので、必要なときだけ丸める。
    let previewOnGridCache: WorldCoordinate | undefined;
    const previewOnGrid = (): WorldCoordinate =>
      (previewOnGridCache ??= quantizeCoordinate(preview));
    let movingPositionsCache: MovingPositions | undefined;
    const movingPositions = (): MovingPositions => {
      movingPositionsCache ??= movingPositionsFor(session, store, previewOnGrid());
      return movingPositionsCache;
    };

    // この頂点を使うすべての輪の、上位の輪を調べる。近くにあるとは限らないので、
    // 索引からは求められない。動かしている輪を先頭に、重複なく並べる。
    let byParent: Map<ParentGeometry, Map<number, ParentContainment>> | undefined;
    const grabbed: GrabbedVertex | undefined = edgeAddPair !== undefined || session.draggedVertexId === undefined || origin === undefined
      ? undefined : { id: session.draggedVertexId, from: origin };
    const containmentForOwner = ({ feature, parent }: ContainedRingOwner, ref: number): ParentContainment | undefined => {
      let cached = parentGeometry.get(feature);
      if (cached === undefined) { cached = new Map(); parentGeometry.set(feature, cached); }
      if (!cached.has(parent.id)) {
        const raw = ringCoordinates(parent, store);
        // 上位の輪が世界を一周するときは、点をつないでも閉じた範囲にならない。ここでは止めず、
        // 確定のときに調べる。
        if (raw === undefined || raw.length < 3 || parent.circlingSide !== undefined) cached.set(parent.id, undefined);
        else {
          // 経度を連続した値に直した閉じた輪は、(root, time) ごとに 1 回だけ作る。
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
        // 周をずらした座標は、元のほかに 2 つまで持つ。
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
      // 足す頂点は、まだどのリングにも無い。確定で入るのは、同じ辺を持つリングだけである。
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

    // 一緒に動く頂点の壁。頂点が 1 つだけなら作らない。
    const companionIds = session.companionVertexIds;
    const primaryId = session.draggedVertexId;
    let movingSet: SlideSnapNeighbours['movingSet'];
    // 線情報と点情報では、一緒に動く頂点にも、面情報の壁を作らない。
    if (!freeOfAreas && companionIds !== undefined && companionIds.size > 0 && primaryId !== undefined) {
      const primaryVertex = getVertex(store, primaryId);
      if (primaryVertex !== undefined) {
        const primaryFrom = primaryVertex.coordinate;
        // 押した位置と、記録の位置の差。滑らせる処理は押した位置を、移動の量は記録の位置を
        // 基準にする。360 度ずれた写しを押しても差が出ないように、経度は短いほうで測る。
        const pressOffset = rigidMoveDelta(primaryFrom, session.start);
        // 押した位置から動き得る最大の距離。目盛りに丸めた座標で、経度を折り返さずに測る（理由は
        // {@link reachBox}）。
        const gridPreview = previewOnGrid();
        const reach = Math.hypot(
          gridPreview.lon - session.start.lon,
          gridPreview.lat - session.start.lat,
        );

        const movers: { readonly id: string; readonly from: WorldCoordinate }[] = [];
        for (const id of companionIds) {
          const v = getVertex(store, id);
          if (v === undefined) continue; // 無い頂点は、確定でも動かない。
          movers.push({ id: v.id as unknown as string, from: v.coordinate });
        }

        const boxOf = (from: WorldCoordinate): BBox =>
          reachBox(from, pressOffset.dLon, pressOffset.dLat, reach, REACH_BOX_PAD);
        const perVertexBoxes = movers.map((m) => boxOf(m.from));
        // 主な頂点の範囲も入れる。縮めた移動の量を、主な頂点の壁でもう一度調べるため。
        const allBoxes = [...perVertexBoxes, boxOf(primaryFrom)];
        const union = unionBox(allBoxes);
        const sumArea = allBoxes.reduce((acc, b) => acc + boxArea(b), 0);
        const probeBoxes =
          union !== undefined && boxArea(union) <= UNION_AREA_SLACK * sumArea
            ? [union] // (A) 検索回数を定数回に抑える。
            : allBoxes; // (B) 頂点が散らばっているため頂点ごとに検索し、打ち切らない。

        // 索引の片が、一緒に動く頂点のどれかに重なりうる周。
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

        // 近くの片を緯度の順に並べ、頂点ごとに一部だけを調べる。`maxPieceHeight` で、
        // どこから調べればよいかが決まる。並べないと「頂点の数 × 片の数」だけかかる。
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
            // この片が頂点の近くに来る周を求め、その座標で渡す。世界の半周より広い片は、
            // 2 つの周で近くに来ることがある。
            //
            // いちばん内側のループで、配列を作るほうが比べるより重い。だから
            // {@link wholeTurnsOver} や `bboxesIntersect` は使わない。
            for (const dx of setTurns) {
              if (box.minX > pb.maxX + dx || box.maxX < pb.minX + dx) continue;
              // `push(...piece.edges)` にしない。辺が数千本あると、引数の配列を作る処理が重く、
              // 引数の数の上限に達することもある。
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

/** `moving` のどれかの id が `owned` にあるか。小さいほうの集合を調べる。 */
function referencesAny(owned: ReadonlySet<string>, moving: MovingVertexIds): boolean {
  if (moving.size === 0 || owned.size === 0) return false;
  for (const id of moving) {
    if (owned.has(id)) return true;
  }
  return false;
}

/** 面の片が、動く頂点を使っているか。使っていれば、内側か外側かを調べるのに使わない。 */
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
 * `p` が `centre` から `margin`（度、正方形）以内か。経度は短いほうで測る。吸着するかは
 * `decideSnap` が決める。
 */
function withinMargin(p: WorldCoordinate, centre: WorldCoordinate, margin: number): boolean {
  return (
    Math.abs(shortestLonDeltaDeg(p.lon, centre.lon)) <= margin &&
    Math.abs(p.lat - centre.lat) <= margin
  );
}
