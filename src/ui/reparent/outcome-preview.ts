// 所属変更を確定したときの、地物の存在と種類の変化の予告。確定を試した前後の記録の違いから作る。
// 下位領域を失って存在しなくなる集約地物は、`carry-notice.ts` が示す。

import { endedTogether } from '../../domain/affiliation/children-left-top-level';
import { intersectIntervals, mergeIntervals, subtractIntervals, type TimeInterval } from '../../domain/affiliation/series-intervals';
import { featureDisplayNameIn, latestRecordedNames } from '../../domain/editing/containing-history';
import { FEATURE_KIND, isDirectDomainLeaf } from '../../domain/feature';
import {
  existenceDiff,
  existenceIndexOf,
  existenceIntervals,
  recordedAbsenceCauseAt,
  type ExistenceIndex,
} from '../../domain/hierarchy/existence';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import type { AffiliationSnapshot } from '../../domain/editing/apply-affiliation-proposal';
import { idToString, type FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/serialize';
import { directDomainNameReservedIntervals } from '../../domain/promotion/materialize-over-time';
import type { Calendar } from '../../domain/time/calendar';
import { compare, isWithin, normalize } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { featuresAt } from '../live-lookup';
import { endedTogetherLines } from '../property/promoted-children-impact';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';

import type { ReparentOutcome } from './preview-decision';
import { REPARENT_STRINGS } from './strings';
import { survivesOverlapChoices } from './survives-overlap-choices';
import type { ReparentPausedTrial, ReparentPreviewTrial } from './useReparentTool';

/** 試した確定の前後の差から、直轄領の有無と、存在・種類の変化の文を作る。 */
export function reparentOutcome(
  before: DomainProject,
  trial: ReparentPreviewTrial<DomainProject>,
  calendar: Calendar,
): ReparentOutcome {
  const after = trial.result.state;
  const { anchorTime: at, snapshot } = trial.proposal;
  const nameOf = namesBefore(before, at, calendar);

  const afterAt = new Map(featuresAt(after, at).map((f) => [f.id, f]));
  const directDomainOwners = new Set<FeatureId>();
  for (const feature of afterAt.values()) {
    const owner = isDirectDomainLeaf(feature) ? effectiveParentId(feature, afterAt) : undefined;
    if (owner !== undefined) directDomainOwners.add(owner);
  }

  const lines: string[] = [];
  const now = existenceIndexOf(after.histories, calendar);
  const nextById = new Map(snapshot.nextFeatures.map((f) => [f.id, f]));
  for (const { featureId, start, goesOn, endsAt } of gainedPeriods(before, after, snapshot, calendar)) {
    const name = nameOf(featureId);
    lines.push(
      compare(start, at, calendar) === 0
        ? REPARENT_STRINGS.previewAbsentDestination(name, formatThisTime(at))
        : goesOn
          ? REPARENT_STRINGS.previewExistsOn(name, formatTimePoint(start))
          : REPARENT_STRINGS.previewExistsLater(name, formatTimePoint(start)),
    );
    if (endsAt !== null) lines.push(REPARENT_STRINGS.previewExistsUntil(name, formatTimePoint(endsAt)));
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
  return { directDomainOwners, directDomainNamePeriods: namePeriods(before, now, snapshot, at, calendar), removedRecords, lines };
}

/**
 * その確定で、元は形を持つ末端地物だった区間を集約地物に作り替え、実際に残りの領域を
 * 書いた範囲だけを求める。形を覆い尽くす期間や元から記録がある集約地物の期間は含めない。
 * 名前が同じで歴史の錨がまとめられても、入力と結果の種類の区間で境を見分けられる。
 */
function namePeriods(
  before: DomainProject, now: ExistenceIndex, snapshot: AffiliationSnapshot, at: TimePoint, calendar: Calendar,
): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const was = existenceIndexOf(before.histories, calendar);
  const moving = new Set(snapshot.targetIds);
  const next = new Map(snapshot.nextFeatures.map(f => [f.id, f]));
  const result = new Map<FeatureId, readonly TimeInterval[]>();
  for (const owner of snapshot.survivedTouchedIds) {
    if (next.get(owner)?.kind !== FEATURE_KIND.Aggregate) continue;
    const leaves = (was.spansOf.get(owner) ?? []).filter(s => s.kind === FEATURE_KIND.Leaf).map(s => s.interval);
    if (!leaves.some(iv => isWithin(at, iv.start, iv.end, calendar))) continue;
    const aggregate = (now.spansOf.get(owner) ?? []).filter(s => s.kind === FEATURE_KIND.Aggregate).map(s => s.interval);
    const promoted = intersectIntervals(mergeIntervals(leaves, calendar), mergeIntervals(aggregate, calendar), calendar);
    const direct = (now.pointingAt.get(owner) ?? []).filter(({ span }) => span.directDomainOf === owner).map(({ span }) => span.interval);
    const materialized = intersectIntervals(promoted, mergeIntervals(direct, calendar), calendar);
    const fromHere = intersectIntervals(materialized, [{ start: at, end: null }], calendar);
    const reserved = directDomainNameReservedIntervals(before.histories, owner, moving, at, calendar);
    result.set(owner, subtractIntervals(fromHere, mergeIntervals(reserved, calendar), calendar));
  }
  return result;
}

/**
 * 重なりの解決で止まった試しから、終わる年の文を作る。どの地物を残しても存在すると
 * 言い切れず終了年の文を省くときは、年が変わる可能性を一度だけ知らせる。
 * 変わるかどうかの判定ではない。全部覆われたり、相手の形が途中で変わったりして、
 * この試しでは終わる年を保証できない場合を含む。
 */
export function settledEndLines(
  before: DomainProject,
  trial: ReparentPausedTrial<DomainProject>,
  calendar: Calendar,
): readonly string[] {
  const { trialState: after, conflicts } = trial.result;
  const { anchorTime, snapshot } = trial.proposal;
  const nameOf = namesBefore(before, anchorTime, calendar);
  const survives = survivesOverlapChoices(after, conflicts, calendar);
  let endMayChange = false;
  const lines = gainedPeriods(before, after, snapshot, calendar).flatMap(({ featureId, start, goesOn, endsAt }) => {
    if (endsAt === null) return [];
    if (!survives.until(featureId, endsAt)) {
      endMayChange = true;
      return [];
    }
    const name = nameOf(featureId);
    return [
      ...(goesOn && survives.through(featureId, start, endsAt) ? [REPARENT_STRINGS.previewExistsOn(name, formatTimePoint(start))] : []),
      REPARENT_STRINGS.previewExistsUntil(name, formatTimePoint(endsAt)),
    ];
  });
  const together = endedTogether(before.histories, after.histories, calendar).filter(({ featureId, at, returnsAt }) => {
    const certain = survives.until(featureId, at) && (returnsAt === null || survives.at(featureId, returnsAt));
    if (!certain) endMayChange = true;
    return certain;
  });
  lines.push(...endedTogetherLines(before, together, calendar));
  if (endMayChange) lines.push(REPARENT_STRINGS.previewEndMayChangeWithOverlap);
  return lines;
}

/** 確定の前の記録から、`at` の年の名前を引く。 */
function namesBefore(before: DomainProject, at: TimePoint, calendar: Calendar): (id: FeatureId) => string {
  let latest: ReturnType<typeof latestRecordedNames> | undefined;
  return (id) =>
    featureDisplayNameIn(before.histories, id, at, calendar, () =>
      (latest ??= latestRecordedNames(before.histories, calendar))) ?? idToString(id);
}

/** 既存の集約地物が、`after` で新しく存在する期間。 */
interface GainedPeriod {
  readonly featureId: FeatureId;
  readonly start: TimePoint;
  /** 始まりの直前にも存在するか。 */
  readonly goesOn: boolean;
  /** 再び存在しなくなる年。続けて存在するか、ほかの文が言うなら null。 */
  readonly endsAt: TimePoint | null;
}

function gainedPeriods(
  before: DomainProject,
  after: DomainProject,
  snapshot: AffiliationSnapshot,
  calendar: Calendar,
): readonly GainedPeriod[] {
  const was = existenceIndexOf(before.histories, calendar);
  const now = existenceIndexOf(after.histories, calendar);
  // 移す地物から上へたどり、最初に会う既存の地物が移動先。
  const created = new Set(snapshot.createdIds);
  const nextById = new Map(snapshot.nextFeatures.map((f) => [f.id, f]));
  const parentOf = (id: FeatureId): FeatureId | undefined => {
    const feature = nextById.get(id);
    return feature === undefined ? undefined : effectiveParentId(feature, nextById);
  };
  let gaining = parentOf(snapshot.targetIds[0]!);
  while (gaining !== undefined && created.has(gaining)) gaining = parentOf(gaining);

  const aggregates = before.histories.flatMap((h) =>
    (was.spansOf.get(h.featureId) ?? []).some((s) => s.kind === FEATURE_KIND.Aggregate) ? [h.featureId] : [],
  );
  return existenceDiff(was, now, aggregates).flatMap(({ featureId, gained }) => {
    const intervals = existenceIntervals(now, featureId);
    return gained.map(({ start, end }): GainedPeriod => {
      const goesOn = intervals.some((iv) => compare(iv.start, start, calendar) < 0 && isWithin(start, iv.start, iv.end, calendar));
      const continues = end === null || intervals.some((iv) => isWithin(end, iv.start, iv.end, calendar));
      // 移動先の記録そのものが終わる年は、`parentAbsenceNotice` が言う。
      const saidElsewhere =
        end !== null && featureId === gaining && recordedAbsenceCauseAt(now, featureId, end) !== 'no-children';
      return { featureId, start, goesOn, endsAt: continues || saidElsewhere ? null : end };
    });
  });
}
