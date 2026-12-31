// 所属変更のダイアログに出す予告の文。より新しい年の記録への引き継ぎと、下位領域をすべて失う
// 集約地物について書く。
//
// 年の計算は確定と同じ計画（{@link planParentCarry}・{@link planEmptiedParents}）を使う。
// ここでは文にするだけ。

import { NOWHERE_RECORD, planEmptiedParents, type EmptiedParentPlan } from '../../domain/affiliation/emptied-parents';
import {
  createdAggregateEndsAt,
  existingDestinationOf,
  firstParentCycle,
  planParentCarry,
  CARRY_DESTINATION,
  type CarryAcrossAbsence,
  type CarryDestination,
} from '../../domain/affiliation/parent-carry';
import { msgAffiliationParentCycle } from '../../domain/affiliation/messages';
import { featureDisplayNameIn, latestRecordedNames } from '../../domain/editing/containing-history';
import { featureDisplayName, type Feature } from '../../domain/feature';
import { idToString, type FeatureId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { rangesText } from '../property/direct-domain-inputs-impact';
import { formatThatTime, formatThisTime, formatTimePoint } from '../timeline/time-display';

import { REPARENT_STRINGS, REPARENT_TEXT } from './strings';

/** 予告の文で地物を呼ぶ名前（その地物が存在しなくなる・再び存在する年を渡す）。 */
type NameInYear = (id: FeatureId, year: TimePoint) => string;

function nameInYearOf(histories: readonly FeatureHistory[], features: readonly Feature[], calendar: Calendar): NameInYear {
  const latest = lazyLatestNames(histories, calendar);
  return (id, year) => {
    const feature = features.find((f) => f.id === id);
    // 表示している年に存在する地物は、その年の名前（名前が無ければ id）で表示する。記録から
    // 探すのは、存在しない地物だけ。
    if (feature !== undefined) return featureDisplayName(feature);
    return featureDisplayNameIn(histories, id, year, calendar, latest) ?? idToString(id);
  };
}

/** 記録の最も新しい名前の表を、要るときに 1 回だけ作る。 */
function lazyLatestNames(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
): () => ReturnType<typeof latestRecordedNames> {
  let table: ReturnType<typeof latestRecordedNames> | undefined;
  return () => (table ??= latestRecordedNames(histories, calendar));
}

/** 年の並びを古い順・重なりなしにして文字にする。 */
function yearLabels(times: readonly TimePoint[], calendar: Calendar): string[] {
  const sorted = [...times].sort((a, b) => compare(a, b, calendar));
  const out: TimePoint[] = [];
  for (const t of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && compare(last, t, calendar) === 0) continue;
    out.push(t);
  }
  return out.map(formatTimePoint);
}

/**
 * `at` に `targetIds` を `destination` へ移すときの予告の文。無ければ空。
 *
 * 1. より新しい年の記録にも、新しい所属を入れる年。
 * 2. 所属が別に決まっているので、止まる年。
 * 3. 新しく作る上位領域が、下位領域をすべて失って存在しなくなる年。
 * 4. 下位領域をすべて失う集約地物が、より新しい年に存在しなくなる・再び存在する
 *    年（{@link emptiedParentLines}）。
 *
 * `features` は、確定に使うのと同じ、`at` の年の地物。`removedRecords` は、確定すると無くなる
 * 記録（`ReparentOutcome`）で、その年は予告しない。
 */
export function reparentCarryNotice(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  destination: CarryDestination,
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
  removedRecords?: ReadonlyMap<FeatureId, readonly TimePoint[]>,
): readonly string[] {
  if (targetIds.length === 0) return [];
  const plans = planParentCarry(histories, targetIds, destination, at, calendar, undefined, {
    ...(carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence }),
  });
  const lines: string[] = [];
  // 引き継ぐ年と止まる年が同じ地物をまとめる。違えば、地物の名前を付けて分ける。
  const ranges = new Map<string, { carried: string[]; stops: string[]; names: string[] }>();
  for (const p of plans) {
    const removed = removedRecords?.get(p.targetId) ?? [];
    const carried = yearLabels(
      p.carried.filter((year) => !removed.some((r) => compare(r, year, calendar) === 0)),
      calendar,
    );
    const stops = p.stopsAt === null ? [] : [formatTimePoint(p.stopsAt)];
    const key = JSON.stringify([carried, stops]);
    const range = ranges.get(key) ?? { carried, stops, names: [] };
    ranges.set(key, range);
    const feature = features.find((f) => f.id === p.targetId);
    range.names.push(feature === undefined ? idToString(p.targetId) : featureDisplayName(feature));
  }
  for (const { carried, stops, names } of ranges.values()) {
    const who = ranges.size === 1 ? undefined : names;
    if (carried.length > 0) lines.push(REPARENT_STRINGS.previewCarryLater(carried, who));
    // 新しい所属が効く範囲の終わりは、引き継ぎが無くても言う。
    if (stops.length > 0) lines.push(REPARENT_STRINGS.previewCarryStops(stops, who));
  }
  if (destination.kind === CARRY_DESTINATION.Created) {
    const end = createdAggregateEndsAt(plans, calendar);
    if (end !== null) lines.push(REPARENT_STRINGS.previewCreatedEnds(formatTimePoint(end)));
  }
  lines.push(
    ...emptiedParentLines(histories, planEmptiedParents(histories, plans, destination, at, calendar), features, at, calendar),
  );
  return lines;
}

