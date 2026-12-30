// UI layer (reparent): **所属変更の確定で変わる地物の存在と種類の予告**（B469）。
//
// 本番の提案・確定を試した前後の記録の差から作る。行き先が後の年に末端地物へ戻る、存在しない行き先の
// さらに上位の集約地物も存在し始める、といった所は、操作の種類からは決まらない。
// 下位領域を失って存在しなくなる集約地物は `carry-notice.ts` が言うので、ここでは言わない。

import { endedTogether } from '../../domain/affiliation/children-left-top-level';
import { featureDisplayNameIn, latestRecordedNames } from '../../domain/editing/containing-history';
import { FEATURE_KIND, isDirectDomainLeaf } from '../../domain/feature';
import {
  existenceDiff,
  existenceIndexOf,
  existenceIntervals,
  recordedAbsenceCauseAt,
} from '../../domain/hierarchy/existence';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { idToString, type FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare, isWithin, normalize } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { featuresAt } from '../live-lookup';
import { endedTogetherLines } from '../property/promoted-children-impact';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';

import type { ReparentOutcome } from './preview-decision';
import { REPARENT_STRINGS } from './strings';
import type { ReparentPreviewTrial } from './useReparentTool';

/** 試した確定の前後の差から、直轄領の有無と、存在・種類の変化の文を作る。 */
export function reparentOutcome(
  before: DomainProject,
  trial: ReparentPreviewTrial<DomainProject>,
  calendar: Calendar,
): ReparentOutcome {
  const after = trial.result.state;
  const { anchorTime: at, snapshot } = trial.proposal;
  const same = (a: TimePoint, b: TimePoint): boolean => compare(a, b, calendar) === 0;
  let latest: ReturnType<typeof latestRecordedNames> | undefined;
  const nameOf = (id: FeatureId): string =>
    featureDisplayNameIn(before.histories, id, at, calendar, () =>
      (latest ??= latestRecordedNames(before.histories, calendar))) ?? idToString(id);

  const afterAt = new Map(featuresAt(after, at).map((f) => [f.id, f]));
  const directDomainOwners = new Set<FeatureId>();
  for (const feature of afterAt.values()) {
    const owner = isDirectDomainLeaf(feature) ? effectiveParentId(feature, afterAt) : undefined;
    if (owner !== undefined) directDomainOwners.add(owner);
  }

  const lines: string[] = [];
  const was = existenceIndexOf(before.histories, calendar);
  const now = existenceIndexOf(after.histories, calendar);

  // 移す地物から上へたどり、最初に会う既存の地物が行き先。
  const created = new Set(snapshot.createdIds);
  const nextById = new Map(snapshot.nextFeatures.map((f) => [f.id, f]));
  const parentOf = (id: FeatureId): FeatureId | undefined => {
    const feature = nextById.get(id);
    return feature === undefined ? undefined : effectiveParentId(feature, nextById);
  };
  let gaining = parentOf(snapshot.targetIds[0]!);
  while (gaining !== undefined && created.has(gaining)) gaining = parentOf(gaining);

  // 存在し始める、既存の集約地物。
  const aggregates = before.histories.flatMap((h) =>
    (was.spansOf.get(h.featureId) ?? []).some((s) => s.kind === FEATURE_KIND.Aggregate) ? [h.featureId] : [],
  );
  for (const change of existenceDiff(was, now, aggregates)) {
    const name = nameOf(change.featureId);
    const intervals = existenceIntervals(now, change.featureId);
    for (const { start, end } of change.gained) {
      const goesOn = intervals.some((iv) => compare(iv.start, start, calendar) < 0 && isWithin(start, iv.start, iv.end, calendar));
      lines.push(
        same(start, at)
          ? REPARENT_STRINGS.previewAbsentDestination(name, formatThisTime(at))
          : goesOn
            ? REPARENT_STRINGS.previewExistsOn(name, formatTimePoint(start))
            : REPARENT_STRINGS.previewExistsLater(name, formatTimePoint(start)),
      );
      if (end === null) continue;
      const continues = intervals.some((iv) => isWithin(end, iv.start, iv.end, calendar));
      // 行き先の記録そのものが終わる年は、上位領域が終了する予告（`parentAbsenceNotice`）が言う。
      const saidElsewhere =
        change.featureId === gaining && recordedAbsenceCauseAt(now, change.featureId, end) !== 'no-children';
      if (!continues && !saidElsewhere) {
        lines.push(REPARENT_STRINGS.previewExistsUntil(name, formatTimePoint(end)));
      }
    }
  }

  // 新しく作る上位領域が、途中だけ存在しない期間。
  for (const id of snapshot.createdIds) {
    if (nextById.get(id)?.kind !== FEATURE_KIND.Aggregate) continue;
    const intervals = existenceIntervals(now, id);
    for (let i = 1; i < intervals.length; i += 1) {
      const from = intervals[i - 1]!.end;
      if (from === null) continue;
      lines.push(REPARENT_STRINGS.previewCreatedGap(formatTimePoint(from), formatTimePoint(intervals[i]!.start)));
    }
  }

  // 移す地物の無くなる記録と、確定の年より新しい記録で末端地物から集約地物に変わるもの。
  const afterById = new Map(after.histories.map((h) => [h.featureId, h]));
  const targets = new Set(snapshot.targetIds);
  const removedRecords = new Map<FeatureId, readonly TimePoint[]>();
  for (const history of before.histories) {
    const next = afterById.get(history.featureId);
    if (targets.has(history.featureId) && next !== history) {
      const kept = new Set(next?.series.entries.map((e) => normalize(e.start, calendar)));
      removedRecords.set(
        history.featureId,
        history.series.entries.flatMap((e) => (kept.has(normalize(e.start, calendar)) ? [] : [e.start])),
      );
    }
    if (next === undefined || next === history) continue;
    const years = history.series.entries.flatMap((entry) => {
      if (compare(entry.start, at, calendar) <= 0) return [];
      const old = entry.anchor.snapshot.features.find((f) => f.id === history.featureId);
      if (old?.kind !== FEATURE_KIND.Leaf) return [];
      return (now.spansOf.get(history.featureId) ?? []).some(
        (s) => s.kind === FEATURE_KIND.Aggregate && isWithin(entry.start, s.interval.start, s.interval.end, calendar),
      )
        ? [formatTimePoint(entry.start)]
        : [];
    });
    if (years.length > 0) {
      lines.push(REPARENT_STRINGS.previewLaterAggregate(nameOf(history.featureId), years));
    }
  }
  // 下位領域ごと終わる上位領域へ移して、同じ年に終わるようになる地物。
  lines.push(...endedTogetherLines(before, endedTogether(before.histories, after.histories, calendar), calendar));
  return { directDomainOwners, removedRecords, lines };
}
