// 「この年で終了する」の実行前に、入力を破棄するかどうかの確認を挟む手順。押した時点の状態を
// 記録し、確認後にその地物がなくなっていれば実行しない。

import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';

export interface EndHereGuardDeps {
  /**
   * 確認を出したら真。`proceed` は、記録まで済めば真を返し、後から記録したら `discard` を呼ぶ
   * （`draft-status.ts` の `DraftChangeGuard`）。
   */
  readonly askBeforeChange: (featureId: FeatureId, proceed: (discard: () => void) => boolean) => boolean;
  /** 押した時点に地物が存在するか（確認に答えた時点の最新で調べる）。 */
  readonly existsAt: (featureId: FeatureId, at: TimePoint) => boolean;
  readonly run: (featureId: FeatureId, at: TimePoint, discard: () => void) => boolean;
  readonly refuse: (at: TimePoint) => void;
}

/** `at` は押した時点。確認で止めたなら、実行せずに戻る。 */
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
