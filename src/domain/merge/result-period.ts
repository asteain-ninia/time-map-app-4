// 合体（結合）の結果地物が居る期間。確定（`editing/apply-merge-proposal.ts` の `applyMergeProposal`）が結果地物の終わりを書くのと、
// 結ぶのダイアログの予告（`ui/shell/parent-absence-notice.ts`）が、確定の前の記録に当てて数える（教訓 5.26）。純粋。

import { featurePresence, insideAny, intersectIntervals, mergeIntervals, type TimeInterval } from '../affiliation/interval-edit';
import { countedAsChildIntervals, type ExistenceIndex } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

/**
 * **地物 `featureId` が `at` から途切れずに居続ける区間の終わり**（null は終わり無し。`at` に居なければ null）。
 * 自分の歴史に書かれた記録も、上位領域の歴史の錨の中に書かれた記録も数える（`featurePresence`）。`at` に効いている錨の
 * 書かれた終わりだけを見ると、次の 2 つの形で取りこぼす。
 * - 地物が `at` より後に錨を持つ（形を変えた年など）。「この年に終わったことにする」は終わりを最後の錨に
 *   しか書かないので、`at` の錨の書かれた終わりは null のまま。
 * - 地物が上位領域の歴史の錨の中に書かれていて、上位領域の次の錨に載らないことで終わる。
 * 一度終わって後の年にまた現れる地物は、`at` を含む区間の終わりで止め、後の年の記録には付いて行かない。
 */
function presenceEndAt(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): TimePoint | null {
  return featurePresence(histories, featureId, calendar).find((iv) => insideAny(at, [iv], calendar))?.end ?? null;
}

/**
 * 合体の結果地物の終わり: 結合の主体 `targetIds` の {@link presenceEndAt} のうち **最も遅い** もの（どれか 1 つでも終わりが
 * 無ければ null。B77。所有者の答え 2026-12-10「対象のうち最も遅い終わりを写す」）。
 */
export function mergeResultEndAt(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
): TimePoint | null {
  let latest: TimePoint | null = null;
  for (const id of targetIds) {
    const end = presenceEndAt(histories, id, at, calendar);
    if (end === null) return null;
    if (latest === null || compare(end, latest, calendar) > 0) latest = end;
  }
  return latest;
}

/**
 * `at` に `targetIds` を結んでできる結果地物が居る区間: `at` から {@link mergeResultEndAt} までのうち、結合の主体のどれかが
 * 存在する間（集約地物を結んだ結果地物は、下位領域が居ない間は存在しない）。`index` は `histories` の索引。
 */
export function mergeResultWindow(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
  index: ExistenceIndex,
): readonly TimeInterval[] {
  const existing = mergeIntervals(targetIds.flatMap((id) => countedAsChildIntervals(index, id)), calendar);
  return intersectIntervals(existing, [{ start: at, end: mergeResultEndAt(histories, targetIds, at, calendar) }], calendar);
}
