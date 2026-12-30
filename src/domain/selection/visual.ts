// 地物の強調表示の分類。描画は描画側が行う。
//
// - アクティブ地物: 太いシアンの輪郭と塗り
// - アクティブ地物ではない、頂点の選択の持ち主: 点線の輪郭
//
// 頂点の側の表示は、`ui/map/active-feature-handles.ts` と `render/edit-handles-layer.ts` が決める。

import type { FeatureId, VertexId } from '../ids';

import { CONTEXT_KIND, EMPTY_CONTEXT, type VertexContext } from './context';

export const FEATURE_HIGHLIGHT = {
  /** 太いシアンの輪郭とシアンの塗り。 */
  Active: 'active',
  /** 頂点の選択の持ち主で、アクティブ地物ではないもの。点線の輪郭になる。 */
  Context: 'context',
} as const;

export type FeatureHighlight =
  (typeof FEATURE_HIGHLIGHT)[keyof typeof FEATURE_HIGHLIGHT];

/**
 * 地物の強調を分類する。2 つの強調は同時に出る。アクティブ地物が頂点の持ち主でもあれば、
 * アクティブだけにする。
 *
 * 「点線はアクティブ地物が無いときだけ」にはしない。共有頂点では「A がアクティブで、
 * B の頂点を選択している」ことがよくあり、B に何の強調も付かなくなる。
 */
function classifyFeatures(
  activeFeature: FeatureId | null,
  context: VertexContext,
): Map<FeatureId, FeatureHighlight> {
  const features = new Map<FeatureId, FeatureHighlight>();
  if (activeFeature !== null) {
    features.set(activeFeature, FEATURE_HIGHLIGHT.Active);
  }
  if (context.kind === CONTEXT_KIND.Single && context.ownerFeatureId !== activeFeature) {
    features.set(context.ownerFeatureId, FEATURE_HIGHLIGHT.Context);
  }
  return features;
}

/** 強調の分類に使う選択の情報。 */
export interface FeatureHighlightInput {
  /** アクティブ地物。存在しない場合は `null`。 */
  readonly activeFeature: FeatureId | null;
  /** 選択中の頂点を持つ地物。無ければ `null`。 */
  readonly vertexOwner: FeatureId | null;
  readonly vertexIds: ReadonlySet<VertexId>;
}

/**
 * 地物の強調を、ストアが持つ 3 つの値から求める。`vertexOwner` は選択のときに決まっているので、
 * 頂点から引き直さない。
 */
export function classifyFeatureHighlights(
  input: FeatureHighlightInput,
): ReadonlyMap<FeatureId, FeatureHighlight> {
  const context: VertexContext =
    input.vertexOwner === null || input.vertexIds.size === 0
      ? EMPTY_CONTEXT
      : {
          kind: CONTEXT_KIND.Single,
          ownerFeatureId: input.vertexOwner,
        };
  return classifyFeatures(input.activeFeature, context);
}
