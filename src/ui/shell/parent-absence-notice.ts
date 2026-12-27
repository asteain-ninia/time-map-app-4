// UI layer (shell): **所属変更・結ぶの確定の板が出す、親が後の年に居なくなる予告**（B146）。
//
// 年の計算は `domain/affiliation/parent-carry.ts` の `upcomingParentAbsence`（今回の所属が効く区間のうち、移した後に
// 親が存在しない区間）と、結ぶは `parentAbsenceWithin` を結果地物が居る区間（`merge/result-period.ts`）に当てたもの。
// その区間は、移した・結んだ地物を読む側で最上位と読む（B191）。ここは文にするだけ。純粋。

import { parentAbsenceWithin, upcomingParentAbsence, type ParentAbsence, type CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import { existenceIndexOf, type ExistenceIndex } from '../../domain/hierarchy/existence';
import type { FeatureId } from '../../domain/ids';
import { mergeResultWindow } from '../../domain/merge/result-period';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { PARENT_ABSENCE_STRINGS } from '../strings';
import { formatThatTime, formatTimePoint } from '../timeline/time-display';

/**
 * `at` に `targetIds` を `parentId` の下へ移すときの予告の文。親が存在しなくならなければ null。`index` は
 * `histories` の存在する区間の索引（画面からは記録 1 式ごとに保持した `liveExistenceIndex` を渡す。省略すると、その
 * 場で作る）。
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
  return absenceText(parentName, upcomingParentAbsence(histories, parentId, at, targetIds, calendar, index, carryAcrossAbsence));
}

/**
 * `at` で `targetIds` を結合し、結果地物を `parentId` の下に置くときの予告メッセージ。結果地物が存在する区間だけで
 * 数える（結果地物が終わった後に親が終わっても、最上位になる地物がないので表示しない）。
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
  const window = mergeResultWindow(histories, targetIds, at, calendar, index, carryAcrossAbsence);
  return absenceText(parentName, parentAbsenceWithin(index, parentId, window));
}

function absenceText(parentName: string, absence: ParentAbsence | null): string | null {
  if (absence === null) return null;
  const words = (at: TimePoint) => ({ label: formatTimePoint(at), that: formatThatTime(at) });
  return PARENT_ABSENCE_STRINGS.parentEnds(
    parentName,
    words(absence.from),
    absence.reappearsAt === null ? null : words(absence.reappearsAt),
  );
}
