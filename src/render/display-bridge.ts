// 表示する階層を選んだ結果（{@link ResolvedDisplayShape}）を、描画の入力（{@link EvaluatedArea}）に
// 直す。
//
// 形は、参照のまま渡す。ここで作り直すと、描いた形と、当たり判定やラベルの形が食い違う
// （教訓§5.29）。

import type {
  ResolvedDisplayShape,
  ResolvedDisplayShapes,
} from '../domain/display';

import type { EvaluatedArea, FeatureStyle } from './feature-layer';

/**
 * 形のほかに、描くのに要るもの（色・ラベル・選んでいるか）。`emphasized` は、表示する階層の
 * 計算から引き継ぐ。
 */
export interface DisplayPresentation {
  readonly style: FeatureStyle;
  /** ラベル文字列。空文字の場合は、しきい値を満たしてもラベルを表示しない。 */
  readonly label: string;
  readonly selected: boolean;
}

/** 地物ごとの見た目を返す関数。形は選べない。 */
export type PresentationFor = (resolved: ResolvedDisplayShape) => DisplayPresentation;

/** 1 件を直す。 */
export function toEvaluatedArea(
  resolved: ResolvedDisplayShape,
  presentation: DisplayPresentation,
): EvaluatedArea {
  return {
    kind: 'area',
    id: resolved.featureId as string,
    shape: resolved.shape,
    ...(resolved.world === undefined ? {} : { world: resolved.world }),
    style: presentation.style,
    label: presentation.label,
    selected: presentation.selected,
  };
}

/** 全部を、順番のまま直す。形を作れなかった `failures` は入れない。 */
export function toEvaluatedAreas(
  resolved: ResolvedDisplayShapes,
  presentationFor: PresentationFor,
): EvaluatedArea[] {
  return resolved.shapes.map((s) => toEvaluatedArea(s, presentationFor(s)));
}

