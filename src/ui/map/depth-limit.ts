// 深さ（FR-42 の全体の深さ）の上限と、上限に収める計算。「深さ ▾」の部品とキー（Shift+[・Shift+]）の両方が使う。

import { FEATURE_KIND, type Feature } from '../../domain/feature';
import { maxDerivedDepth } from '../../domain/hierarchy/depth';
import { buildForest } from '../../domain/hierarchy/forest';

/** 渡した地物のうち、面情報の階層から導出できる最大の深さ。 */
export function maxDepthOf(features: readonly Feature[]): number {
  const areas = features.filter(
    (f) => f.kind === FEATURE_KIND.Leaf || f.kind === FEATURE_KIND.Aggregate,
  );
  return maxDerivedDepth(buildForest(areas));
}

/** 操作できる上限。最上位の地物しか無いデータでも深さを変えられるように、1 より下げない。 */
export function depthUpperLimit(maxDepth: number): number {
  return Math.max(maxDepth, 1);
}

/** 深さを 0〜上限の整数に収める。 */
export function clampDepth(depth: number, upperLimit: number): number {
  return Math.min(Math.max(0, Math.round(depth)), upperLimit);
}
