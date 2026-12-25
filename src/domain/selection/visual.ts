// U22 選択機能の、地物に対する視覚フィードバックの分類処理（FR-82、教訓 5.29）。
//
// 描画処理自体は描画側が担う。このモジュールは「どの地物がどの選択分類に入るか」だけを単一の判定で
// 決める。分類は次の 2 種類で、同時に成立しうる。
// - ActiveFeature: アクティブ地物。太いシアンの輪郭とシアンの塗りで描画される。
// - ContextFeature: アクティブでない頂点選択の所有地物。点線の輪郭で描画される（FR-82）。
//   アクティブ地物が存在する場合も成立する（{@link classifyFeatures} の規則）。
//
// 頂点側（FR-79 の全頂点マーカー、FR-80/82 の選択・ドラッグ中表示、FR-110 の表示上限）はここでは
// 判定しない。以前は描画経路に接続されていない分類器の複製が残っていたため統合した（B2）。
// 実際の経路はハンドル側（`ui/map/active-feature-handles.ts` の
// `buildActiveFeatureHandlePrimitives`）であり、表示上限の検査、選択リングの上限除外、
// ドラッグ中のリングは、そちらと `render/edit-handles-layer.ts` が決定し、
// 単体テストもそちらにある。ドラッグ中の頂点は、押下しただけの段階ではなく進行中のドラッグ状態から
// 取得する決まりである。複製側（選択集合のすべてをドラッグ中とみなす実装）とは結果も異なっていた。
// 同じ判定を 2 か所に置かない（教訓 5.29）。

import type { FeatureId, VertexId } from '../ids';

import { CONTEXT_KIND, EMPTY_CONTEXT, type VertexContext } from './context';

export const FEATURE_HIGHLIGHT = {
  /** 太いシアンの輪郭とシアンの塗り（FR-82）。 */
  Active: 'active',
  /**
   * 頂点選択コンテキスト地物に対する点線の輪郭（FR-82）。
   * アクティブ地物ではないが頂点選択を所有する地物に適用される。
   * アクティブ地物が無いことは条件ではない（{@link classifyFeatures} を参照）。
   */
  Context: 'context',
} as const;

export type FeatureHighlight =
  (typeof FEATURE_HIGHLIGHT)[keyof typeof FEATURE_HIGHLIGHT];

/**
 * FR-82 の地物分類規則を定義する単一の関数。{@link classifyFeatureHighlights} もこの関数を
 * 経由するため、描画経路とその他の参照元で判定が食い違うことはない（教訓 5.29）。
 *
 * アクティブ地物は太いシアンの輪郭と塗り、頂点選択コンテキスト地物は点線の輪郭になる。
 * FR-82 ではこの 2 つの状態を排他的な選択肢ではなく並列に定義しており、実際に同時発生しうる。
 * U22 の HIT_KIND.Vertex 分岐は所有地物を `activeFeature` に昇格させないため、
 * 「A がアクティブ・B の頂点を掴んでいる」は到達可能な状態であり、ハンドル層はその状態で既に B の
 * ハンドルを描画している。合成規則は 1 つだけで、同一地物ではアクティブを優先し、
 * スタイルを重ねない（選択スタイル優先）。アクティブ地物と頂点選択の所有地物を兼ねる地物は Active
 * としてのみ扱う。そのため点線の輪郭は常に「アクティブ地物ではない、頂点選択の所有地物」だけを
 * 意味する。
 *
 * 以前の「Context はアクティブ地物が無いときだけ」という規則には戻さないこと（敵対レビュー LOW で
 * 記録された仕様変更）。要件定義書 FR-82 は「アクティブ地物は太いシアン…、頂点選択コンテキスト
 * 地物は点線アウトライン、選択済み頂点とドラッグ中頂点を別スタイルで区別」を並列な状態として
 * 列挙しており、点線の輪郭をアクティブ地物の不在に条件づけてはいない。
 * 以前の狭い規則は実装側の独自解釈であり、FR-30 共有頂点で日常的に起きる「A がアクティブ・B の
 * 頂点を選択」の状態において、B が何も強調描画されない不具合を生んでいた。
 * 適用する合成規則は上記の地物ごとのアクティブ優先だけである。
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
 * 描画側が実際に保持する 3 項組の選択情報。描画およびハンドルの経路は、`SelectionState` と解決
 * 済みの {@link VertexContext} ではなく、ストアが公開している
 * `(activeFeature, vertexOwner, vertexIds)` の 3 項目で選択状態を保持する。
 * これは {@link classifyFeatureHighlights} が受け取る入力形式である。
 */
export interface FeatureHighlightInput {
  /** アクティブ地物（FR-79）。存在しない場合は `null`。 */
  readonly activeFeature: FeatureId | null;
  /** `selection.vertexOwner`。頂点集合の単一の所有地物（FR-81）であり、存在しない場合は `null`。 */
  readonly vertexOwner: FeatureId | null;
  /** `selection.vertexIds`。選択された頂点の集合（FR-80）。 */
  readonly vertexIds: ReadonlySet<VertexId>;
}

/**
 * 描画経路向けの FR-82 地物単位の強調表示（アクティブ地物 / 頂点選択コンテキスト地物）を求める。
 * この関数自身は何も再判定せず、呼び出し側から受け取った 3 項目を {@link VertexContext} に変換して
 * {@link classifyFeatures} に委譲する。これにより「どの地物が点線か」の規則は 1 か所にだけ存在する
 * （教訓 5.29、二重実装禁止）。`vertexOwner` と非空集合の組み合わせは、構造上そのまま FR-81 の
 * Single コンテキストになる。ストアがその不変条件（`withVertexSet`: 集合が非空の場合に限り所有
 * 地物が非 null）を維持しており、保持する所有地物自体も `analyzeVertexContext` が生成した
 * 値であるため、ここでは所有地物の再解析や頂点から所有地物への逆引きは行わない。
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
