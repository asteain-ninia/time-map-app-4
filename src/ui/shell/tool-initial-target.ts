// 地物を選択してから［分割］［所属］［結合］を選んだときの、最初の対象（B590）。
//
// 使うのは、ツールを選んだ時だけである。分割や結合を確定した後・［選択を解除］や Esc で対象を離した後・ツールを
// 選んだまま一覧で別の地物を選んだときは、対象を入れない。重なりの解決の後に同じツールへ戻るときも、確定した直後と
// 同じく未選択から始める（`toolResumed`）。

import { FEATURE_KIND, type Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';

/** 対象を決めるのに読む、ストアの値。 */
export interface ToolStartState {
  readonly activeFeature: FeatureId | null;
  readonly toolResumed: boolean;
}

/**
 * 選択している地物を最初の対象にするなら、その地物。選択が無い・表示中の年に存在しない（`resolveFeature` が引けない）・
 * 点情報と線情報（どのツールも面情報だけを対象にする）では null。
 */
export function initialTargetOf(
  state: ToolStartState,
  resolveFeature: (featureId: FeatureId) => Feature | undefined,
): Feature | null {
  if (state.toolResumed || state.activeFeature === null) return null;
  const feature = resolveFeature(state.activeFeature);
  if (feature === undefined) return null;
  return feature.kind === FEATURE_KIND.Leaf || feature.kind === FEATURE_KIND.Aggregate ? feature : null;
}
