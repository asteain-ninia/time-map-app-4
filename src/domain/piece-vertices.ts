// 分割・穴あけ・結合でできる片の輪を、1 つの頂点の表から組み立てる。
//
// 分割の切り口も、穴の縁も、2 つの地物が同じ線を使う。片ごとに採番すると、同じ点に別々の
// id が付き、後で片方の頂点を動かしたときに、もう片方が付いて来ない。

import { createCoordinate, type WorldCoordinate } from './coordinate';
import type { LeafFeature } from './feature';
import { restoreDroppedPoints, subdivideLongEdges } from './geo/long-edge';
import { intersection, isOk } from './geometry/index';
import { toCell } from './geometry/quantize';
import { leafShapePieces, resolveShapePieces } from './hierarchy/resolve-shape';
import type { GeoMultiPolygon } from './geometry/types';
import type { RingId, VertexId } from './ids';
import type { EdgeCutPoint } from './knife/split-geometry';
import { nestPolygonRings, nestWorldRings } from './promotion/direct-domain';
import type { PriorRing } from './promotion/ring-identity';
import { createShape, type Ring, type Shape } from './ring';
import type { VertexRemap } from './shared-vertex';
import { createVertex, type Vertex } from './vertex';
import { freshBodyCoordinate, type VertexReuseCheck, type VertexSeed } from './vertex-reuse';
import { alignMultiPolygon, anchorLonToRef, LONGITUDE_PERIOD, referenceLonForMultiPolygon, storedCoordinateOnBranchOf } from './geo/seam';
import { endsOf, selectRingEnd, type RingEnds, vertexCoordKey } from './vertex-weld';
import { shapeKeepsWorldLand } from './world-ring/world-land';
import { operandArea, pointsOf, type WorldArea } from './world-ring/world-ring';

/** 片の輪を組むのに要る採番の口。 */
export interface PieceIdPorts {
  readonly nextVertexId: () => VertexId;
  readonly nextRingId: () => RingId;
}

/**
 * 座標のキー（{@link vertexCoordKey}）。経度を [-180, 180) に折り返してから丸める。
 * 形の計算は連続した経度で行うので 190 度のような値が出るが、元の頂点は折り返した値で
 * 保存されている。
 */
export function pieceCoordKey(c: WorldCoordinate): string {
  return vertexCoordKey(c);
}

/**
 * 片が共有する頂点の表。同じ座標は、どの片でも同じ id になる。例外は、世界を一周する輪の
 * 両端（{@link pieceVertexIds}）。頂点は、最初に使った片が 1 度だけ `vertices` に足す。
 */
export interface VertexPool {
  /** 座標のキー → 採番した頂点の id。 */
  readonly byKey: Map<string, VertexId>;
  /** 同じ座標であっても、元の輪の東西の端は別の頂点として引き継ぐ。 */
  readonly ends: RingEnds;
  readonly byEnd: Map<VertexId, VertexId>;
  /**
   * 元の両端の付け替え先。両側の片だけで共有した端は、両端を持つほかの年の記録を変えないように、
   * 元の id のままにする。
   */
  readonly endRemap: Map<VertexId, VertexId>;
  /** ほかの地物も参照する端の頂点。切り口の両側で 1 つにまとめると、その地物との共有が外れる。 */
  readonly endsOfOthers?: ReadonlySet<VertexId>;
  /** 一周につなぐとき、片端だけを共有する隣の番号を優先する。 */
  readonly sharedEnd?: ReadonlyMap<string, Vertex>;
  /**
   * 東西両方の頂点を残す場合に、分割片を元の輪と同じ経度の範囲に戻すための面。輪の辺の途中には、
   * 分割片の切り口が入っている（{@link landWithCuts}）。
   */
  readonly original?: GeoMultiPolygon;
  /** 採番したすべての頂点。 */
  readonly vertices: Vertex[];
}

export function createVertexPool(ends: RingEnds = new Map()): VertexPool {
  return { byKey: new Map(), ends, byEnd: new Map(), endRemap: new Map(), vertices: [] };
}

/**
 * 輪 `ringId` の `index` 番目の辺に乗る切り口を、辺の始点 `start` から近い順に並べる。経度は `refLon` の
 * 周回へそろえる。
 */
