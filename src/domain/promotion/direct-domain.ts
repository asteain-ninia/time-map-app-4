// 直轄領の名前と形を組み立てる。
//
// 形は、上位領域の元の形から下位領域を引いた多角形から作る。片も輪もすべて残し、離れた片は
// 1 つの直轄領の飛び地にする。輪の親子は、どの輪がどの輪に収まるかで決める。引き算は呼び出し
// 側（`promote.ts`）が行う。

import {
  quantizeCoordinate,
  ringStrictlyContains,
  type GeoMultiPolygon,
  type GeoRing,
} from '../geometry/index';
import { RING_CONTAINMENT } from '../geometry/ring-relation';
import { FEATURE_KIND, isDirectDomainLeaf, type Feature } from '../feature';
import { idToString, type FeatureId, type RingId, type VertexId } from '../ids';
import {
  createHoleRing,
  createShape,
  createTerritoryRing,
  type Ring,
  type Shape,
} from '../ring';
import type { Vertex, VertexStore } from '../vertex';
import { buildWeldIndex, vertexCoordKey, weldRingVertices, type RingEnds } from '../vertex-weld';
import { MSG_DIRECT_DOMAIN_NAME_SUFFIX } from './messages';
import { worldAreaWithoutCut } from '../world-ring/world-land';
import { alignedCorners } from '../world-ring/pole-corner';
import {
  WORLD_RING_KIND,
  worldRingContainment,
  type CirclingRing,
  type WorldArea,
  type WorldRing,
} from '../world-ring/world-ring';
import { keepRingIds, ringSizeX2, type PriorRing } from './ring-identity';

/** 直轄領の既定の名前「<元名> 直轄領」。 */
export function defaultDirectDomainName(originalName: string): string {
  return `${originalName}${MSG_DIRECT_DOMAIN_NAME_SUFFIX}`;
}

/** 直轄領の名前。`override`（ダイアログで付けた名前）が空なら、既定の名前にする。 */
export function directDomainName(
  originalName: string,
  override: string | undefined,
): string {
  if (override !== undefined && override.length > 0) return override;
  return defaultDirectDomainName(originalName);
}

/** id の採番。テストで結果が決まるように、呼び出し側が渡す。 */
export interface DirectDomainIdPorts {
  readonly nextVertexId: () => VertexId;
  readonly nextRingId: () => RingId;
}

/**
 * `ids` の地物とその子孫のうち、末端の形が使う頂点を、`store` から集める。同じ id は
 * 1 回だけで、見つからない id は飛ばす。
 *
 * 直轄領に、境を接する相手の頂点を使い回させるために集める。採番し直すと、座標が同じでも
 * id が別になり、後で下位領域の角を動かしても直轄領が付いて来ない。集めた頂点は、
 * {@link buildDirectDomainShape} の `reuseVertices` と、`subtractAcrossSeam` の `keepPoints` の
 * 両方へ渡す。
 */
export function collectLeafShapeVertices(
  byId: ReadonlyMap<FeatureId, Feature>,
  childrenOf: ReadonlyMap<FeatureId, readonly FeatureId[]>,
  store: VertexStore,
  ids: readonly FeatureId[],
): Vertex[] {
  const out: Vertex[] = [];
  const seenVertex = new Set<VertexId>();
  const seenFeature = new Set<FeatureId>();
  const stack = [...ids].reverse();
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || seenFeature.has(id)) continue;
    seenFeature.add(id);
    const feature = byId.get(id);
    if (feature === undefined) continue;
    if (feature.kind === FEATURE_KIND.Leaf) {
      for (const ring of feature.shape.rings) {
        for (const vid of ring.vertexIds) {
          if (seenVertex.has(vid)) continue;
          seenVertex.add(vid);
          const body = store.byId.get(vid);
          if (body !== undefined) out.push(body);
        }
      }
      // 末端でも子を持つことがある（修復する前の、形を持ったまま下位領域を持つ記録）。
    }
    const kids = childrenOf.get(id) ?? [];
    for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]!);
  }
  return out;
}

