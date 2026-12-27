// 末端地物の形を 1 つに合わせる 1 本（FR-51 / FR-95 / 教訓 5.1）。合体（結合）した年の結果地物の形（`proposal.ts`）も、
// それより新しい年の結果地物の形（`result-series.ts`）も、ここで作る。和・長い辺の検査・頂点の種・輪の組み立て・
// 面積の検算が入る。純粋（id の採番は渡された口に任せる）。

import { countLongEdgesInMultiPolygon } from '../geo/long-edge';
import { alignMultiPolygon, referenceLonForMultiPolygon } from '../geo/index';
import type { WorldCoordinate } from '../coordinate';
import type { LeafFeature } from '../feature';
import type { GeoMultiPolygon } from '../geometry/types';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import type { VertexId } from '../ids';
import { buildPieceShape, buildRemap, buildWorldPieceShape, createVertexPool, pieceCoordKey, type PieceIdPorts } from '../piece-vertices';
import { periodicUnion, type PeriodicUnion } from '../promotion/periodic-union';
import { netLonLatArea, sameLandAcrossSeam, shapeKeepsArea } from '../promotion/subtract-across-seam';
import { isAlternationValid, shapeCirclesWorld, type Shape } from '../ring';
import type { VertexRemap } from '../shared-vertex';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { seedFromGroups, type VertexReuseCheck, type VertexSeed } from '../vertex-reuse';
import { ringRevisitsCoordinate } from '../vertex-weld';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { normalizedWorldArea } from '../world-ring/world-area-ops';
import { isCalculable, sameWorldLand } from '../world-ring/world-land';
import type { WorldArea } from '../world-ring/world-ring';

import type { NeighbourBorders } from './neighbour-borders';
import { memoizeRecordUnion } from './record-union-memo';

// 予告の仮番号や後ろの錨の扱いは確定と違いうる。座標だけから決まる和以外は毎回作る。
const recordUnion = memoizeRecordUnion((areas, keepPoints) => periodicUnion(areas, keepPoints, 'record'));

/** {@link uniteLeafShapes} の結果。作れなければ、止まった段。 */
export type LeafUnion =
  | {
      readonly kind: 'ok';
      readonly shape: Shape;
      /** `shape` が引く頂点。 */
      readonly vertices: readonly Vertex[];
      /** 旧→新の頂点の対応（FR-95）。座標の変わらない頂点は id をそのまま使うので、普通は空。和で消えた頂点は入らない。 */
      readonly remap: VertexRemap;
    }
  | { readonly kind: 'long-edge' | 'union-rejected' | 'hierarchy' };

/** 末端地物群が引いている頂点（地物・輪の並びの順。同じ id は 1 度だけ。体の無い id は飛ばす）。 */
function citedVertices(leaves: readonly LeafFeature[], store: VertexStore): ReadonlyMap<VertexId, Vertex> {
  const out = new Map<VertexId, Vertex>();
  for (const leaf of leaves) {
    for (const ring of leaf.shape.rings) {
      for (const id of ring.vertexIds) {
        if (out.has(id)) continue;
        const vertex = getVertex(store, id);
        if (vertex !== undefined) out.set(id, vertex);
      }
    }
  }
  return out;
}

/** 末端地物群の形状を U06 の和で畳む。形の解けない地物があれば断る。 */
function unionAreas(
  leaves: readonly LeafFeature[],
  store: VertexStore,
  cited: ReadonlyMap<VertexId, Vertex>,
  neighbours: NeighbourBorders | undefined,
): PeriodicUnion {
  const keepPoints: WorldCoordinate[] = [...cited.values()].map((v) => v.coordinate);
  const areas: GeoMultiPolygon[] = [];
  for (const leaf of leaves) {
    const area = resolveLeafShape(leaf.shape, store);
    if (area === undefined) return { kind: 'rejected' };
    areas.push(area);
  }
  const united = recordUnion(areas, keepPoints);
  // 組み直した和は、交点の丸めで辺が動くことがある。隣が引いている境が動くなら、組み直さなかったのと同じに断る。
  if (united.kind === 'ok' && united.rebuilt === true && neighbours?.(leaves.map(({ id }) => id), areas, united.area) !== true) {
    return { kind: 'rejected' };
  }
  return united;
}