export function cutsAlongEdge(
  cuts: readonly EdgeCutPoint[],
  ringId: RingId,
  index: number,
  start: WorldCoordinate,
  refLon: number,
): WorldCoordinate[] {
  const fromStart = ({ lon, lat }: WorldCoordinate): number => Math.hypot(lon - start.lon, lat - start.lat);
  return cuts.filter((cut) => cut.ringId === ringId && cut.edgeStartIndex === index)
    .map(({ coordinate }) => createCoordinate(anchorLonToRef(coordinate.lon, refLon), coordinate.lat))
    .sort((p, q) => fromStart(p) - fromStart(q));
}

/**
 * 土地 `land` の辺の途中に、片の切り口 `cuts` を入れる。`rings` は `land` の輪（`leafShapePieces`。
 * 並びは `land` と同じ）。
 *
 * 切り口は目盛りへ丸めてあり、元の辺からわずかに外れる。入れずに片をこの土地で切り直すと、
 * ほぼ重なる 2 本の辺が途中で交わり、片に余分な頂点ができるか、切り口の位置がずれる。
 */
function landWithCuts(
  rings: readonly (readonly Ring[])[],
  land: GeoMultiPolygon,
  cuts: readonly EdgeCutPoint[],
): GeoMultiPolygon {
  if (cuts.length === 0) return land;
  return land.map((polygon, i) => polygon.map((ring, j) => {
    const { id } = rings[i]![j]!;
    return ring.flatMap((start, index) => [start, ...cutsAlongEdge(cuts, id, index, start, start.lon)]);
  }));
}

/**
 * 世界を一周する面を切った切り口も、1 つの頂点にする。ただし、隣の面か、元の面の新しい年の
 * 歴史の錨が両端を使っているときは、元の輪の両端を残す。1 つにすると、付け替えた輪が同じ頂点を 2
 * 回通る。`edgeCuts` は、分割片が元の辺の途中に持つ切り口。
 */
export function createCarvePool(
  target: LeafFeature,
  store: ReadonlyMap<VertexId, Vertex>,
  onWorld: boolean,
  edgeCuts: readonly EdgeCutPoint[],
  reusable?: VertexReuseCheck,
): VertexPool {
  const ends = endsOf(target.shape, store);
  if (!onWorld) return createVertexPool(ends);
  if (!ends.size || !reusable?.retainedEnds) return createVertexPool();
  const shared = reusable.retainedEnds(target.id, new Set(ends.keys()));
  const sharedEnd = new Map<string, Vertex>();
  for (const id of shared.keys()) {
    const vertex = store.get(id)!;
    sharedEnd.set(pieceCoordKey(vertex.coordinate), vertex);
  }
  if (sharedEnd.size === shared.size) return { ...createVertexPool(), sharedEnd };
  const rings = leafShapePieces(target.shape);
  const original = rings && resolveShapePieces(rings, { byId: store });
  if (!original) return createVertexPool();
  const endsOfOthers = new Set([...shared].flatMap(([id, others]) => (others ? [id] : [])));
  const cut = landWithCuts(rings, original, edgeCuts);
  return { ...createVertexPool(ends), endsOfOthers, original: alignMultiPolygon(cut, referenceLonForMultiPolygon(original)) };
}

/**
 * 面 `target` が使う頂点を、座標のキーごとに集める（輪の並び順）。座標の見つからない
 * id は飛ばす。{@link VertexSeed} の元になる。
 */
export function groupVerticesByKey(
  target: LeafFeature,
  store: ReadonlyMap<VertexId, Vertex>,
): Map<string, Vertex[]> {
  const byKey = new Map<string, Vertex[]>();
  const seen = new Set<VertexId>();
  for (const ring of target.shape.rings) {
    for (const vid of ring.vertexIds) {
      if (seen.has(vid)) continue;
      seen.add(vid);
      const vertex = store.get(vid);
      if (vertex === undefined) continue;
      const key = pieceCoordKey(vertex.coordinate);
      const list = byKey.get(key);
      if (list === undefined) byKey.set(key, [vertex]);
      else list.push(vertex);
    }
  }
  return byKey;
}

