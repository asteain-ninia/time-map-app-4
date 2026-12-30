// 末端地物の形を 1 つに合わせる。合体した年の形（`proposal.ts`）も、より新しい年の
// 形（`result-series.ts`）も、ここで作る。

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

/** {@link uniteLeafShapes} の結果。作れなければ、どの段階で止まったか。 */
export type LeafUnion =
  | {
      readonly kind: 'ok';
      readonly shape: Shape;
      /** `shape` が引く頂点。 */
      readonly vertices: readonly Vertex[];
      /**
       * 元の頂点から新しい頂点への対応。座標の変わらない頂点は id を使い回すので、ふつうは空。
       * 結合して消えた頂点は入らない。
       */
      readonly remap: VertexRemap;
    }
  | { readonly kind: 'long-edge' | 'union-rejected' | 'hierarchy' };

/** 末端地物が使う頂点（地物と輪の順）。同じ id は 1 度だけ。頂点の表に無い id は飛ばす。 */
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

/** 末端地物の形を合わせる。形を求められない地物があれば断る。 */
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
  // 組み直した形では、交点の丸めで辺が動くことがある。隣の地物と共有する境が動くなら拒否する。
  if (united.kind === 'ok' && united.rebuilt === true && neighbours?.(leaves.map(({ id }) => id), areas, united.area) !== true) {
    return { kind: 'rejected' };
  }
  return united;
}

/**
 * 末端地物が使う頂点を、座標から引ける表にする。合わせた形に同じ座標があれば、新しい id を作らずに
 * 使い回す。使い回すのは `reusable` が許可するものだけ。同じ座標の頂点がいくつもあるときは、全部が
 * 使い回せるなら先のものを使う。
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
 * 元の頂点から新しい頂点への対応。合わせた形がそのまま使う頂点には要らないので、残りだけを座標で
 * 引く。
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
 * 組み立てた形 `recorded` が、集合演算の結果 `united` と同じ土地か。座標が全く同じならそこで
 * 済ませ、違うときだけ、重い比較（{@link sameLandAcrossSeam}）を行う。
 */
function readsBackAs(recorded: GeoMultiPolygon, united: GeoMultiPolygon): boolean {
  if (sameRings(recorded, united)) return true;
  const ref = referenceLonForMultiPolygon(recorded);
  return sameRings(alignMultiPolygon(recorded, ref), alignMultiPolygon(united, ref)) || sameLandAcrossSeam(recorded, united);
}

/**
 * 世界を一周する輪が関わる形を合わせる。頂点の使い回しと、できた形の検査は、ふつうの多角形と
 * 同じ。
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
 * 末端地物 `leaves` を 1 つの形に合わせる。`leaves` は同じ年の記録で、頂点は `store` から引く。
 * ふつうの多角形で合わせられないときだけ、世界を一周する形かを調べる。一周しなければ、
 * 元の断りを返す。
 *
 * `neighbours` は、組み直した形を使ってよいかを、隣の地物との境で決める。省略すると、
 * 組み直さずに断る。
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
  // 1 辺で経度 180 度以上を渡る形と、経度をちょうど一周する形は、保存して読み直すと別の
  // 形になるので、ここで断る。
  //
  // 調べるのは、経度を -180〜180 度に直す前の連続した値。直した後に調べると、
  // 日付変更線をまたぐだけの辺（179° → -179°）まで長い辺とみなされる。世界を一周する形かは、
  // 呼び手の {@link uniteLeafShapes} が調べる。
  if (countLongEdgesInMultiPolygon(unioned.area) > 0 || ringRevisitsCoordinate(unioned.area)) {
    return { kind: 'long-edge' };
  }
  // 輪の入れ子は、集合演算の結果の座標のまま調べる。輪ごとに経度をそろえ直すと、
  // 外周と穴が日付変更線の両側に分かれて、穴が 1 周ずれる。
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
