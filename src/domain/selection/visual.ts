// U22 selection — visual-feedback CLASSIFICATION の地物側（FR-82、教訓 5.29）。
//
// 描くのは描画側の仕事で、ここは「どの地物がどの選択の分類に入るか」だけを 1 本の判定で決める。
// 分類は 2 つで、同時に立ちうる:
//   - ActiveFeature  : アクティブ地物 → 太いシアンの輪郭＋シアンの塗り。
//   - ContextFeature : アクティブでない、頂点選択の所有地物 → 点線の輪郭（FR-82）。
//                      アクティブ地物が居る間も立つ（{@link classifyFeatures} の規則）。
//
// 頂点側（FR-79 の全頂点マーカー・FR-80/82 の選択／ドラッグ中・FR-110 の表示上限）は、
// ここでは判定しない。描画へ結線されていない分類器が写しとして残っていた（B2）ので畳んだ:
// 実経路はハンドルの経路（`ui/map/active-feature-handles.ts` の
// `buildActiveFeatureHandlePrimitives`）で、上限の門・選択リングの免除・ドラッグ中の輪は
// そちらと `render/edit-handles-layer.ts` が決め、単体もそちらにある。ドラッグ中の頂点は
// 押しただけの局面ではなく進行中のドラッグから引く決まりで、写しの側（選択集合全部を
// ドラッグ中と読む）とは答えも違っていた。同じ判定を 2 か所に置かない（教訓 5.29）。

import type { FeatureId, VertexId } from '../ids';

import { CONTEXT_KIND, EMPTY_CONTEXT, type VertexContext } from './context';

export const FEATURE_HIGHLIGHT = {
  /** Thick cyan outline + cyan fill (FR-82). */
  Active: 'active',
  /**
   * Dashed outline for the 頂点選択コンテキスト地物 (FR-82) — the feature that OWNS the
   * vertex selection while not being the active feature. NOT conditional on the absence
   * of an active feature (see {@link classifyFeatures}).
   */
  Context: 'context',
} as const;

export type FeatureHighlight =
  (typeof FEATURE_HIGHLIGHT)[keyof typeof FEATURE_HIGHLIGHT];

/**
 * The ONE place the FR-82 feature rule lives. {@link classifyFeatureHighlights} funnels
 * through it, so the draw path and any other reader can never disagree (教訓 5.29).
 *
 * Active feature → thick cyan outline + fill; 頂点選択コンテキスト地物 → dashed outline.
 * The two states are SEPARATE in FR-82 (it lists them side by side, not as alternatives)
 * and genuinely co-occur: U22's HIT_KIND.Vertex branch does not promote the owner to
 * activeFeature, so「A がアクティブ・B の頂点を掴んでいる」is a reachable state and the
 * handle layer already draws B's handles there. The ONE composition rule is that ACTIVE
 * WINS for the SAME feature (選択スタイル優先, never overlaid): a feature that is both
 * active and the vertex-selection owner reads as Active only, so a dashed outline always
 * means exactly「アクティブ地物ではない、頂点選択の所有地物」.
 *
 * DO NOT restore the older「Context はアクティブ地物が無いときだけ」rule (敵対レビュー LOW
 * が記録した仕様変更). 要件定義書 FR-82 enumerates 「アクティブ地物は太いシアン…、頂点選択
 * コンテキスト地物は点線アウトライン、選択済み頂点とドラッグ中頂点を別スタイルで区別」as
 * PARALLEL states and never makes the dashed outline conditional on there being no active
 * feature; the narrower rule was an implementation-local reading that made the reachable
 * 「A がアクティブ・B の頂点を選択」frame (FR-30 共有頂点の常態) draw B as nothing at all.
 * The only composition rule is ACTIVE-wins-per-feature, above.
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

/**
 * The selection triple a DRAW consumer actually holds. The render / handle path keeps the
 * selection as `(activeFeature, vertexOwner, vertexIds)` — the exact three fields the store
 * exposes — not as a `SelectionState` + a resolved {@link VertexContext}. This is the shape
 * {@link classifyFeatureHighlights} accepts.
 */
export interface FeatureHighlightInput {
  /** The active feature (FR-79), or null. */
  readonly activeFeature: FeatureId | null;
  /** `selection.vertexOwner` — the single owner of the vertex set (FR-81), or null. */
  readonly vertexOwner: FeatureId | null;
  /** `selection.vertexIds` — the selected vertices (FR-80). */
  readonly vertexIds: ReadonlySet<VertexId>;
}

/**
 * The FEATURE-level FR-82 highlights for the draw path (アクティブ地物 / 頂点選択コンテキスト
 * 地物). It does NOT re-decide anything: it lifts the caller's triple into a {@link VertexContext}
 * and returns {@link classifyFeatures}, so the「どの地物が点線か」rule exists exactly once
 * (教訓 5.29 二重実装禁止). `vertexOwner` with a non-empty set IS the FR-81 Single context
 * by construction: the store maintains that invariant (`withVertexSet`: owner non-null iff
 * the set is non-empty) and the owner it holds was itself produced by `analyzeVertexContext`,
 * so no second ownership analysis (and no vertex→owner lookup) is needed or performed here.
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
          vertexIds: input.vertexIds,
        };
  return classifyFeatures(input.activeFeature, context);
}
