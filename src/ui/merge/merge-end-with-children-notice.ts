// UI layer (merge): **結合のダイアログが、下位領域ごと終わる予定の結合対象を知らせる行**（B730）。行があるときだけ、下位領域を
// 残すか、予定どおり終わらせるかの選択を出す。数え方は確定と同じ計画（`planMergeEndWithChildren`）。ここは文にするだけ。純粋。

import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import { endsBefore } from '../../domain/affiliation/series-intervals';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import type { Feature } from '../../domain/feature';
import { idToString, type FeatureId } from '../../domain/ids';
import { planMergeEndWithChildren } from '../../domain/merge/end-with-children';
import { planMergeLater } from '../../domain/merge/later-anchors';
import { mergeEndingTargets } from '../../domain/merge/proposal';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { summarizeNames } from '../property/delete-impact';
import { formatThatTime, formatTimePoint } from '../timeline/time-display';
import { MERGE_OPTIONS_STRINGS } from './strings';

/** `features` は結合の提案に渡すのと同じ、`at` の年の地物。 */
export function mergeEndWithChildrenLines(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): readonly string[] {
  const later = planMergeLater(histories, targetIds, mergeEndingTargets(features, targetIds), undefined, at, calendar, carryAcrossAbsence);
  const plan = planMergeEndWithChildren(histories, targetIds, later, at, calendar, carryAcrossAbsence);
  if (plan === undefined) return [];
  const nameOf = (id: FeatureId): string => featureDisplayNameIn(histories, id, at, calendar) ?? idToString(id);
  const { marked, written, resultEnd } = plan;
  return targetIds.flatMap((id) => {
    const children = [...(marked?.children ?? []), ...written].filter((c) => c.fromId === id);
    const [first] = children;
    if (first === undefined) return [];
    const endsAt = first.ended.start;
    const names = children.map((c) => nameOf(c.featureId));
    const lines = [MERGE_OPTIONS_STRINGS.endChildrenLine(nameOf(id), names.length, summarizeNames(names), formatTimePoint(endsAt), formatThatTime(endsAt))];
    if (!written.includes(first)) return lines;
    lines.push(MERGE_OPTIONS_STRINGS.endChildrenWritten(formatTimePoint(endsAt)));
    if (endsBefore(endsAt, resultEnd, calendar)) {
      for (const c of children) if (c.directDomain) lines.push(MERGE_OPTIONS_STRINGS.endChildrenLandLeaves(nameOf(c.featureId), formatTimePoint(endsAt)));
    }
    return lines;
  });
}
