// U34 の表示パイプラインのセレクタであり、描画境界の接続を担う（FR-42 / FR-43、
// 受け入れ基準1 / 3 / 5、教訓 5.5 / 5.29 / 5.33）。
//
// 端から端までの接続点である。UI とセッションのストア（U16）は、表示制御の入力（`globalDepth` の
// N、および個別 `focus` の M、起点、強調）を、モードや選択とは別の軸で保持する（FR-42 非干渉）。
// このモジュールは、それらの入力を U19 向けの描画バッチへ変換する唯一の場所である。
// スライダーの値を変えるたびに描画指示が再生成されるため、操作が描画結果に反映される（教訓 5.5:
// 依存する状態は変更のたびに再導出する）。
//
// 処理の流れは次のとおりで、再実装をせずにすべて単一の処理を通る。
//
// - `displayControl` + `forest` → `buildDisplayDecisions`（U34: 階層深度とフォーカスから表示判定を
//   行う）
// - → `resolveDisplayShapes`（U34 から U08: 判定ごとの形状を解決する）
// - → `toEvaluatedAreas`（描画境界の変換 → U19 の入力）
//
// 範囲制限（FR-117 / 受け入れ基準1）: N と M はここでツリーから導出できる階層深度の範囲に収める。
// そのため、範囲外のスライダー値が渡っても不正な描画バッチは生成されない。
//
// 古いフォーカス（受け入れ基準3 / 教訓 5.2 / 5.5）: フォーカスの起点がツリーに存在しない場合、
// 例えば新しい歴上点で選択中の地物が消滅した場合、`buildDisplayDecisions` の内部で縦方向領域が
// 空になる。そのため、ツリー全体に全体の N だけを適用する動作になり、
// フォーカスは古い状態を引きずらずに無効化される。
//
// 層と依存の方向（技術方針 2.13）: このモジュールは `render` に置き、内向きの `domain` に依存する。
// ストアの表示制御部分を domain の ID で表現した単純な `DisplayControlInput` を受け取るため、
// `ui` 層には依存しない。ストアがこのモジュールを呼び出し、逆方向の依存は持たない。
//
// 純粋性: 新しい配列を生成して返し、入力は変更しない。

import {
  buildDisplayDecisions,
  clampThreshold,
  depthRange,
  resolveDisplayShapes,
  type DisplayShapeCache,
  type FocusConfig,
  type ResolvedDisplayShapes,
} from '../domain/display';
import type { Forest } from '../domain/hierarchy/forest';
import { derivedDepths, isDepthUndefined } from '../domain/hierarchy/depth';
import type { FeatureId } from '../domain/ids';
import type { VertexStore } from '../domain/vertex';

import {
  toEvaluatedAreas,
  type PresentationFor,
} from './display-bridge';
import type { EvaluatedArea } from './feature-layer';

/**
 * このパイプラインが受け取る表示制御の入力である。ストアの `displayControl` の内容を domain の ID
 * で表したものである。`render` が `ui` のセッション型を読み込まないように、
 * 単純な構造の入力型にしている（教訓 5.33: 明示的な型付きの境界）。
 */
export interface DisplayControlInput {
  /** 全体の階層深度のしきい値 N（FR-42）。ここでツリーの範囲に収める。 */
  readonly globalDepth: number;
  /** 個別フォーカス（FR-43）の設定。起点、個別の階層深度 M、強調の有無を持つ。 */
  readonly focus: {
    readonly originId: FeatureId | null;
    readonly depth: number;
    readonly emphasize: boolean;
  };
}

/**
 * 表示制御の入力を、U34 の `ResolvedDisplayShapes` へ解決する純粋関数である。
 * 描画対象の地物ごとに、表示判定と U08 で解決した形状を結び付けた結果を返す。
 * 最初に N と M をツリーから導出できる階層深度の範囲に収める（FR-117）。
 * これはパイプラインの形状解決層であり、U19 へ変換する前に呼び出し側が失敗や参照元を
 * 調べられるよう、別に公開している。
 *
 * 省略可能な {@link DisplayShapeCache} を渡すと、地物ごとの U08 の和集合による形状解決が差分
 * 更新になる（bughunt3）。キャッシュは呼び出し側がパイプラインの実行をまたいで保持する（例: 共有の
 * 表示解決キャッシュ）。`forest` と `store` の参照が同じで `control` だけが変わるスライダー
 * 操作では、末端地物から和集合の木全体を再計算せず、各描画対象の解決済み形状を再利用する。
 * キャッシュを使っても正しさは保たれ、キャッシュなしの結果とバイト単位で一致する。
 */
export function resolveDisplayControl(
  forest: Forest,
  store: VertexStore,
  control: DisplayControlInput,
  geometryCache?: DisplayShapeCache,
): ResolvedDisplayShapes {
  // キャッシュ付きの階層深度計算を 1 回、O(n) で行う（教訓 5.30 過少共有の戒め）。
  // 求めた階層深度のマップは、範囲制限の最大値の計算と `buildDisplayDecisions` の両方で使う。
  // これをしないと、`maxDerivedDepth` が範囲計算のために `derivedDepths` を 1 回実行した後、
  // `buildDisplayDecisions` が `derivedDepth` で各地物を個別にたどり直すことになる。
  // 鎖状のツリーでは O(n·depth)、およそ O(n²) の計算量になる。
  // ここで 1 回だけ計算して渡すことで、パイプライン全体の呼び出しを O(n) に抑える。
  const depths = derivedDepths(forest);
  let maxDepth = 0;
  for (const d of depths.values()) {
    if (!isDepthUndefined(d) && d > maxDepth) maxDepth = d;
  }
  const range = depthRange(maxDepth);
  const globalThreshold = clampThreshold(control.globalDepth, range);
  const focus: FocusConfig = {
    originId: control.focus.originId,
    depth: clampThreshold(control.focus.depth, range),
    emphasize: control.focus.emphasize,
  };

  const decisions = buildDisplayDecisions({ forest, depths, globalThreshold, focus });
  return resolveDisplayShapes(forest, store, decisions, geometryCache);
}

/**
 * 表示制御の入力を受け取り、U19 の `EvaluatedArea[]` 描画バッチを生成する純粋関数である。N、M、
 * 起点、強調、あるいはツリーや頂点が変わるたびにこの関数を再実行し、結果を U19 へ渡し直すことで、
 * スライダー操作を実際の描画に反映させる（教訓 5.5）。`toEvaluatedAreas` が
 * `ResolvedDisplayShape.shape` を変更せずにそのまま渡すため、U19 が描画する形状は U34 が U08 を
 * 通じて解決した形状とバイト単位で一致する（受け入れ基準5、教訓 5.29）。`presentationFor` は
 * 地物ごとのスタイル、ラベル、選択状態を返す。FR-43 の強調のため、`verdict` や `emphasized` に
 * 応じて分岐してよい。
 */
export function buildDisplayAreas(
  forest: Forest,
  store: VertexStore,
  control: DisplayControlInput,
  presentationFor: PresentationFor,
): EvaluatedArea[] {
  const resolved = resolveDisplayControl(forest, store, control);
  return toEvaluatedAreas(resolved, presentationFor);
}
