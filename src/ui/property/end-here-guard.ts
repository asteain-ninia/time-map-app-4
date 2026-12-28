// 「終わったことにする」を、入力途中の内容に関する確認ダイアログでいったん止めるときの手順（B156）。
// ボタンを押した時点の状態を保持しておき、ダイアログの選択後にその時点の地物がもう無ければ実行しない。

import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';

export interface EndHereGuardDeps {
  /** 板を出したら真。`proceed` は記録まで済めば真を返し、後から記録したら `discard` を呼ぶ（`draft-status.ts` の `DraftChangeGuard`）。 */
  readonly askBeforeChange: (featureId: FeatureId, proceed: (discard: () => void) => boolean) => boolean;
  /** 押した時点に地物が居るか（板に答えた時点の最新で引く）。 */
  readonly existsAt: (featureId: FeatureId, at: TimePoint) => boolean;
  readonly run: (featureId: FeatureId, at: TimePoint, discard: () => void) => boolean;
  readonly refuse: (at: TimePoint) => void;
}

/** `at` は押した時点。板で止めたなら走らせずに戻る。 */
export function runEndHereGuarded(
  deps: EndHereGuardDeps,
  featureId: FeatureId,
  at: TimePoint,
  runNow: () => void,
): void {
  const stopped = deps.askBeforeChange(featureId, (discard) => {
    if (!deps.existsAt(featureId, at)) {
      deps.refuse(at);
      return false;
    }
    return deps.run(featureId, at, discard);
  });
  if (!stopped) runNow();
}
