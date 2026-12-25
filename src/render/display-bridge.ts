// U34 から U19 への描画境界の橋渡しモジュールである（受け入れ基準5、教訓 5.29 / 5.1 / 5.33）。
//
// 形状の食い違いを防ぐ境界である。U34（domain 層）は地物ごとに表示判定を行い、
// U08 の単一の `resolveFeatureArea` を通じて、描画すべき集約形状（`ResolvedDisplayShape.shape`）を
// 解決する。U19（render 層）は `EvaluatedArea` を描画し、その `.shape` を実際に塗りつぶし、
// 当たり判定、ラベル配置に使う。この 2 つが接続されていなければ、U34 が解決した形状は使われない
// 出力になる。その結果、「U34 が選んだ丸め先」と「U19 が描く形状」が食い違い、
// 教訓 5.29 が禁じる対概念矛盾が起きる。すなわち、描画されている形状と当たり判定やラベルに使う
// 形状が一致しなくなる。
//
// このモジュールは、`ResolvedDisplayShape.shape` をそのまま `EvaluatedArea.shape` へ渡す唯一の型
// 付きアダプタである。形状データは一切加工せず、同じ `GeoMultiPolygon` の参照と値、
// およびすべての飛び地片を保ったまま渡す（教訓 5.1）。ここでは再解決、再結合、
// 参照元の選び直しを行わない。形状が変更されずに渡るため、U19 の描画対象は U34 の解決結果とバイト
// 単位で一致し、両者の判定は構造上同じ元データを参照する（教訓 5.29 規約固定）。
//
// 層と依存の方向（技術方針 2.13）: このモジュールは `domain` ではなく `render` に置く。
// これにより、依存の向きは render から domain へ向かう内向きになる。
// `domain/display` は描画用の型に依存せず、`render` が domain の `ResolvedDisplayShape` を読み
// 込んで render の `EvaluatedArea` を出力する（教訓 5.33 偶然の構造一致に頼らず型で明示）。
//
// 純粋性: 新しい配列を生成して返し、入力は変更しない。

import type {
  ResolvedDisplayShape,
  ResolvedDisplayShapes,
} from '../domain/display';
import type { FeatureId } from '../domain/ids';

import type { EvaluatedArea, FeatureStyle } from './feature-layer';

/**
 * U34 の判定結果には含まれない描画側の付属情報である。具体的には、上流の FR-100/101 で決定済みの
 * スタイル（色など）、ラベル文字列、選択状態を指す。U34 が形状、判定結果、強調の有無を供給し、
 * U19 が表示用の装飾を供給する。両者の責務を相手に再導出させずに結合するための型である（教訓 5.30
 * 過剰共有の戒め: 形状の取得元は 1 か所だけにする）。
 *
 * `emphasized` は U34 の判定結果から引き継がれる。これにより、U34 が色情報を保持することなく、
 * 表示層が FR-43 の強調（例: ハイライト色への切り替え）を適用できる。
 */
export interface DisplayPresentation {
  readonly style: FeatureStyle;
  /** ラベル文字列。空文字の場合は、しきい値を満たしてもラベルを表示しない。 */
  readonly label: string;
  readonly selected: boolean;
}

/**
 * 描画対象 1 件ごとの表示装飾を解決する関数である。呼び出し側が `verdict`、`emphasized`、
 * `geometrySourceId` に応じて分岐できるよう、`ResolvedDisplayShape` 全体を引数に受け取る（例: FR-43
 * によるフォーカス領域の強調）。ただし、呼び出し側が形状を選ぶことはできず、
 * 形状は下の `shape` に固定される。
 */
export type PresentationFor = (resolved: ResolvedDisplayShape) => DisplayPresentation;

/**
 * U34 が解決した描画対象 1 件を U19 の `EvaluatedArea` へ変換する純粋関数である。
 * 形状は `resolved.shape` を変更せずにそのまま渡す。これが、U19 の塗りつぶし、当たり判定、
 * ラベル配置の対象形状と、U34 が U08 を通じて解決した形状が一致することを保証する唯一の箇所である
 * （教訓 5.29）。ID はブランド型の `FeatureId` から、U19 の描画器に依存しない規約が使う通常の文字列
 * ID へ変換する（教訓 5.33: 偶然の構造一致に頼らない明示的な型付きの橋渡し）。
 * 表示装飾（`style`、`label`、`selected`）は呼び出し側が渡すが、形状は渡せない。
 */
export function toEvaluatedArea(
  resolved: ResolvedDisplayShape,
  presentation: DisplayPresentation,
): EvaluatedArea {
  return {
    kind: 'area',
    id: resolved.featureId as string,
    // U34 が解決した形状をバイト単位でそのまま渡す（教訓 5.1 飛び地全片保持、教訓 5.29 単一由来）。
    // 再結合、一部の飛び地片の欠落、参照元の選び直しを行わない。
    shape: resolved.shape,
    ...(resolved.world === undefined ? {} : { world: resolved.world }),
    style: presentation.style,
    label: presentation.label,
    selected: presentation.selected,
  };
}

/**
 * U34 が解決した描画対象をすべて順番に U19 の `EvaluatedArea` へ変換する。
 * これにより、`buildFeaturePrimitives` は U34 が選択した集約形状または実形状をそのまま描画する
 * （受け入れ基準5）。`failures` は意図的に変換しない。U08 での解決に失敗した地物には
 * 形状がないため、描画バッチに含まれないだけである（受け入れ基準1: 省略は描画指示に現れない、
 * 教訓 5.18 異常終了ではなく不在として扱う）。純粋関数であり、新しい配列を生成して返し、
 * 入力は変更しない。
 */
export function toEvaluatedAreas(
  resolved: ResolvedDisplayShapes,
  presentationFor: PresentationFor,
): EvaluatedArea[] {
  return resolved.shapes.map((s) => toEvaluatedArea(s, presentationFor(s)));
}

/** ブランド型の `FeatureId`（U34）を、U19 が使う通常の文字列 ID として返す補助関数である。 */
export function evaluatedAreaId(featureId: FeatureId): string {
  return featureId as string;
}
