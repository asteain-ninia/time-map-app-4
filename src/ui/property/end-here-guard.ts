// 「終わったことにする」を打ちかけの板で止めるときの手順（B156）。押した時点を閉じ込めて、板に答えた後に
// その時点の地物がもう無ければ走らせない。

import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';

export interface EndHereGuardDeps {
  readonly askBeforeChange: (featureId: FeatureId, proceed: () => void) => boolean;
  /** 押した時点に地物が居るか（板に答えた時点の最新で引く）。 */
  readonly existsAt: (featureId: FeatureId, at: TimePoint) => boolean;
  readonly run: (featureId: FeatureId, at: TimePoint) => void;
  readonly refuse: (at: TimePoint) => void;
}

/** `at` は押した時点。板で止めたなら走らせずに戻る。 */
export function runEndHereGuarded(
  deps: EndHereGuardDeps,
  featureId: FeatureId,
  at: TimePoint,
  runNow: () => void,
): void {
  const stopped = deps.askBeforeChange(featureId, () => {
    if (!deps.existsAt(featureId, at)) {
      deps.refuse(at);
      return;
    }
    deps.run(featureId, at);
  });
  if (!stopped) runNow();
}