/**
 * `at` に `targetIds` を `destination` へ移すと、より新しい年に互いを上位領域にすることになり
 * 確定できないことを伝えるメッセージ。該当しなければ null。確定時に拒否されるときの文面
 * （`domain/affiliation/parent-cycle-refusal.ts`）と同じにする。`carryAcrossAbsence` は、存在しない
 * 期間を越えて引き継ぐかどうか。
 */
export function reparentCycleNotice(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  destination: CarryDestination,
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): string | null {
  const destinationId = existingDestinationOf(destination);
  if (destinationId === undefined) return null;
  const cycle = firstParentCycle(
    planParentCarry(histories, targetIds, destination, at, calendar, undefined, carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence }),
  );
  if (cycle === null) return null;
  const latest = lazyLatestNames(histories, calendar);
  const nameOf = (id: FeatureId): string => {
    const feature = features.find((f) => f.id === id);
    // 表示している年に存在する地物は、その年の名前で表示する。循環が起きる年の名前を使うと、
    // ダイアログのほかの行と食い違う。
    if (feature !== undefined) return featureDisplayName(feature);
    return featureDisplayNameIn(histories, id, cycle.at, calendar, latest) ?? idToString(id);
  };
  return msgAffiliationParentCycle(formatTimePoint(cycle.at), nameOf(cycle.targetId), nameOf(destinationId));
}

/** どの年にも存在しなくなる集約地物の文。無ければ空。 */
export function nowhereLines(
  histories: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  features: readonly Feature[],
  calendar: Calendar,
): readonly string[] {
  const nameOf = nameInYearOf(histories, features, calendar);
  const lines = [NOWHERE_RECORD.Removed, NOWHERE_RECORD.Kept].flatMap((record) => {
    const names = plans.flatMap((p) =>
      p.nowhere === record && p.droppedDirectDomainYears === undefined ? [nameOf(p.featureId, p.lost[0]!.start)] : []);
    return names.length === 0
      ? []
      : [REPARENT_STRINGS.previewNowhere([...new Set(names)].join(REPARENT_TEXT.nameSeparator), record === NOWHERE_RECORD.Removed)];
  });
  // 直轄領の記録も消えるものは、年が違うので 1 つずつ言う。
  const withDomains = plans.flatMap((p) =>
    p.droppedDirectDomainYears === undefined
      ? []
      : [REPARENT_STRINGS.previewNowhere(nameOf(p.featureId, p.lost[0]!.start), true, rangesText(p.droppedDirectDomainYears))]);
  return [...lines, ...withDomains];
}

/** より古い年には存在しなくなり、より新しい年から始まる集約地物の文。無ければ空。 */
export function startsLaterLines(
  histories: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  features: readonly Feature[],
  calendar: Calendar,
): readonly string[] {
  const nameOf = nameInYearOf(histories, features, calendar);
  const groups = new Map<string, { readonly lost: string; readonly year: string; readonly asLeaf: boolean; readonly names: string[] }>();
  const sorted = plans
    .flatMap((p) => (p.startsLater === undefined ? [] : [{ id: p.featureId, lost: p.lost[0]!.start, ...p.startsLater }]))
    .sort((a, b) => compare(a.at, b.at, calendar));
  for (const { id, lost, at, asLeaf } of sorted) {
    const [from, year] = [formatTimePoint(lost), formatTimePoint(at)];
    const key = JSON.stringify([from, year, asLeaf]);
    const group = groups.get(key) ?? { lost: from, year, asLeaf, names: [] };
    groups.set(key, group);
    const name = nameOf(id, lost);
    if (!group.names.includes(name)) group.names.push(name);
  }
  return [...groups.values()].map((g) =>
    REPARENT_STRINGS.previewStartsLater(g.names.join(REPARENT_TEXT.nameSeparator), g.lost, g.year, g.asLeaf),
  );
}

/** 下位領域をすべて失う集約地物の予告の全体。結合と、形を無くす確定で使う。 */
export function emptiedNoticeLines(
  histories: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  features: readonly Feature[],
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  const now = plans.flatMap((plan) =>
    plan.emptiedAtStart && plan.nowhere === undefined && plan.startsLater === undefined
      ? features.filter((f) => f.id === plan.featureId).map(featureDisplayName)
      : [],
  );
  return [
    ...(now.length === 0 ? [] : [REPARENT_STRINGS.previewAutoRemoved(now.join(REPARENT_TEXT.nameSeparator), formatThisTime(at))]),
    ...nowhereLines(histories, plans, features, calendar),
    ...startsLaterLines(histories, plans, features, calendar),
    ...emptiedParentLines(histories, plans, features, at, calendar),
  ];
}

