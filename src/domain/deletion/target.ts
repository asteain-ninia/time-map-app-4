// U31 deletion — WHICH feature the "地物を削除" button acts on (FR-85).
//
// 教訓 5.3 / 5.4「操作対象は表示状態・現在の UI 文脈に限定する」: 削除対象は、プロパティの欄が
// いま見せている地物（`ui/property/selection-display.ts` の `decideDisplay`。アクティブ地物が
// 第一候補、なければ頂点選択コンテキストが Single のときその所有地物）。どちらも無ければ対象なし
// (ボタン無効)。データソース先頭・固定既定には落とさない。

import type { FeatureId } from '../ids';

export const DELETE_TARGET_KIND = {
  /** The active feature is the target (FR-79 priority). */
  ActiveFeature: 'activeFeature',
  /** No active feature; a single-owner vertex context is the target (FR-81). */
  ContextFeature: 'contextFeature',
  /** No active feature and no single-owner context → nothing to delete. */
  None: 'none',
} as const;

/**
 * The resolved delete target. A discriminated union so the feature id is ONLY
 * readable when there is one (受け入れ基準 4: 対象ある時のみ有効); the `None`
 * branch carries no id so a caller cannot accidentally delete a default.
 */
export type DeleteTarget =
  | { readonly kind: typeof DELETE_TARGET_KIND.ActiveFeature; readonly featureId: FeatureId }
  | { readonly kind: typeof DELETE_TARGET_KIND.ContextFeature; readonly featureId: FeatureId }
  | { readonly kind: typeof DELETE_TARGET_KIND.None };
