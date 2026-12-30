// 面の頂点が、別の面の辺の途中（頂点の無い所）に乗っている所を探す。
//
// 乗っている頂点は座標が丸めてあるので、相手の辺からわずかに外れる。目盛りより細い重なりや
// 隙間ができ、直轄領の面積の検算が合わなくなる。断るときに原因を言うためと、重なりの解決で同じ
// 頂点を相手の辺に入れるために使う。

import type { WorldCoordinate } from '../coordinate';
import { wayOfShortRingEdge } from '../editing/edge-way';
import { liesMidWay } from '../editing/shape-neutral-vertex';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { samePointAcrossSeam } from '../geo/seam';
import { descendantIds, type Forest } from '../hierarchy/forest';
import type { FeatureId, VertexId } from '../ids';
import type { Ring } from '../ring';
import { getVertex, type VertexStore } from '../vertex';

/**
 * 緯度で輪や辺を先に絞り込むときの余裕（度）。辺の途中の判定の
 * 許容値（`knife/split-geometry.ts` の `RING_SPOT_TOLERANCE`）より広く保つ。
 */
export const LAT_MARGIN_DEG = 1e-6;

/**
 * 輪 `ring` の辺のうち、`p` が途中に乗っている辺の始まりの番号。無いか、`p` が輪の頂点と同じ
 * 点なら -1。同じ点かは、±180 度の境をまたいで比べる。座標の無い頂点の辺は見ない。
 *
 * 1〜2 点で世界を一周する輪の辺は、輪の進む向きにたどって見る。ここへ点を入れると半周以上の辺が
 * 残ることがあるので、入れる側は、辺を割る点も足す（`editing/edge-way.ts` の
 * `splitsAroundAdded`）。
 *
 * `among` を渡せば、その番号の辺（小さい順）だけを見る。`p` のそばの辺を全部含めて渡すこと。
 */
export function midEdgeIndexOnRing(
  p: WorldCoordinate,
  ring: Ring,
  store: VertexStore,
  accepts: (index: number) => boolean = () => true,
  among?: readonly number[],
): number {
  const n = ring.vertexIds.length;
  const at = (i: number): WorldCoordinate | undefined => getVertex(store, ring.vertexIds[i % n]!)?.coordinate;
  // 緯度が離れた頂点と辺は、先に除く。頂点の多い輪では、ほとんどがここで除かれる。
  const [south, north] = [p.lat - LAT_MARGIN_DEG, p.lat + LAT_MARGIN_DEG];
  const near: number[] = [];
  let first = n === 0 || among !== undefined ? undefined : at(0);
  for (let k = 0; k < (among?.length ?? n); k += 1) {
    const i = among === undefined ? k : among[k]!;
    const a = among === undefined ? first : at(i);
    const b = at(i + 1);
    first = b;
    for (const c of [a, b]) if (c !== undefined && c.lat >= south && c.lat <= north && samePointAcrossSeam(c, p)) return -1;
    if (a === undefined || b === undefined) continue;
    if (!(a.lat < south && b.lat < south) && !(a.lat > north && b.lat > north)) near.push(i);
  }
  for (const i of near) {
    if (liesMidWay(p, at(i)!, at(i + 1)!, wayOfShortRingEdge(ring, i, store)) && accepts(i)) return i;
  }
  return -1;
}

/** T 字の 1 か所。 */
export interface MidEdgeContact {
  /** 頂点が相手の辺の途中に乗っている面情報。 */
  readonly vertexOwner: LeafFeature;
  /** 辺の途中にその頂点を持たない面情報。 */
  readonly edgeOwner: LeafFeature;
  /** 乗っている頂点。 */
  readonly vertexId: VertexId;
}

/** `a` の頂点のうち、`b` の輪の辺の途中に乗っているものを 1 つ。無ければ undefined。 */
function contactOf(a: LeafFeature, b: LeafFeature, store: VertexStore): MidEdgeContact | undefined {
  const own = new Set<VertexId>();
  for (const ring of b.shape.rings) for (const id of ring.vertexIds) own.add(id);
  for (const ringA of a.shape.rings) {
    for (const id of ringA.vertexIds) {
      if (own.has(id)) continue;
      const p = getVertex(store, id)?.coordinate;
      if (p === undefined) continue;
      if (b.shape.rings.some((ringB) => midEdgeIndexOnRing(p, ringB, store) >= 0)) {
        return { vertexOwner: a, edgeOwner: b, vertexId: id };
      }
    }
  }
  return undefined;
}

/**
 * 直轄領を作る処理が止まった段階のうち、辺の途中に乗る頂点が原因になりうるもの。上位領域の形を
 * 計算できない段階（`original`）と、半周以上の辺（`long-edge`）は、これが原因ではない。
 */
export function stageMayComeFromMidEdge(stage: string): boolean {
  return (
    stage === 'resolve' ||
    stage === 'children' ||
    stage === 'diff' ||
    stage === 'add-up' ||
    stage === 'area-mismatch' ||
    stage === 'build'
  );
}

/** 輪が使う頂点が、どれも `store` にあるか。 */
function bodiesPresent(feature: LeafFeature, store: VertexStore): boolean {
  return feature.shape.rings.every((ring) => ring.vertexIds.every((id) => getVertex(store, id) !== undefined));
}

/**
 * 末端 `parent` とその下位領域 `childIds`（子孫も含む）の間で、辺の途中に乗る頂点を 1 つ探す。
 * 上位領域と下位領域の組を先に見る。
 *
 * 地物の数の 2 乗の組を見るので、直轄領を作れずに断るときだけ呼ぶ。座標の無い頂点があれば、
 * 原因はそちらなので探さない。
 */
export function findMidEdgeContact(
  parent: LeafFeature,
  forest: Forest,
  childIds: readonly FeatureId[],
  store: VertexStore,
): MidEdgeContact | undefined {
  const leaves: LeafFeature[] = [];
  const seen = new Set<FeatureId>();
  for (const childId of childIds) {
    for (const id of [childId, ...descendantIds(forest, childId)]) {
      if (seen.has(id)) continue;
      seen.add(id);
      const f: Feature | undefined = forest.byId.get(id);
      if (f !== undefined && f.kind === FEATURE_KIND.Leaf) leaves.push(f);
    }
  }
  if (!bodiesPresent(parent, store) || !leaves.every((leaf) => bodiesPresent(leaf, store))) return undefined;
  for (const leaf of leaves) {
    const found = contactOf(leaf, parent, store) ?? contactOf(parent, leaf, store);
    if (found !== undefined) return found;
  }
  for (let i = 0; i < leaves.length; i += 1) {
    for (let j = i + 1; j < leaves.length; j += 1) {
      const found = contactOf(leaves[i]!, leaves[j]!, store) ?? contactOf(leaves[j]!, leaves[i]!, store);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}
