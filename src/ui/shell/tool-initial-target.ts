// 地物を選んでから［分割］［所属］［結合］を選んだときの、最初の対象。
//
// 使うのはツールを選んだときだけ。確定した後や、対象を外した後、重なりの解決から戻ったとき
// （`toolResumed`）は、未選択から始める。

import type { Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';

/** 対象を決めるのに読む、ストアの値。 */
export interface ToolStartState {
  readonly activeFeature: FeatureId | null;
  readonly toolResumed: boolean;
}

/**
 * 選択中の地物を返す。未選択か、表示中の年に存在しなければ null。その種類を対象にできるかは、
 * 呼び出し側が確かめる。
 */
export function initialTargetOf(
  state: ToolStartState,
  resolveFeature: (featureId: FeatureId) => Feature | undefined,
): Feature | null {
  if (state.toolResumed || state.activeFeature === null) return null;
  return resolveFeature(state.activeFeature) ?? null;
}
