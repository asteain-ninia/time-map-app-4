// UI layer (merge): **結合のダイアログが出す、存在しなくなる上位領域と、削除する記録の予告**。所属変更の板と同じ文を出す
// （「下位領域をすべて失うため、この年から存在しなくなります」と、どの年にも存在しなくなる文、後の年に存在しなくなる・再び
// 存在する年の文、「…の記録を削除します」）。
//
// 数え方は確定と同じ。確定と同じ 1 本で主体の記録を動かした後の、存在の差から数える（`planMergeParentChanges`。
// 教訓 5.26 / 5.29）。ここは文にするだけ。純粋。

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
 * `at` に `targetIds` を結合し、結果の地物を `gainingParentId`（`mergeGainingParentId` で決定から求めたもの）の下に
 * 置くときの予告メッセージ（無ければ空）。次の内容を含む。1. 下位領域を全て失って `at` の年から存在しなくなる
 * 上位領域、2. どの年にも存在しなくなる上位領域と記録が残るかどうか、3. より新しい年に存在しなくなる・再び存在する年
 * （確定の年に存在しなくなるものが無くても、より新しい年にだけ存在しなくなる上位領域があれば表示する。B242）、4.
 * 国などの記録を削除する年（B259）。`features` は結合の提案に渡すのと同じ、`at` の年の地物（`live-lookup.ts` の
 * `existingFeaturesAt`）。`carryAcrossAbsence` は存在しない期間の後の扱いの選択で、選択欄を表示していなければ渡さない。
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
