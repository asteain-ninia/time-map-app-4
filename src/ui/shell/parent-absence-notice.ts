// 所属変更と結合のダイアログに表示する、上位領域がより新しい年に存在しなくなることの予告。その間、
// 移した地物は最上位として扱われる。年の計算は `domain/affiliation/parent-carry.ts` で行い、
// ここでは文言の生成だけを行う。純粋。

import { parentAbsenceWithin, upcomingParentAbsence, type ParentAbsence, type CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import { existenceIndexOf, existingSliceAt, type ExistenceIndex } from '../../domain/hierarchy/existence';
import type { FeatureId } from '../../domain/ids';
import { mergeResultWindow } from '../../domain/merge/later-events';
import { mergeEndingTargets } from '../../domain/merge/proposal';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { PARENT_ABSENCE_STRINGS } from '../strings';
import { formatThatTime, formatTimePoint } from '../timeline/time-display';

/**
 * `at` に `targetIds` を `parentId` の下へ移すときの予告文。上位領域が存在しなくならなければ null。
 * `index` は、`histories` の存在する期間の索引。省略すると、その場で作成する。
 */
export function parentAbsenceNotice(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  parentName: string,
  at: TimePoint,
  targetIds: readonly FeatureId[],
  calendar: Calendar,
  index: ExistenceIndex = existenceIndexOf(histories, calendar),
  carryAcrossAbsence?: CarryAcrossAbsence,
): string | null {
  const absence = upcomingParentAbsence(histories, parentId, at, targetIds, calendar, index, carryAcrossAbsence);
  return absenceText(index, parentId, parentName, absence);
}

/**
 * `at` に `targetIds` を結合し、結合後の地物を `parentId` の下に置くときの予告文。結合後の地物が
 * 存在する期間だけを確認する。
 */
export function mergeParentAbsenceNotice(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  parentName: string,
  at: TimePoint,
  targetIds: readonly FeatureId[],
  calendar: Calendar,
  index: ExistenceIndex = existenceIndexOf(histories, calendar),
  carryAcrossAbsence?: CarryAcrossAbsence,
): string | null {
  const endingIds = mergeEndingTargets(existingSliceAt(histories, at, calendar).features, targetIds);
  const window = mergeResultWindow(histories, targetIds, endingIds, parentId, at, index, carryAcrossAbsence);
  return absenceText(index, parentId, parentName, parentAbsenceWithin(index, parentId, window));
}

function absenceText(index: ExistenceIndex, parentId: FeatureId, parentName: string, absence: ParentAbsence | null): string | null {
  if (absence === null) return null;
  // 地物が再び現れたときに既に上位領域が無ければ、その年は上位領域の終了年ではない。
  const endsHere = index.spansOf.get(parentId)?.some(({ interval }) =>
    interval.end !== null && compare(interval.end, absence.from, index.calendar) === 0,
  ) ?? false;
  const words = (at: TimePoint) => ({ label: formatTimePoint(at), that: formatThatTime(at) });
  return PARENT_ABSENCE_STRINGS.parentEnds(
    parentName,
    words(absence.from),
    absence.reappearsAt === null ? null : words(absence.reappearsAt),
    endsHere,
  );
}
