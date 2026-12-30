// 穴あけの計算の結果を、1 つの編集案に組み立てる。元の地物は id・所属・属性を保って形だけが変わり、
// 新しい末端地物は元の地物の上位領域を継ぐ。
//
// 穴の縁は、2 つの地物が同じ頂点を使う。2 つの形を 1 つの頂点の表から組む（`piece-vertices.ts`。
// 分割と同じ）。範囲が元の外周に内側から接するときは、その角や辺を共有する隣の面情報も同じ頂点を
// 使うように、頂点の対応表と切り口を編集案に載せる。

import {
  createLeafFeature,
  newFeatureOptional,
  type LeafFeature,
  type NewFeatureProperties,
} from '../feature';
import { createEditProposal, type EditProposal } from '../consistency/index';
import { wrapLonDeg } from '../geo/longitude';
import { QUANTIZE_SCALE } from '../geometry/quantize';
import { toSplitSharedEdgeCut, type SplitSharedEdgeCut } from '../knife/proposal';
import { priorRingsOf } from '../promotion/ring-identity';
import {
  buildPieceShape,
  buildRemap,
  buildWorldPieceShape,
  createCarvePool,
  groupVerticesByKey,
  pieceCoordKey,
  type BuiltPieceShape,
} from '../piece-vertices';
import type { TimePoint } from '../time/time-point';
import type { FeatureId, VertexId, ShapeToolIdPorts } from '../ids';
import { isAlternationValid, type Shape } from '../ring';
import type { VertexRemap } from '../shared-vertex';
import { type Vertex, type VertexStore } from '../vertex';
import { REUSE_ALWAYS, seedFromGroups, type VertexReuseCheck, type VertexSeed } from '../vertex-reuse';
import { isPoleLineFill } from '../world-ring/pole-corner';
import { pointsOf } from '../world-ring/world-ring';
import { outlineCrossesItself, type CirclingDrillGeometry, type DrillGeometry } from './drill-geometry';

/**
 * 元の地物の頂点 `groups` に、範囲の点が吸着した既存の頂点を足す（元の地物が同じ位置に頂点を
 * 持たないときだけ）。吸着した頂点も元の頂点と同じ判定で使い回すので、使い回せなければ、
 * その頂点を使う隣の面も新しい頂点へ付け替わる。
 */
function withSnappedVertices(
  groups: ReadonlyMap<string, readonly Vertex[]>,
  snapped: readonly VertexId[],
  store: VertexStore,
): ReadonlyMap<string, readonly Vertex[]> {
  const out = new Map(groups);
  for (const id of snapped) {
    const vertex = store.byId.get(id);
    if (vertex === undefined) continue;
    const key = pieceCoordKey(vertex.coordinate);
    if (!out.has(key)) out.set(key, [vertex]);
  }
  return out;
}

/**
 * 穴あけの 2 つの形を組むときに、元の頂点のどれをそのまま使うかを決める。`newKeys` は、
 * 新しい地物の形に出てくる座標のキー。
 *
 * - 元の地物だけが使う頂点（穴に触れない外周など）は、そのまま使う。元の地物は続くので、
 *   後の年の記録に出てくる頂点でも付け替えない。同じ座標に 2 つ以上あれば、先の 1 つ
 * - 新しい地物も使う頂点（範囲が元の外周の角に重なる・元の頂点が範囲の辺に乗る）は、
 *   分割と同じ判定に通す（{@link seedFromGroups}）。使い回さない座標には新しい id
 *   を付け、元の頂点からの対応を {@link buildRemap} が作る
 */
function buildDrillSeed(
  groups: ReadonlyMap<string, readonly Vertex[]>,
  newKeys: ReadonlySet<string>,
  reusable: VertexReuseCheck,
): VertexSeed {
  const sharedWithNew = new Map<string, readonly Vertex[]>();
  const reuse = new Map<string, Vertex>();
  for (const [key, vertices] of groups) {
    if (newKeys.has(key)) sharedWithNew.set(key, vertices);
    else reuse.set(key, vertices[0]!);
  }
  for (const [key, vertex] of seedFromGroups(sharedWithNew, reusable).reuse) reuse.set(key, vertex);
  return { reuse, originals: groups };
}

/** 2 つの頂点を、目盛り 1 つの内で同じ点と見る幅（度。{@link holeEdgeIsShared}）。 */
const NEAR_DEG = 1.5 / QUANTIZE_SCALE;

/** 極の線の途中の点（{@link isPoleLineFill}）。 */
function poleLineFills(shapes: readonly Shape[], vertices: readonly Vertex[]): ReadonlySet<VertexId> {
  const at = new Map(vertices.map(({ id, coordinate }) => [id, coordinate]));
  return new Set(shapes.flatMap(({ rings }) => rings.flatMap(({ vertexIds }) => vertexIds.filter((id, i) =>
    isPoleLineFill(at.get(vertexIds.at(i - 1)!)!, at.get(id)!, at.get(vertexIds[(i + 1) % vertexIds.length]!)!)))));
}