export interface BuiltPieceShape {
  readonly shape: Shape;
  /** 座標のキー → この片が使う頂点の id。 */
  readonly byCoord: ReadonlyMap<string, VertexId>;
}

/**
 * 輪の点の並び `ring` に、頂点の id を割り当てる。元の頂点と同じ点は、使い回せるなら元の
 * id と頂点を使い、ほかは採番する。`pool` を共有する輪は、同じ点に同じ id を使う。使った id は
 * `byCoord` に足す。
 */
export function pieceVertexIds(
  ring: readonly WorldCoordinate[],
  nextVertexId: () => VertexId,
  pool: VertexPool,
  existing: VertexSeed,
  byCoord: Map<string, VertexId>,
): VertexId[] {
  const select = pool.ends.size > 0 ? selectRingEnd(ring, pool.ends) : undefined;
  const endAt = (c: WorldCoordinate, i: number): Vertex | undefined => {
    const original = existing.originals.get(pieceCoordKey(c))?.[0];
    return original && pool.ends.has(original.id) ? select?.(original, i) : undefined;
  };
  const endIds = pool.original && new Set(ring.map((c, i) => endAt(c, i)?.id));
  const used = new Set<VertexId>();
  const sideKey = (c: WorldCoordinate, key: string): string => `${key}/${String(toCell(c.lon))}`;
  const sides = pool.original && new Set(ring.map((c) => sideKey(c, pieceCoordKey(c))));
  return ring.map((c, i) => {
    const key = pieceCoordKey(c);
    const original = existing.originals.get(key)?.[0];
    const end = endAt(c, i);
    // 切り口にできる東の端と西の端は、片どうしで同じ側だけを共有する。ただし、反対の側だけを通る
    // 片とは、同じ輪が両方の側を通らないなら共有する。元からある両端の頂点（`end`）も同じ。
    const sided = sides !== undefined && !original;
    const poolKey = sided ? sideKey(c, key) : key;
    const across = (): VertexId | undefined => [LONGITUDE_PERIOD, -LONGITUDE_PERIOD]
      .map((turn) => sideKey({ lon: c.lon + turn, lat: c.lat }, key)).filter((side) => !sides!.has(side))
      .map((side) => pool.byKey.get(side)).find((id) => id !== undefined);
    const acrossEnd = (): VertexId | undefined => {
      const pair = existing.originals.get(key)!;
      if (endIds === undefined || pair.some(({ id: other }) => pool.endsOfOthers?.has(other))) return undefined;
      return pair.filter(({ id: other }) => !endIds.has(other)).map(({ id: other }) => pool.byEnd.get(other)).find((other) => other !== undefined);
    };
    const own = end && pool.byEnd.get(end.id);
    const shared = end && own === undefined ? acrossEnd() : undefined;
    if (end && shared !== undefined) pool.endRemap.set(end.id, end.id);
    const known = end ? own ?? shared : pool.byKey.get(poolKey) ?? (sided ? across() : undefined);
    let id = known;
    if (id === undefined || used.has(id)) {
      // 使い回す頂点は、そのまま使う。採番し直す頂点は、経度の表記（180 か -180 か）を引き継ぐ。
      const reuse = existing.reuse.get(key);
      const candidate = reuse && (end ?? pool.sharedEnd?.get(key) ?? reuse);
      const vertex = candidate && !used.has(candidate.id) ? candidate : createVertex(nextVertexId(),
        end ? storedCoordinateOnBranchOf(c, end.coordinate) : freshBodyCoordinate(existing, key, c));
      id = vertex.id;
      pool.vertices.push(vertex);
      if (known === undefined) {
        if (end) {
          pool.byEnd.set(end.id, id);
          pool.endRemap.set(end.id, id);
        }
        else pool.byKey.set(poolKey, id);
      }
    }
    used.add(id);
    // 輪が同じ位置を 2 回通るときは、先の頂点を残す。後の頂点は、元の id を使えずに
    // 採番したものかもしれない。
    if (!byCoord.has(key)) byCoord.set(key, id);
    return id;
  });
}

