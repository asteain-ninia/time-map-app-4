// UI layer (shell): **所属変更・結ぶの確定の板が出す、親が後の年に居なくなる予告**（B146）。
//
// 年の計算は確定と同じ（`domain/affiliation/interval-edit.ts` の `upcomingParentAbsence` が
// `detachWhereParentAbsent` と同じ材料を使う）。ここは文にするだけ。純粋。

import { upcomingParentAbsence } from '../../domain/affiliation/interval-edit';
import type { FeatureId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { PARENT_ABSENCE_STRINGS } from '../strings';
import { formatTimePoint } from '../timeline/time-display';

/**
 * `at` に `parentId` の下へ移す・結ぶときの予告の文。親が居なくならなければ null。
 * `targetIds` は移す地物（結ぶ場合は空＝無期限の新しい地物）。
 */
export function parentAbsenceNotice(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  parentName: string,
  at: TimePoint,
  targetIds: readonly FeatureId[],
  calendar: Calendar,
): string | null {
  const absence = upcomingParentAbsence(histories, parentId, at, targetIds, calendar);
  if (absence === null) return null;
  return PARENT_ABSENCE_STRINGS.parentEnds(
    parentName,
    formatTimePoint(absence.from),
    absence.reappearsAt === null ? null : formatTimePoint(absence.reappearsAt),
  );
}