/**
 * 「この年から存在しなくなります」とは別の文で知らせる
 * 集約地物（{@link reparentEmptiedNotice}）。
 */
export interface ReparentEmptiedNotice {
  /** その集約地物。確定の年から存在しなくなる文では言わない。 */
  readonly ids: ReadonlySet<FeatureId>;
  readonly lines: readonly string[];
}

/**
 * `at` に `targetIds` を `destination` へ移すと、どの年にも存在しなくなるか、より新しい年から始まる
 * 集約地物と、その説明文。引数は {@link reparentCarryNotice} と同じ。
 */
export function reparentEmptiedNotice(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  destination: CarryDestination,
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): ReparentEmptiedNotice {
  const carry = planParentCarry(histories, targetIds, destination, at, calendar, undefined, {
    ...(carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence }),
  });
  const plans = planEmptiedParents(histories, carry, destination, at, calendar)
    .filter((p) => p.nowhere !== undefined || p.startsLater !== undefined);
  return {
    ids: new Set(plans.map((p) => p.featureId)),
    lines: [...nowhereLines(histories, plans, features, calendar), ...startsLaterLines(histories, plans, features, calendar)],
  };
}

/**
 * 下位領域をすべて失う集約地物が、より新しい年に存在しなくなる・再び存在することの文（古い順）。
 * `plans` は確定の前後の違いから作った計画、`features` は確定の年 `at` の地物。
 *
 * 確定の年に存在しなくなることは、ほかの文が言うので、ここでは言わない。
 */
export function emptiedParentLines(
  histories: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  features: readonly Feature[],
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  type Kind = 'later' | 'again' | 'returns';
  const events: { readonly featureId: FeatureId; readonly at: TimePoint; readonly kind: Kind }[] = [];
  for (const p of plans) {
    if (p.nowhere !== undefined) continue;
    let disappeared = false;
    let previous = at;
    const { startsLater } = p;
    for (const iv of p.lost) {
      if (startsLater !== undefined && compare(iv.start, startsLater.at, calendar) < 0) {
        disappeared = true;
        previous = iv.start;
        continue;
      }
      if (p.emptiedAtStart && compare(iv.start, at, calendar) === 0) {
        disappeared = true;
        continue;
      }
      // それより古い年に存在しなくなってから、再び存在した年が無ければ、存在しない期間が
      // 続いているだけなので通知しない。
      const back = p.returns.some((r) => compare(previous, r, calendar) < 0 && compare(r, iv.start, calendar) <= 0);
      if (!disappeared || back) events.push({ featureId: p.featureId, at: iv.start, kind: disappeared ? 'again' : 'later' });
      disappeared = true;
      previous = iv.start;
    }
    for (const back of p.returns) {
      if (startsLater !== undefined && compare(back, startsLater.at, calendar) === 0) continue;
      events.push({ featureId: p.featureId, at: back, kind: 'returns' });
    }
  }
  const nameOf = nameInYearOf(histories, features, calendar);
  const kindOrder: Record<Kind, number> = { later: 0, again: 1, returns: 2 };
  const sorted = [...events].sort(
    (a, b) => compare(a.at, b.at, calendar) || kindOrder[a.kind] - kindOrder[b.kind],
  );
  const lines: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    const first = sorted[i]!;
    const group = sorted.filter(
      (e) => e.kind === first.kind && compare(e.at, first.at, calendar) === 0,
    );
    i += group.length;
    const names = [...new Set(group.map((e) => nameOf(e.featureId, e.at)))].join(REPARENT_TEXT.nameSeparator);
    const year = formatTimePoint(first.at);
    lines.push(
      first.kind === 'returns'
        ? REPARENT_STRINGS.previewEmptiedReturns(names, year)
        : first.kind === 'again'
          ? REPARENT_STRINGS.previewEmptiedAgain(names, year)
          : REPARENT_STRINGS.previewEmptiedLater(names, year),
    );
  }
  return lines;
}

/**
 * 引き継ぎが、存在しない期間を越えて、再び存在する記録まで届くことの通知。空でなければ、
 * ダイアログが「越えるか止めるか」の選択肢を表示する。
 */
export function reparentAbsenceCrossingLines(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  destination: CarryDestination,
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  if (targetIds.length === 0) return [];
  const plans = planParentCarry(histories, targetIds, destination, at, calendar);
  const latest = lazyLatestNames(histories, calendar);
  const lines: string[] = [];
  for (const plan of plans) {
    for (const crossing of plan.absenceCrossings) {
      const feature = features.find((f) => f.id === plan.targetId);
      const name =
        feature !== undefined
          ? featureDisplayName(feature)
          : (featureDisplayNameIn(histories, plan.targetId, at, calendar, latest) ??
            idToString(plan.targetId));
      lines.push(
        REPARENT_STRINGS.absenceCrossingLine(
          name,
          formatTimePoint(crossing.absentFrom),
          formatTimePoint(crossing.reappearsAt),
          formatThatTime(crossing.reappearsAt),
        ),
      );
    }
  }
  return lines;
}