/**
 * `featureId` の上位領域（親、そのまた親、…）の直轄領を、近い順に返す。`featureId` 自身は除く。
 *
 * 直轄領は子孫の末端と境の頂点を共有する。末端の形を組み直すときは、ここで集めた直轄領の頂点も
 * 候補に入れないと、共有が切れる。`byId` はその年に効いている地物。親子が輪になっていても
 * 止まる。
 */
export function enclosingDirectDomains(
  byId: ReadonlyMap<FeatureId, Feature>,
  featureId: FeatureId,
): Feature[] {
  const out: Feature[] = [];
  const seen = new Set<FeatureId>([featureId]);
  let parentId = byId.get(featureId)?.parentId;
  while (parentId !== undefined && !seen.has(parentId)) {
    seen.add(parentId);
    for (const f of byId.values()) {
      if (f.id !== featureId && f.parentId === parentId && isDirectDomainLeaf(f)) {
        out.push(f);
      }
    }
    parentId = byId.get(parentId)?.parentId;
  }
  return out;
}

/** 組み立てた直轄領の形と、新しく採番した頂点。 */
export interface BuiltDirectDomainShape {
  readonly shape: Shape;
  readonly vertices: readonly Vertex[];
}

/** {@link nestRingsByContainment} へ渡す輪。 */
export interface RawRing {
  readonly id: RingId;
  readonly vertexIds: readonly VertexId[];
  /**
   * 代表値へ折り返す前の、連続した経度の座標。包含と面積はこれで見る。折り返した値では、経度
   * 180 度の頂点が -180 度になり、外周が中の穴を含まなくなる。
   */
  readonly coords: GeoRing;
  /** 多角形の 0 番の輪（外周）か。 */
  readonly isOuter: boolean;
  /** 世界を一周する輪なら、その輪郭。`coords` だけでは内側が決まらない。 */
  readonly circling?: CirclingRing;
}

/**
 * `inner` が `outer` の中に収まるか。先頭の頂点 1 つの内外だけでは判定しない。先頭の頂点が外周の
 * 上に乗る穴や飛び地を、収まらないと誤判定してしまうため。
 */
function ringContains(outer: GeoRing, inner: GeoRing): boolean {
  return ringStrictlyContains(outer, inner);
}

/**
 * 輪ごとの親の番号を決める（無ければ undefined）。親は、種類（外周・穴）が違い、その輪を収める
 * 輪のうち最小のもの。収まるかの判定は `contains` で渡す。
 */
export function parentsByContainment(
  rings: readonly { readonly isOuter: boolean; readonly size: number }[],
  contains: (outer: number, inner: number) => boolean,
): (number | undefined)[] {
  return rings.map((ring, i) => {
    let best: number | undefined;
    rings.forEach((candidate, k) => {
      if (candidate.isOuter === ring.isOuter) return;
      if (best !== undefined && candidate.size >= rings[best]!.size) return;
      if (contains(k, i)) best = k;
    });
    return best;
  });
}

/**
 * 輪を、領土と穴が交互に並ぶ親子関係に組む。親は {@link parentsByContainment} で決める。収める輪が
 * 無ければ、最上位の領土（飛び地）になる。
 */
export function nestRingsByContainment(raws: readonly RawRing[]): Ring[] {
  return ringsUnder(raws, (outer, inner) => ringContains(raws[outer]!.coords, raws[inner]!.coords));
}

