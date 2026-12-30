// 歴史の錨の右クリック「○年に終わったことにする」の、時点と、できるか。
//
// 時点は歴史の錨の開始そのもの（月日まで）。年に丸めると、月日のある歴史の錨で、1 つ前の期間を
// 終わらせてしまう。
//
// できるかは、右サイドバーの［○年で終了する］や地図の右クリックと同じ判定で決める。

import { endHereSurvivalRefusal, type EndHereSurvivalRefusal } from '../../domain/affiliation/interval-edit';
import type { AnchorEntry } from '../../domain/anchor-series';
import type { DomainProject } from '../../domain/persistence/index';
import type { FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';

import { liveExistenceIndex } from '../live-lookup';
import { endHereTargetOf } from '../property/interval-edit';

/** その錨で終わらせる時点（錨の開始。月日があれば月日まで）。 */
export function endAtAnchorTime(entry: AnchorEntry): TimePoint {
  return entry.start;
}

/**
 * 終わらせられない理由。できるなら null。
 * - `absent`: その時点に地物が存在しない（下位領域が 1 つも存在しない集約地物など）。
 * - ほか: {@link endHereSurvivalRefusal} の理由。
 */
export type EndAtAnchorRefusal = 'absent' | EndHereSurvivalRefusal;

export function endAtAnchorRefusal(
  root: DomainProject,
  featureId: FeatureId,
  entry: AnchorEntry,
  calendar: Calendar,
): EndAtAnchorRefusal | null {
  const at = endAtAnchorTime(entry);
  const target = endHereTargetOf(root, featureId, at, calendar);
  if (target.kind === 'refused') return 'absent';
  const ownSeries = root.histories.find((h) => h.featureId === featureId)?.series;
  return ownSeries === undefined
    ? null
    : endHereSurvivalRefusal(ownSeries, featureId, at, calendar, () => liveExistenceIndex(root, calendar));
}
