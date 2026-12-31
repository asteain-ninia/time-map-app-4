// 途中で存在しなくなってまた存在する地物を、結合のダイアログで知らせる文。
// 確定と同じ計画（`planMergeAbsenceCrossings`）から作る。

import { featureDisplayName, type Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import { planMergeAbsenceCrossings } from '../../domain/merge/later-events';
import { mergeEndingTargets } from '../../domain/merge/proposal';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { formatThatTime, formatTimePoint } from '../timeline/time-display';
import { MERGE_OPTIONS_STRINGS } from './strings';

/** `features` は結合の提案に渡すのと同じ、`at` の年の地物。 */
export function mergeAbsenceCrossingLines(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  const byId = new Map(features.map((f) => [f.id, f] as const));
  return planMergeAbsenceCrossings(histories, targetIds, mergeEndingTargets(features, targetIds), at, calendar).map((crossing) => {
    const feature = byId.get(crossing.featureId);
    return MERGE_OPTIONS_STRINGS.absenceCrossingLine(
      feature === undefined ? String(crossing.featureId) : featureDisplayName(feature),
      formatTimePoint(crossing.absentFrom),
      formatTimePoint(crossing.reappearsAt),
      formatThatTime(crossing.reappearsAt),
    );
  });
}
