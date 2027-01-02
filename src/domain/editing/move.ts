// 地物の平行移動と、頂点の移動の、新しい座標を計算する。共有している相手への反映は、
// ここではしない。

import { withVertexCoordinate, type Vertex, type VertexStore, getVertex } from '../vertex';
import {
  FEATURE_KIND,
  referencedVertexIds,
  type Feature,
  type LeafFeature,
} from '../feature';
import { buildForest, descendantIds } from '../hierarchy/forest';
import type { VertexId } from '../ids';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { rigidMoveDelta } from './rigid-delta';
import type { VertexMoveDelta } from '../selection/contracts';

// `createCoordinate` を通す。-0 をそろえ、NaN や無限大になる移動をここで例外にする。壊れた座標が
// 保存まで届かない。
function shift(coord: WorldCoordinate, delta: VertexMoveDelta): WorldCoordinate {
  return createCoordinate(coord.lon + delta.dLon, coord.lat + delta.dLat);
}

/** 地物が引く頂点の一覧（重なりを除く。最初に出てくる順）。 */
export function featureVertexIds(feature: Feature): readonly VertexId[] {
  return [...new Set(referencedVertexIds(feature))];
}

/**
 * 地物の全部の頂点を同じ量だけ動かした座標。2 つの輪が共有する頂点も 1 度だけ動かす。
 * 見つからない番号は飛ばす。
 */
export function moveFeatureVertices(
  feature: Feature,
  store: VertexStore,
  delta: VertexMoveDelta,
): readonly Vertex[] {
  const out: Vertex[] = [];
  for (const id of featureVertexIds(feature)) {
    const v = getVertex(store, id);
    if (v === undefined) continue;
    out.push(withVertexCoordinate(v, shift(v.coordinate, delta)));
  }
  return out;
}

/** 選択した頂点を同じ量だけ動かした座標。 */
export function moveVertexSet(
  vertexIds: Iterable<VertexId>,
  store: VertexStore,
  delta: VertexMoveDelta,
): readonly Vertex[] {
  const out: Vertex[] = [];
  for (const id of vertexIds) {
    const v = getVertex(store, id);
    if (v === undefined) continue;
    out.push(withVertexCoordinate(v, shift(v.coordinate, delta)));
  }
  return out;
}

/**
 * ［動かす］で集約地物をドラッグしたときに、どの末端地物のどの頂点を動かすか。集約地物は自分の
 * 頂点を持たないので、下位の末端地物の頂点を動かす。
 */
export interface AggregateMovePlan {
  /** 引いた集約地物の下にある、その年に存在するすべての末端地物（途中の集約地物をたどる）。 */
  readonly leaves: readonly LeafFeature[];
  /** 動かす頂点。下位領域どうしだけで共有している頂点もここに入る。 */
  readonly movingVertexIds: readonly VertexId[];
  /** 動かさない頂点。{@link leaves} が参照する頂点のうち、外の面もその年に参照しているもの。 */
  readonly fixedVertexIds: readonly VertexId[];
  /** 動く頂点を 1 つ以上持つ末端地物の数（状態行に表示される「動かした下位領域の数」）。 */
  readonly movedLeafCount: number;
}

/**
 * 集約地物を動かす計画を立てる。`features` には、その年に存在する地物の全部を渡す（表示で
 * 隠している下位領域も動かす）。
 *
 * 「外」は、下位の末端地物でない面。面の頂点を共有できるのは面だけなので、線と点は数えない。
 * 見るのはその年の参照だけ。対象が存在しないか集約地物でなければ、空の計画を返す。
 */
export function planAggregateMove(
  aggregateId: Feature['id'],
  features: readonly Feature[],
): AggregateMovePlan {
  const forest = buildForest(features);
  const leaves: LeafFeature[] = [];
  const leafIds = new Set<Feature['id']>();
  if (forest.byId.get(aggregateId)?.kind === FEATURE_KIND.Aggregate) {
    for (const id of descendantIds(forest, aggregateId)) {
      const feature = forest.byId.get(id);
      if (feature?.kind !== FEATURE_KIND.Leaf) continue;
      leaves.push(feature);
      leafIds.add(id);
    }
  }
  const outside = new Set<VertexId>();
  for (const feature of features) {
    if (feature.kind !== FEATURE_KIND.Leaf || leafIds.has(feature.id)) continue;
    for (const id of referencedVertexIds(feature)) outside.add(id);
  }
  const moving: VertexId[] = [];
  const fixed: VertexId[] = [];
  const seen = new Set<VertexId>();
  let movedLeafCount = 0;
  for (const leaf of leaves) {
    let moves = false;
    for (const id of referencedVertexIds(leaf)) {
      if (!outside.has(id)) moves = true;
      if (seen.has(id)) continue;
      seen.add(id);
      (outside.has(id) ? fixed : moving).push(id);
    }
    if (moves) movedLeafCount += 1;
  }
  return { leaves, movingVertexIds: moving, fixedVertexIds: fixed, movedLeafCount };
}

/**
 * ドラッグ中の頂点の移動。主の頂点を `target` に置き、一緒に動く頂点を同じ量だけ動かす。
 *
 * - 動かす量は、ポインターの移動量でなく、主の頂点の元の位置から `target` までの差にする。
 *   押した位置は頂点から少しずれているので、ポインターの量で動かすと、主の頂点と残りの間が
 *   崩れる。滑りや吸着で主がずれたときも、全部が一緒に動く。
 * - そのため、引き始めの 1 回目に、押した位置と頂点のずれ（最大 8px）だけ全体が動く。
 *   1 つだけ動かすときと同じ規則にしてある。
 * - 経度の差は短いほうで測る。179.9 度から −179.9 度へは、東へ 0.2 度の移動になる。
 * - ポインターの経度は連続した値なので、差が 180 度を超えることがある。そのときは主の頂点も
 *   短いほうの差で置き直す。しないと、1 つの地物の頂点が 360 度離れた 2 か所に分かれ、
 *   範囲がほぼ世界の幅になって、探索が遅くなる。
 * - 差が 180 度以下なら、主の頂点は `target` をそのまま使う。計算し直すと、吸着や滑りの位置から
 *   丸めの分だけずれる。
 *
 * 主の頂点が見つからなければ undefined。一緒に動く頂点が見つからなければ、その頂点だけを飛ばす。
 */
export function moveDraggedVertexSet(
  primaryId: VertexId,
  companionIds: Iterable<VertexId> | undefined,
  store: VertexStore,
  target: WorldCoordinate,
): readonly Vertex[] | undefined {
  const primary = getVertex(store, primaryId);
  if (primary === undefined) return undefined;
  // まとめて滑らせる制限（`constrainSetSlide`）と同じ量を使う。
  const { dLon, dLat, wholeTurns } = rigidMoveDelta(primary.coordinate, target);
  const delta: VertexMoveDelta = { dLon, dLat };
  // 差が 180 度以下なら `target` をそのまま使う。
  const moved = wholeTurns
    ? withVertexCoordinate(
        primary,
        createCoordinate(primary.coordinate.lon + delta.dLon, target.lat),
      )
    : withVertexCoordinate(primary, target);
  if (companionIds === undefined) return [moved];
  const out: Vertex[] = [moved];
  for (const id of companionIds) {
    if (id === primaryId) continue; // 主の頂点は、もう置いてある。
    const v = getVertex(store, id);
    if (v === undefined) continue;
    out.push(withVertexCoordinate(v, shift(v.coordinate, delta)));
  }
  return out;
}
