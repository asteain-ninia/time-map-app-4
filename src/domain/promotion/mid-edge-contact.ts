// 面情報の頂点が、別の面情報の辺の途中（その面の頂点の無い所）に乗っている形（T 字）を探す。
//
// T 字の頂点は目盛りへ丸めた座標なので、相手の辺から目盛りの半分ほど外れる。そのため、上位領域から下位領域の
// ぶんを引く直轄領の作り方は、目盛りより細い重なりや隙間を抱えて面積の検算が合わず、所属変更を断る（B198）。
// 断るときに原因を言うため（`affiliation/proposal.ts` と `materialize-over-time.ts`）と、重なりのダイアログの
// 削りが優先した面の辺に同じ頂点を入れて共有頂点にするため（`ui/consistency-resolution.ts`）に使う。辺の途中の
// 判定は分けるの切り口と同じ 1 本（`knife/split-geometry.ts` の `liesMidEdge`。開発ガイド §5.44）。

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
 * 緯度の幅で輪や辺を事前に絞り込むときの余裕（度）。辺の途中の判定（`liesMidEdge`）の許容値
 * （`knife/split-geometry.ts` の `RING_SPOT_TOLERANCE`）より十分に広くしてある。許容値を広げた場合は、この値を
 * 下回らないように見直す。
 */
export const LAT_MARGIN_DEG = 1e-6;

/**
 * 輪 `ring`（閉じた頂点の並び）の辺のうち、`p` が途中に乗っている辺の始まりの添字。辺の i 番は `i → i+1`
 * （最後は先頭へ戻る）。`p` がその輪のどれかの頂点と同じ点にあるなら、辺の途中ではないので -1。同じ点かは、
 * 辺の途中の判定（`liesMidEdge`。経度を `p` の周へ寄せる）と同じく継ぎ目をまたいで読む（`samePointAcrossSeam`。
 * 開発ガイド §5.107）。体の無い頂点の辺は見ない。
 *
 * 1〜2 点で世界を一周する輪の辺は、輪の進む向きにたどって見る。この辺へ点を入れると半周以上の辺が残ることがあるので、
 * 入れる側は割る点も足す（`editing/edge-way.ts` の `splitsAroundAdded`。技術方針 §6.27）。
 *
 * `among` を渡せば、その番号の辺（小さい順）だけを見る。`p` のそばの辺を全部含むこと。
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
  // 緯度が離れた頂点と辺は、経度を寄せて測る前に除外する。頂点の多い輪では、ほとんどがこの判定で
  // 除外される。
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
 * 直轄領の作成処理が停止した段階のうち、T 字が原因になりうるもの。上位領域と下位領域の和（`resolve`）・
 * 下位領域どうしの和（`children`）・引き算・面積の検算・形の組み立てが該当し、目盛りより細い重なりによって
 * 和や差の計算が破綻する。上位領域の形そのものを解決できない段階（`original`）と半周の辺（`long-edge`）は T
 * 字が原因ではない。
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

/** 輪が引く頂点の体が、どれも頂点の置き場にあるか（無ければ壊れた記録で、断る原因は T 字ではない）。 */
function bodiesPresent(feature: LeafFeature, store: VertexStore): boolean {
  return feature.shape.rings.every((ring) => ring.vertexIds.every((id) => getVertex(store, id) !== undefined));
}

/**
 * 形を持つ末端 `parent` と、その下位領域 `childIds`（とその下の末端）のあいだの T 字を 1 つ探す。上位領域と
 * 下位領域の組を先に、下位領域どうしの組を後に、両方の向きで見る。見つからなければ undefined。
 *
 * 直轄領を作れずに断るときだけ呼ぶ（地物の数の 2 乗の組を見るので、普段の確定では呼ばない）。どれかの面情報の
 * 頂点の体が欠けている（壊れた記録）なら、断る原因はそちらなので探さない。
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
