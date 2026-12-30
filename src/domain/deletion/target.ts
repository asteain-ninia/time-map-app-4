// ［地物を削除］の対象。右サイドバーに出している地物（`decideDisplay`）と同じで、選んでいる地物、
// 無ければ、選んでいる頂点を持つただ 1 つの地物。どちらも無ければ対象は無い。

import type { FeatureId } from '../ids';

export const DELETE_TARGET_KIND = {
  /** 選んでいる地物。 */
  ActiveFeature: 'activeFeature',
  /** 選んでいる頂点を持つ、ただ 1 つの地物。 */
  ContextFeature: 'contextFeature',
  None: 'none',
} as const;

/** 削除の対象。無いとき（`None`）は id を持たない。 */
export type DeleteTarget =
  | { readonly kind: typeof DELETE_TARGET_KIND.ActiveFeature; readonly featureId: FeatureId }
  | { readonly kind: typeof DELETE_TARGET_KIND.ContextFeature; readonly featureId: FeatureId }
  | { readonly kind: typeof DELETE_TARGET_KIND.None };
