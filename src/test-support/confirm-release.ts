// ドラッグを離したときの確定と、輪の追加・削除の確定を、提案を作る所から検査が渡すポートの手続きまで
// 続けて動かす。画面では、提案を作った後の計算を束ねが進める。

import { startProcess, type ConsistencyPorts } from '../domain/consistency/index';
import { prepareRelease, RELEASE_OUTCOME, type FeatureSnapshot, type PreparedRelease, type ReleaseOutcome, type ReleasePreparation } from '../domain/editing/edit-flow';
import { prepareRingEdit } from '../domain/ring-edit/confirm';
import type { TimePoint } from '../domain/time/time-point';

interface ReleaseTarget<S> {
  readonly current: S;
  readonly ports: ConsistencyPorts<S, FeatureSnapshot>;
}

function run<S>({ proposal, settled }: PreparedRelease, { current, ports }: ReleaseTarget<S>): ReleaseOutcome<S> {
  if (settled !== undefined) return settled;
  return { kind: RELEASE_OUTCOME.Processed, result: startProcess(current, proposal, ports), proposal };
}

/** 離したときの確定。変化が無ければ何もしない。 */
export function confirmRelease<S>(input: ReleasePreparation & ReleaseTarget<S>): ReleaseOutcome<S> {
  return run(prepareRelease(input), input);
}

/** 輪の追加か削除の確定。 */
export function confirmRingEdit<S>(
  input: ReleaseTarget<S> & { readonly snapshot: FeatureSnapshot; readonly anchorTime: TimePoint },
): ReleaseOutcome<S> {
  return run(prepareRingEdit(input.snapshot, input.anchorTime), input);
}