/**
 * 末端地物群が引いている頂点を、量子化した座標の鍵 → 元の頂点（id と体）で引ける表にする
 * （B136。分割・穴あけの `buildExistingSeed` と同じ作法）。和の輪に同じ座標が出てきたら、新しい
 * id を採番せずにこの頂点をそのまま使う。先に出た id が勝つ。使い回すのは `reusable` が認める頂点で、体が量子化の
 * 目盛りの上にあるものだけ（`vertex-reuse.ts`）。同じ座標の古い頂点の組は、全部が使い回せるときだけ先の 1 つを種に
 * する（分割の `seedFromGroups` と同じ規則）。
 */
function buildExistingSeed(cited: ReadonlyMap<VertexId, Vertex>, reusable: VertexReuseCheck): VertexSeed {
  const byKey = new Map<string, Vertex[]>();
  for (const vertex of cited.values()) {
    const key = pieceCoordKey(vertex.coordinate);
    const list = byKey.get(key);
    if (list === undefined) byKey.set(key, [vertex]);
    else list.push(vertex);
  }
  return seedFromGroups(byKey, reusable);
}

/**
 * 旧→新の頂点の対応。輪が元の id のまま引いている頂点（`byCoord` の値にある id）は、自分の点に当たるので対応が要らない。
 * 普通はほとんどがこれなので、残りだけ座標の鍵を作って引く（B537）。
 */
function remapOf(cited: ReadonlyMap<VertexId, Vertex>, byCoord: ReadonlyMap<string, VertexId>): VertexRemap {
  const kept = new Set(byCoord.values());
  return buildRemap(cited, [...cited.keys()].filter((id) => !kept.has(id)), [byCoord]);
}

/** 2 つの形が、輪の並びも点の座標も全く同じか。 */
function sameRings(a: GeoMultiPolygon, b: GeoMultiPolygon): boolean {
  return (
    a.length === b.length &&
    a.every((polygon, p) => {
      const others = b[p]!;
      return (
        polygon.length === others.length &&
        polygon.every((ring, r) => {
          const other = others[r]!;
          return ring.length === other.length && ring.every((c, i) => c.lat === other[i]!.lat && c.lon === other[i]!.lon);
        })
      );
    })
  );
}

/**
 * 組み立てた形を読み直した土地 `recorded` が、和の出力 `united` と同じ土地か。集合演算での比べ（{@link sameLandAcrossSeam}）は
 * 和そのものより重いので、同じ経度の枠へ揃えた形が点まで全く同じなら（普通はこうなる）、そこで済ませる（B537）。
 */
function readsBackAs(recorded: GeoMultiPolygon, united: GeoMultiPolygon): boolean {
  if (sameRings(recorded, united)) return true;
  const ref = referenceLonForMultiPolygon(recorded);
  return sameRings(alignMultiPolygon(recorded, ref), alignMultiPolygon(united, ref)) || sameLandAcrossSeam(recorded, united);
}

/**
 * 世界を一周する輪が関わる和（技術方針 §6.27）。輪の種類と極の側は計算の結果が決める。頂点の使い回しと、できた形の検算は
 * 平らな多角形の和と同じ。
 */
function uniteAroundWorld(
  leaves: readonly LeafFeature[],
  store: VertexStore,
  ids: PieceIdPorts,
  reusable: VertexReuseCheck,
): LeafUnion {
  const areas: WorldArea[] = [];
  for (const leaf of leaves) {
    const area = resolveWorldArea(leaf.shape, store);
    if (area === undefined || !isCalculable(area)) return { kind: 'union-rejected' };
    areas.push(area);
  }
  const united = normalizedWorldArea(areas.flat());
  if (!united.ok) return { kind: 'union-rejected' };
  if (!sameWorldLand(united.area, areas.flat())) return { kind: 'union-rejected' };
  const cited = citedVertices(leaves, store);
  const pool = createVertexPool();
  const built = buildWorldPieceShape(united.area, ids, pool, buildExistingSeed(cited, reusable));
  if (built === undefined) return { kind: 'union-rejected' };
  const { shape, byCoord } = built;
  if (!isAlternationValid(shape)) return { kind: 'hierarchy' };
  return { kind: 'ok', shape, vertices: pool.vertices, remap: remapOf(cited, byCoord) };
}