/**
 * 穴の縁を 2 つの地物が同じ頂点で結んでいるかを確かめる。2 つの形は別々の集合演算の結果なので、
 * 面か範囲に幅が目盛り数個しかない部分があると、同じ点の座標が食い違い、黙って別々の頂点になる。
 *
 * - 元の地物の形だけにある座標は、元の頂点か、範囲が元の辺に外から接しただけの
 *   点でなければならない。接しただけの点は、新しい地物の頂点が目盛り 1 つの内に無い
 *   切り口である。
 *   輪郭が自分と交わる面（`crossesItself`）では認めない。集合演算が交わりをほどいた頂点と
 * 見分けられず、範囲と関係の無い所の形が変わる
 * - 新しい地物の形だけにある座標は、元の外周・穴の上の点でなければならない（範囲の辺が元の外周に
 *   沿う所）
 * - 土地を `world` に持つ計算（`onWorld`）の結果では、極の線の途中の
 *   点（{@link poleLineFills}）は突き合わせない
 *
 * 元の頂点かどうかは、キーが同じか、目盛り 1 つの内で同じ点かで見る。目盛りの境にある座標は、
 * 連続した経度に直して計算すると末尾の桁がずれ、隣の目盛りに分かれることがある。
 */
function holeEdgeIsShared(
  holed: BuiltPieceShape,
  made: BuiltPieceShape,
  groups: ReadonlyMap<string, readonly Vertex[]>,
  sharedEdgeCuts: readonly SplitSharedEdgeCut[],
  vertices: readonly Vertex[],
  onWorld: boolean,
  crossesItself: () => boolean,
): boolean {
  const cutKeys = new Set(sharedEdgeCuts.map((cut) => pieceCoordKey(cut.cutCoordinate)));
  const bodies = new Map(vertices.map((v) => [v.id, v]));
  const near = (id: VertexId, others: Iterable<Vertex | undefined>): boolean => {
    const at = bodies.get(id)?.coordinate;
    if (at === undefined) return false;
    for (const other of others) {
      if (
        other !== undefined &&
        Math.abs(other.coordinate.lat - at.lat) <= NEAR_DEG &&
        Math.abs(wrapLonDeg(other.coordinate.lon - at.lon)) <= NEAR_DEG
      ) {
        return true;
      }
    }
    return false;
  };
  const atOriginal = (key: string, id: VertexId): boolean => groups.has(key) || near(id, [...groups.values()].flat());
  const touchesOnly = (key: string, id: VertexId): boolean =>
    cutKeys.has(key) && !near(id, [...made.byCoord.values()].map((other) => bodies.get(other))) && !crossesItself();
  const fills = onWorld ? poleLineFills([holed.shape, made.shape], vertices) : new Set<VertexId>();
  for (const [key, id] of holed.byCoord) {
    if (made.byCoord.has(key) || atOriginal(key, id) || touchesOnly(key, id) || fills.has(id)) continue;
    return false;
  }
  for (const [key, id] of made.byCoord) {
    if (holed.byCoord.has(key) || cutKeys.has(key) || atOriginal(key, id) || fills.has(id)) continue;
    return false;
  }
  return true;
}

/** 穴あけの編集案。全部の欄をまとめて、1 回で元に戻せる操作として確定する。 */
export interface DrillEditProposal {
  readonly originalFeatureId: FeatureId;
  readonly holedShape: Shape;
  readonly newFeature: LeafFeature;
  /** 新しい地物が継いだ上位領域。最上位なら `undefined`。 */
  readonly inheritedParentId: FeatureId | undefined;
  /** 新しく作った頂点。2 つの地物のどちらの分も入る。 */
  readonly vertices: readonly Vertex[];
  /**
   * 旧→新の頂点の対応表。新しい地物も使う元の頂点のうち、使い回さずに新しいid にしたものだけが
   * 入る（{@link buildDrillSeed}）。範囲が元の地物の中に収まっていれば空。
   */
  readonly vertexRemap: VertexRemap;
  /**
   * 範囲が元の外周・穴に接して、元の辺の途中にできた頂点。その辺を共有する隣の面情報にも同じ
   * 頂点を入れる。範囲が元の地物の中に収まっていれば空。
   */
  readonly sharedEdgeCuts: readonly SplitSharedEdgeCut[];
  readonly touchedFeatureIds: readonly FeatureId[];
}