/** 収まりの測り方 `contains` で親を決め、記録の輪にする。 */
function ringsUnder(raws: readonly RawRing[], contains: (outer: number, inner: number) => boolean): Ring[] {
  const parents = parentsByContainment(raws.map((r) => ({ isOuter: r.isOuter, size: ringSizeX2(r) })), contains);

  const rings: Ring[] = [];
  for (const [i, r] of raws.entries()) {
    const parent = parents[i];
    const bestParent = parent === undefined ? undefined : raws[parent];
    const side = r.circling?.poleSide;
    if (r.isOuter) {
      rings.push(
        bestParent === undefined
          ? createTerritoryRing(r.id, r.vertexIds, undefined, side)
          : createTerritoryRing(r.id, r.vertexIds, bestParent.id, side),
      );
    } else if (bestParent === undefined) {
      // 収める領土の無い穴は、捨てずに最上位の領土にする。
      rings.push(createTerritoryRing(r.id, r.vertexIds, undefined, side));
    } else {
      rings.push(createHoleRing(r.id, r.vertexIds, bestParent.id, side));
    }
  }
  return rings;
}

/**
 * 多角形の集まり `area` の輪を、{@link nestRingsByContainment} で親子関係に組む。輪ごとに、
 * `nextRingId` で輪の id を振ってから、`vertexIdsOf` で頂点の id を決める。輪が無ければ空配列。同じ
 * 地物の形を組み直すときは、前の輪を `prior` で渡して輪の id を残す（{@link keepRingIds}）。
 */
export function nestPolygonRings(
  area: GeoMultiPolygon,
  nextRingId: () => RingId,
  vertexIdsOf: (ring: GeoRing) => readonly VertexId[],
  prior: readonly PriorRing[] = [],
): Ring[] {
  const raws: RawRing[] = [];
  for (const poly of area) {
    poly.forEach((ring, index) => {
      raws.push({ id: nextRingId(), vertexIds: vertexIdsOf(ring), coords: ring, isOuter: index === 0 });
    });
  }
  return nestRingsByContainment(keepRingIds(raws, prior));
}

/**
 * {@link nestPolygonRings} の、世界を一周する輪を含む面の版。穴の親はその片の外周、
 * 飛び地の親はそれを収める穴。極に触れる普通の輪は、{@link alignedCorners} の並びで記録する。
 * 記録できない輪があれば undefined。
 */
export function nestWorldRings(
  area: WorldArea,
  nextRingId: () => RingId,
  vertexIdsOf: (ring: GeoRing) => readonly VertexId[],
  prior: readonly PriorRing[] = [],
): Ring[] | undefined {
  const raws: RawRing[] = [];
  const worldRings: WorldRing[] = [];
  /** 輪ごとの、その片の外周の添字。 */
  const outerOf: number[] = [];
  for (const { outer, holes } of area) {
    const outerAt = raws.length;
    for (const ring of [outer, ...holes]) {
      const circles = ring.kind === WORLD_RING_KIND.Circling;
      const coords = circles ? ring.points : alignedCorners(ring.points);
      if (coords === undefined) return undefined;
      raws.push({
        id: nextRingId(),
        vertexIds: vertexIdsOf(coords),
        coords,
        isOuter: ring === outer,
        ...(circles ? { circling: ring } : {}),
      });
      worldRings.push(ring);
      outerOf.push(outerAt);
    }
  }
  return ringsUnder(keepRingIds(raws, prior), (outer, inner) =>
    raws[inner]!.isOuter
      ? worldRingContainment(worldRings[outer]!, worldRings[inner]!) === RING_CONTAINMENT.Within
      : outer === outerOf[inner],
  );
}

/**
 * 引き算の結果から、直轄領の形を組み立てる。同じ座標の頂点は、輪が違っても 1 つにする。
 *
 * `difference` は連続した経度で渡す。代表値 [-180, 180) へ折り返すのは、保存する頂点だけ。
 * 既にある直轄領を削るときは、削る前の輪を `prior` で渡す（輪の id を残す）。
 *
 * 東西の端で切れた土地は、つないでから組む（{@link worldAreaWithoutCut}）。そのまま記録すると、
 * 切り口が輪郭線になる。
 *
 * 使える輪が無いか、世界を一周する輪を記録できなければ undefined。
 */
