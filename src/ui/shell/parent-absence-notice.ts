// UI layer (shell): **所属変更・結ぶの確定の板が出す、親が後の年に居なくなる予告**（B146）。
//
// 年の計算は `domain/affiliation/parent-carry.ts` の `upcomingParentAbsence`（今回の所属が効く区間のうち、移した後に
// 親が存在しない区間）。その区間は、移した・結んだ地物を読む側で最上位と読む（B191）。ここは文にするだけ。純粋。

import { upcomingParentAbsence } from '../../domain/affiliation/parent-carry';
import type { ExistenceIndex } from '../../domain/hierarchy/existence';
import type { FeatureId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { PARENT_ABSENCE_STRINGS } from '../strings';
import { formatTimePoint } from '../timeline/time-display';

/**
 * `at` に `parentId` の下へ移す・結ぶときの予告の文。親が居なくならなければ null。
 * `targetIds` は移す地物（結ぶ場合は空＝無期限の新しい地物）。`index` は `histories` の存在する区間の索引
 * （画面は記録 1 式ごとに覚えた `liveExistenceIndex` を渡す。省略すると、その場で作る）。
 */
export function parentAbsenceNotice(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  parentName: string,
  at: TimePoint,
  targetIds: readonly FeatureId[],
  calendar: Calendar,
  index?: ExistenceIndex,
): string | null {
  const absence = upcomingParentAbsence(histories, parentId, at, targetIds, calendar, index);
  if (absence === null) return null;
  return PARENT_ABSENCE_STRINGS.parentEnds(
    parentName,
    formatTimePoint(absence.from),
    absence.reappearsAt === null ? null : formatTimePoint(absence.reappearsAt),
  );
}
