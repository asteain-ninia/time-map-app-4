// その年の上位領域。記録の `parentId` が指す地物がその年に存在すればそれを、
// しなければ最上位とみなす。年の状態から上位領域を読む所は、すべてこれを使う。
//
// 記録を書くときは使わない。元の `parentId` をそのまま写す。ここの結果を書くと、
// 上位領域が存在しない年に、所属が外れてしまう。

import type { Feature } from '../feature';
import type { FeatureId } from '../ids';

/** その年に存在する地物の id の集まり。 */
export interface PresentFeatureIds {
  has(id: FeatureId): boolean;
}

/** その年の上位領域の id。所属が無いか、上位領域がその年に存在しなければ undefined。 */
export function effectiveParentId(feature: Feature, present: PresentFeatureIds): FeatureId | undefined {
  const parentId = feature.parentId;
  return parentId !== undefined && present.has(parentId) ? parentId : undefined;
}