export interface AssembleDrillInput {
  readonly target: LeafFeature;
  /** 穴をあける前の頂点の表。 */
  readonly store: VertexStore;
  readonly geometry: DrillGeometry | CirclingDrillGeometry;
  readonly newProperties: NewFeatureProperties;
  readonly ids: ShapeToolIdPorts;
  /** 範囲の点が吸着した既存の頂点（{@link withSnappedVertices}）。 */
  readonly snappedVertexIds?: readonly VertexId[];
  /**
   * 元の頂点を新しい地物が使い回してよいかの判定（`createVertexReuseCheck`）。省略すると、
   * いつも使い回す。
   */
  readonly reusable?: VertexReuseCheck;
}

/**
 * 穴あけの編集案を組み立てる。計算の結果を記録に書けないか（土地を `world` に持つ結果だけ）、
 * 穴の縁を共有できなければ undefined を返す。
 */
export function assembleDrillProposal(input: AssembleDrillInput): DrillEditProposal | undefined {
  const { target, store, geometry, newProperties, ids } = input;

  // 2 つの形を 1 つの頂点の表から組み立てる。元の地物を先に組み立て、穴に触れない外周の頂点を元の
  // ID のままにする。
  const groups = groupVerticesByKey(target, store.byId);
  const onWorld = 'world' in geometry;
  const newPoints = 'world' in geometry ? pointsOf(geometry.world.newRegion) : geometry.newRegion.flat(2);
  const newKeys = new Set<string>(newPoints.map(pieceCoordKey));
  const corners = withSnappedVertices(groups, input.snappedVertexIds ?? [], store);
  const existing = buildDrillSeed(corners, newKeys, input.reusable ?? REUSE_ALWAYS);
  const pool = createCarvePool(target, store.byId, onWorld, input.reusable);
  const prior = priorRingsOf(target.shape, store.byId);
  const [builtHoled, builtNew] = 'world' in geometry
    ? [
        buildWorldPieceShape(geometry.world.holedOriginal, ids, pool, existing, prior),
        buildWorldPieceShape(geometry.world.newRegion, ids, pool, existing),
      ]
    : [
        buildPieceShape(geometry.holedOriginal, ids, pool, existing, prior),
        buildPieceShape(geometry.newRegion, ids, pool, existing),
      ];
  if (builtHoled === undefined || builtNew === undefined) return undefined;

  // 切り口から離れた端は共有中の番号をそのまま使う。新しい面の角だけ付け替えが要る。
  const sharedOldIds: VertexId[] = [];
  for (const [key, vertices] of corners) if (newKeys.has(key)) for (const v of vertices) sharedOldIds.push(v.id);
  const vertexRemap = buildRemap(store.byId, sharedOldIds, [builtHoled.byCoord, builtNew.byCoord], pool.endRemap);
  const sharedEdgeCuts = geometry.edgeCuts.map((cut) => toSplitSharedEdgeCut(target.id, cut));
  if (!holeEdgeIsShared(builtHoled, builtNew, groups, sharedEdgeCuts, pool.vertices, onWorld, () => outlineCrossesItself(target, store))) {
    return undefined;
  }

  // 上位領域がその年に存在しなくても、記録された所属をそのまま写す。
  const inheritedParentId = target.parentId;

  const newFeatureId = ids.nextFeatureId();
  const optional = newFeatureOptional(inheritedParentId, newProperties.kindLabel);
  const newFeature = createLeafFeature(
    newFeatureId,
    newProperties.attributes,
    newProperties.color,
    builtNew.shape,
    optional,
  );

  // 領土と穴が交互になっていない形を確定させない。
  if (!isAlternationValid(builtHoled.shape) || !isAlternationValid(builtNew.shape)) {
    throw new Error('drill produced an invalid ring hierarchy (FR-24 alternation)');
  }

  return {
    originalFeatureId: target.id,
    holedShape: builtHoled.shape,
    newFeature,
    inheritedParentId,
    vertices: pool.vertices,
    vertexRemap,
    sharedEdgeCuts,
    touchedFeatureIds: touchedIds(target.id, newFeatureId, inheritedParentId),
  };
}

function touchedIds(
  originalId: FeatureId,
  newId: FeatureId,
  parentId: FeatureId | undefined,
): FeatureId[] {
  const set = new Set<FeatureId>([originalId, newId]);
  if (parentId !== undefined) set.add(parentId);
  return [...set];
}

/**
 * 穴あけの編集案を、確定処理に渡す形式に変換する。編集案の全体を 1 つの値として渡すので、1 回で元に
 * 戻せる。`anchorTime` は編集する時点。
 */
export function toEditProposal(
  proposal: DrillEditProposal,
  anchorTime: TimePoint,
): EditProposal<DrillEditProposal> {
  return createEditProposal(proposal.originalFeatureId, anchorTime, proposal);
}
