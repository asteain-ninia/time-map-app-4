// 存在しなくなる上位領域と、消える記録を、結合のダイアログで予告する文。所属変更と同じ文を使い、
// 確定と同じ計画（`planMergeParentChanges`）から作る。

import type { Feature } from '../../domain/feature';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import type { FeatureId } from '../../domain/ids';
import { planMergeParentChanges } from '../../domain/merge/moved-records';
import { mergeEndingTargets } from '../../domain/merge/proposal';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { emptiedNoticeLines } from '../reparent/carry-notice';
import { actualLook, formatChanges } from '../reparent/record-deltas';

/**
 * `at` に `targetIds` を合体し、結果地物を `gainingParentId` の下に置くときの予告。無ければ空。
 *
 * 1. 下位領域を全て失って、`at` から存在しなくなる上位領域。
 * 2. どの年にも存在しなくなる上位領域と、記録が残るか。
 * 3. より新しい年に存在しなくなるか、また存在する年。
 * 4. 記録を消す年。
 *
 * `features` は `at` に存在する地物。`carryAcrossAbsence` は、存在しない期間の後の扱いの選択。
 * 選択を出していなければ渡さない。
 */
export function mergeEmptiedNotice(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  gainingParentId: FeatureId | undefined,
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): readonly string[] {
  if (targetIds.length === 0) return [];
  const endingIds = mergeEndingTargets(features, targetIds);
  const { emptied, removed } = planMergeParentChanges(
    histories,
    { targetIds, endingIds, gainingId: gainingParentId, ...(carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence }) },
    at,
    calendar,
  );
  return [
    ...emptiedNoticeLines(histories, emptied, features, at, calendar),
    ...(removed.length === 0
      ? []
      : formatChanges(
          removed.map((r) => ({ kind: 'removed', owner: r.feature.id, name: actualLook(r.feature, r.feature.id).name, at: r.at })),
          calendar,
        )),
  ];
}
