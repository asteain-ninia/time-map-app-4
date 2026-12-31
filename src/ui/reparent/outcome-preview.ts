// 所属変更を確定したときの、地物の存在と種類の変化の予告。確定を試した前後の記録の違いから作る。
// 下位領域を失って存在しなくなる集約地物は、`carry-notice.ts` が示す。

import { endedTogether } from '../../domain/affiliation/children-left-top-level';
import { endsBefore, intersectIntervals, mergeIntervals, type TimeInterval } from '../../domain/affiliation/series-intervals';
import { effectiveEnd } from '../../domain/anchor-series';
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
import type { GeneratedDirectDomainNamePeriod } from '../../domain/promotion/materialize-over-time';
import type { Calendar } from '../../domain/time/calendar';
import { compare, isWithin, normalize } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { featuresAt } from '../live-lookup';
import { endedTogetherLines } from '../property/promoted-children-impact';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';

import type { DirectDomainNamePeriod, ReparentOutcome } from './preview-decision';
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
  return { directDomainOwners, directDomainNamePeriods: namePeriods(after, now, trial.result.generatedDirectDomainNamePeriods ?? [], at, calendar), removedRecords, lines };
}

/**
 * 本体が名前を付けると決めた新しい区間で、確定を試した後にも直轄領として存在する記録から
 * 名前を読む。錨が統合されたり、上位領域に名前が追従したりしても、その区間の名前を使う。
 */
function namePeriods(
  after: DomainProject, now: ExistenceIndex, generated: readonly GeneratedDirectDomainNamePeriod[],
  at: TimePoint, calendar: Calendar,
): ReadonlyMap<FeatureId, readonly DirectDomainNamePeriod[]> {
  const groups = new Map<FeatureId, { ownerId: FeatureId; intervals: TimeInterval[] }>();
  for (const period of generated) {
    const group = groups.get(period.directDomainId);
    if (group === undefined) groups.set(period.directDomainId, { ownerId: period.ownerId, intervals: [period] });
    else group.intervals.push(period);
  }
  const histories = new Map(after.histories.map(h => [h.featureId, h]));
  const byOwner = new Map<FeatureId, { start: TimePoint; end: TimePoint | null; name: string }[]>();
  for (const [id, { ownerId, intervals }] of groups) {
    const history = histories.get(id);
    if (history === undefined) continue;
    const parent = mergeIntervals((now.spansOf.get(ownerId) ?? [])
      .filter(span => span.kind === FEATURE_KIND.Aggregate).map(span => span.interval), calendar);
    const actual = intersectIntervals(existenceIntervals(now, id), parent, calendar);
    const named = intersectIntervals(mergeIntervals(intervals, calendar), actual, calendar);
    const periods = byOwner.get(ownerId) ?? [];
    byOwner.set(ownerId, periods);
    // 錨と区間は古い順なので、読む場所を戻さない。記録の分かれ方は本体の最終結果を使う。
    let cursor = 0;
    const entries = history.series.entries;
    for (const [i, entry] of entries.entries()) {
      const record = entry.anchor.snapshot.features.find(f => f.id === id);
      if (record === undefined || !isDirectDomainLeaf(record) || record.parentId !== ownerId) continue;
      const end = effectiveEnd(entries, i, calendar);
      if (end !== null && compare(entry.start, end, calendar) >= 0) continue;
      while (cursor < named.length) {
        const interval = named[cursor]!;
        if (interval.end !== null && compare(interval.end, entry.start, calendar) <= 0) {
          cursor += 1;
          continue;
        }
        if (end !== null && compare(interval.start, end, calendar) >= 0) break;
        const start = compare(entry.start, interval.start, calendar) >= 0 ? entry.start : interval.start;
        const until = endsBefore(end, interval.end, calendar) ? end : interval.end;
        periods.push({ start, end: until, name: record.attributes.name });
        if (interval.end !== null && (end === null || compare(interval.end, end, calendar) <= 0)) cursor += 1;
        else break;
      }
    }
  }
  const result = new Map<FeatureId, readonly DirectDomainNamePeriod[]>();
  for (const [ownerId, periods] of byOwner) {
    const merged: { start: TimePoint; end: TimePoint | null; name: string }[] = [];
    for (const period of periods.sort((a, b) => compare(a.start, b.start, calendar))) {
      const previous = merged[merged.length - 1];
      if (previous !== undefined && previous.name === period.name && previous.end !== null &&
        compare(previous.end, period.start, calendar) === 0) {
        previous.end = period.end;
      } else merged.push(period);
    }
    result.set(ownerId, merged.map(period => ({
      ...period, startsAtConfirmation: compare(period.start, at, calendar) === 0,
    })));
  }
  return result;
}

/**
 * 重なりの解決で止まった試しから、終わる年の文を作る。どの地物を残しても存在すると
 * 言い切れず終了年の文を省くときや、ずっと存在するはずの区間が途中で失われ得るときは、
 * 年が変わる可能性を一度だけ知らせる。変わるかどうかの判定ではない。全部覆われたり、
 * 相手の形が途中で変わったりして、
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
  const lines = gainedPeriods(before, after, snapshot, calendar).flatMap(({ featureId, start, goesOn, endsAt, openEnded }) => {
    if (endsAt === null) {
      // 本当に終わる年がない区間でも、残す地物によって途中で存在しなくなる可能性があれば知らせる。
      // 別の文が終わりを言う区間や、元から存在する期間につながるだけの区間には知らせを足さない。
      if (openEnded && !endMayChange && !survives.gainedTail(featureId, start)) endMayChange = true;
      return [];
    }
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
  /** 差分の存在期間そのものに終わりがない。 */
  readonly openEnded: boolean;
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
      return { featureId, start, goesOn, endsAt: continues || saidElsewhere ? null : end, openEnded: end === null };
    });
  });
}