export function buildDirectDomainShape(
  difference: GeoMultiPolygon,
  ids: DirectDomainIdPorts,
  reuseVertices: readonly Vertex[] = [],
  prior: readonly PriorRing[] = [],
  ends?: RingEnds,
): BuiltDirectDomainShape | undefined {
  const joined = worldAreaWithoutCut(difference);
  if (joined !== undefined) return buildWorldDomainShape(joined, ids, reuseVertices, prior, ends);
  return builtShape(ids, reuseVertices, ends, (vertexIdsOf) => nestPolygonRings(difference, ids.nextRingId, vertexIdsOf, prior));
}

/** {@link buildDirectDomainShape} の、世界を一周する輪を含む面の版。 */
export function buildWorldDomainShape(
  difference: WorldArea,
  ids: DirectDomainIdPorts,
  reuseVertices: readonly Vertex[] = [],
  prior: readonly PriorRing[] = [],
  ends?: RingEnds,
): BuiltDirectDomainShape | undefined {
  return builtShape(ids, reuseVertices, ends, (vertexIdsOf) => nestWorldRings(difference, ids.nextRingId, vertexIdsOf, prior));
}

/** 輪の点に頂点を当てながら `nest` で輪を組み、形と、その形が引く頂点を返す。 */
function builtShape(
  ids: DirectDomainIdPorts,
  reuseVertices: readonly Vertex[],
  ends: RingEnds | undefined,
  nest: (vertexIdsOf: (ring: GeoRing) => readonly VertexId[]) => Ring[] | undefined,
): BuiltDirectDomainShape | undefined {
  // 元の面・子・先に組んだ輪の順に、同じ点の頂点を体ごと引き継ぐ。
  const table = new Map(buildWeldIndex([reuseVertices]).byKey);
  const vertices = new Map<VertexId, Vertex>();
  const mintRingVertices = (ring: GeoRing): VertexId[] =>
    weldRingVertices(ring, { byKey: table }, ids.nextVertexId, ends).map((v) => {
      vertices.set(v.id, v);
      const key = vertexCoordKey(v.coordinate);
      if (!table.has(key)) table.set(key, v);
      return v.id;
    });

  const rings = nest(mintRingVertices);
  if (rings === undefined || rings.length === 0) return undefined;
  return { shape: createShape(rings), vertices: [...vertices.values()] };
}

/**
 * 組み立てた形を比べるためのキー。輪ごとの、種類・極の側・各点の座標と頂点 id を並べる。
 * `mintedVertexIds`（この組み立てで採番した頂点）の id と輪の id は、組み立てるたびに変わるので
 * 入れない。輪の始まりと並びは揃える。
 */
export function builtDirectDomainShapeKey(
  shape: Shape,
  vertices: readonly Vertex[],
  mintedVertexIds: ReadonlySet<VertexId>,
): string {
  const bodies = new Map(vertices.map((v) => [v.id, v] as const));
  const rings = shape.rings.map((ring) => {
    const points = ring.vertexIds.map((vid) => {
      const body = bodies.get(vid);
      const q = body === undefined ? undefined : quantizeCoordinate(body.coordinate);
      return JSON.stringify([q?.lon ?? null, q?.lat ?? null, mintedVertexIds.has(vid) ? null : idToString(vid)]);
    });
    return JSON.stringify([ring.kind, ring.circlingSide ?? null, canonicalRingStart(points)]);
  });
  return JSON.stringify(rings.sort());
}

/** 輪の点の並びを、いちばん小さい点から始まるように回す（向きは変えない）。 */
function canonicalRingStart(points: readonly string[]): readonly string[] {
  if (points.length === 0) return points;
  let start = 0;
  points.forEach((p, i) => {
    if (p < points[start]!) start = i;
  });
  return [...points.slice(start), ...points.slice(0, start)];
}