/**
 * 末端地物 `leaves`（同じ年の記録。頂点の体は `store`）を 1 つの形に合わせる。普通の輪だけの面は平らな多角形で合わせ、
 * それで書けないときだけ、合わせた形が世界を一周するかを見る。一周しなければ、平らな多角形の断りのまま。
 *
 * `neighbours` は、断られた和を組み直してよいかを、隣の地物との境で決める。渡さなければ組み直さずに断る。
 */
export function uniteLeafShapes(
  leaves: readonly LeafFeature[],
  store: VertexStore,
  ids: PieceIdPorts,
  reusable: VertexReuseCheck,
  neighbours?: NeighbourBorders,
): LeafUnion {
  if (leaves.some((leaf) => shapeCirclesWorld(leaf.shape))) return uniteAroundWorld(leaves, store, ids, reusable);
  const planar = unitePlanar(leaves, store, ids, reusable, neighbours);
  if (planar.kind === 'ok') return planar;
  const around = uniteAroundWorld(leaves, store, ids, reusable);
  return around.kind === 'ok' && shapeCirclesWorld(around.shape) ? around : planar;
}

/** 普通の輪だけの面を、平らな多角形で合わせる。 */
function unitePlanar(
  leaves: readonly LeafFeature[],
  store: VertexStore,
  ids: PieceIdPorts,
  reusable: VertexReuseCheck,
  neighbours: NeighbourBorders | undefined,
): LeafUnion {
  const cited = citedVertices(leaves, store);
  const unioned = unionAreas(leaves, store, cited, neighbours);
  if (unioned.kind === 'unrepresentable') return { kind: 'long-edge' };
  if (unioned.kind !== 'ok') return { kind: 'union-rejected' };
  // N-51 / 技術方針 §6.8: 1 辺で経度 180 度以上を渡る形は保存して読み直すと必ず別の形に
  // なるので、頂点を採番する前にここで断る。和が一直線上の頂点を消してできた長い辺は
  // `unionAreas` が元の頂点を挿し直して消す（B265）ので、ここに届くのは、挿し直しても
  // 残る長い辺（格子の上でちょうど一直線ではない点を和が消した場合など）。`unioned.area` は
  // `unionAreas` が 1 本の枝へ寄せた後の **連続経度** の値であり、代表値へ畳むのは
  // buildPieceShape の中である。代表値の列に掛けると正常な日付変更線またぎ
  // (179° → −179°) が 358° と出て誤爆するので、必ず畳む前のこの位置で見る。述語は
  // `domain/geo/long-edge.ts` の 1 本だけを呼ぶ (教訓 5.29 単一真実源)。
  // 経度をちょうど一周する形（−120〜240° など）も同じ理由で断る。どの辺も短いが、畳むと両端が同じ
  // 座標になり、外周が同じ頂点を 2 回引く（`vertex-weld.ts` の `ringRevisitsCoordinate`。分割・穴あけと同じ 1 本）。
  // 断った和が世界を一周する形かは、呼び手（{@link uniteLeafShapes}）が見る。
  // 戻す前は 360 度の長い辺として断られていた形である。
  if (countLongEdgesInMultiPolygon(unioned.area) > 0 || ringRevisitsCoordinate(unioned.area)) {
    return { kind: 'long-edge' };
  }
  // 座標の変わらない元の頂点は id と体をそのまま使う（B136。分割・穴あけと同じ作法。使い回せないものは
  // `reusable` が除く）。輪は分割・穴あけと同じ 1 本で組む（§5.44）。
  // 入れ子は和の出力のままの連続の座標で見て、寄せ直さない（B106。和の出力の輪はもともと 1 つの連続の枠に
  // ある。輪を 1 本ずつ寄せ直すと、外周と穴が境の両側に分かれて穴が 1 周ずれる）。
  const pool = createVertexPool();
  const built = buildPieceShape(unioned.area, ids, pool, buildExistingSeed(cited, reusable));
  const recordedArea = resolveLeafShape(built.shape, createVertexStore(pool.vertices));
  if (
    recordedArea === undefined ||
    !shapeKeepsArea(built.shape, pool.vertices, netLonLatArea(unioned.area)) ||
    !readsBackAs(recordedArea, unioned.area)
  ) {
    return { kind: 'union-rejected' };
  }
  if (!isAlternationValid(built.shape)) return { kind: 'hierarchy' };
  return {
    kind: 'ok',
    shape: built.shape,
    vertices: pool.vertices,
    remap: remapOf(cited, built.byCoord),
  };
}