/**
 * 片の多角形から形を組み立てる。すべての輪に頂点と id を付け、どの輪がどの輪に収まるかで、
 * 領土と穴の親子を決める。
 *
 * 多角形の並びのままでは、親子が決まらないことがある。
 *
 * - 切ったときに壊れた穴は、輪郭のへこみになる。
 * - 壊れた穴の中にあった飛び地は、最上位の領土になる。
 * - 残った穴の中の飛び地は別の片として返るので、穴の中へ戻す。
 *
 * `existing` の `reuse` にある点は、元の頂点をそのまま使う。同じ地物のまま続く片は、元の輪を
 * `prior` で渡して輪の id を残す。
 */
export function buildPieceShape(
  area: GeoMultiPolygon,
  ids: PieceIdPorts,
  pool: VertexPool,
  existing: VertexSeed,
  prior: readonly PriorRing[] = [],
): BuiltPieceShape {
  const byCoord = new Map<string, VertexId>();
  const mintRingVertices = (ring: readonly WorldCoordinate[]): VertexId[] =>
    pieceVertexIds(ring, ids.nextVertexId, pool, existing, byCoord);

  const rings = nestPolygonRings(area, ids.nextRingId, mintRingVertices, prior);
  return { shape: createShape(rings), byCoord };
}

/**
 * {@link buildPieceShape} の、世界を一周する輪を含む面の版。記録できない輪があるか、
 * 組み立てた形を読み直した土地が `area` と違えば undefined。
 */
export function buildWorldPieceShape(
  area: WorldArea,
  ids: PieceIdPorts,
  pool: VertexPool,
  existing: VertexSeed,
  prior: readonly PriorRing[] = [],
): BuiltPieceShape | undefined {
  if (pool.original) {
    const corners = pool.original.flat(2);
    let west = Infinity, east = -Infinity;
    for (const { lon } of corners) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
    }
    const clipped = intersection(pool.original, operandArea(area, west, east));
    if (!isOk(clipped) || !clipped.result.length) return undefined;
    // 先に、辺の途中の点を元の輪と同じ側へ戻す。±180 度の辺の途中には、両側に別々の
    // 頂点があることがある。片側だけに戻すと、両端を持つ新しい年の輪が、同じ頂点を 2 回通る。
    const sided = restoreDroppedPoints(clipped.result, corners, { sameTurn: true });
    const planar = subdivideLongEdges(restoreDroppedPoints(sided, [...corners, ...pointsOf(area)]));
    const built = buildPieceShape(planar, ids, pool, existing, prior);
    return shapeKeepsWorldLand(built.shape, pool.vertices, area) ? built : undefined;
  }
  const byCoord = new Map<string, VertexId>();
  const rings = nestWorldRings(
    area,
    ids.nextRingId,
    (ring) => pieceVertexIds(ring, ids.nextVertexId, pool, existing, byCoord),
    prior,
  );
  const shape = rings === undefined ? undefined : createShape(rings);
  return shape !== undefined && shapeKeepsWorldLand(shape, pool.vertices, area) ? { shape, byCoord } : undefined;
}

/**
 * 元の頂点から新しい頂点への対応表を、座標で照合して作る。新しい片に無い頂点は、表に入れない。
 *
 * 使い回した頂点は id が変わらないので、表には入らない。入るのは、同じ座標に重なっていた別の
 * id と、採番し直した頂点だけ。自分自身への対応は入れない。入れると、隣の地物に歴史の錨が立つ。
 */
export function buildRemap(
  originalStore: ReadonlyMap<VertexId, Vertex>,
  targetVertexIds: Iterable<VertexId>,
  byCoordSides: readonly ReadonlyMap<string, VertexId>[],
  endRemap?: ReadonlyMap<VertexId, VertexId>,
): VertexRemap {
  const remap = new Map<VertexId, VertexId>();
  for (const oldId of targetVertexIds) {
    const old = originalStore.get(oldId);
    if (old === undefined) continue;
    const end = endRemap?.get(oldId);
    if (end !== undefined) {
      if (end !== oldId) remap.set(oldId, end);
      continue;
    }
    const key = pieceCoordKey(old.coordinate);
    for (const byCoord of byCoordSides) {
      const newId = byCoord.get(key);
      if (newId !== undefined) {
        if (newId !== oldId) remap.set(oldId, newId);
        break;
      }
    }
  }
  return remap;
}
