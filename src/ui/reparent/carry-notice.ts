// UI layer (reparent): **所属変更の板が出す、後の記録への引き継ぎの予告**（B160）と、自動で消える集約地物が
// 再び現れる年の予告（B229）。
//
// 年の計算は確定と同じ（`domain/affiliation/parent-carry.ts` の `planParentCarry` と
// `domain/affiliation/emptied-parents.ts` の `planEmptiedParents` を、確定と同じく確定の前の記録に当てる。
// 教訓 5.26 / 5.29）。ここは文にするだけ。純粋。

import {
  aggregatesEmptiedByMove,
  planEmptiedParents,
  type EmptiedParentPlan,
} from '../../domain/affiliation/emptied-parents';
import {
  createdAggregateEndsAt,
  existingDestinationOf,
  firstParentCycle,
  planParentCarry,
  CARRY_DESTINATION,
  type CarryAcrossAbsence,
  type CarryDestination,
  type ParentCarryPlan,
} from '../../domain/affiliation/parent-carry';
import { subtractIntervals } from '../../domain/affiliation/series-intervals';
import { msgAffiliationParentCycle } from '../../domain/affiliation/messages';
import { featureDisplayNameIn, latestRecordedNames } from '../../domain/editing/containing-history';
import { featureDisplayName, type Feature } from '../../domain/feature';
import { idToString, type FeatureId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { formatThatTime, formatTimePoint } from '../timeline/time-display';

import { REPARENT_STRINGS, REPARENT_TEXT } from './strings';

/** 記録の最新の名前の表を、要るときに 1 回だけ作って使い回す（描くたびに全記録をなめない）。 */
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
 * `at` に `targetIds` を `destination` へ移すときの予告の文（無ければ空）。
 * 1. 後の記録にも新しい所属を入れる年、2. 所属が別に決まっているので止まる年、
 * 3. 新しく作る上位領域が下位領域を全部失って終わる年、4. 自動で消える集約地物が後の年に消える・再び現れる年
 * （{@link emptiedParentLines}）。
 * `features` は確定の提案に渡すのと同じ、`at` の年の地物（`affiliation/candidates.ts` の `featuresWithDestination`。
 * ダイアログの「自動で消えます」の行と同じもの）。記録の断面の全部を渡すと、選んでいない存在しない集約地物まで
 * 「自動で消える」と数える。
 * `removedRecords` は、確定を試して無くなると分かった記録（{@link ReparentOutcome}）。その年は、引き継ぐ年として言わない。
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
  // 自動で消える集約地物（その年の地物から数える。板の「自動で消えます」の文と同じ 1 本）の計画。引き継ぐ年の
  // 言い方にも要るので先に数える。
  const gaining = existingDestinationOf(destination);
  const emptied = aggregatesEmptiedByMove(features, targetIds, gaining);
  const emptiedPlans = planEmptiedParents(histories, emptied, plans, destination, at, calendar);
  const lines: string[] = [];
  const carriedOf = (p: ParentCarryPlan): readonly TimePoint[] => {
    // 移す地物自身が後の年に自動で消える区間を持つとき、その区間は確定で記録から切られるので、引き継ぐ記録の
    // 始まりは切った後の始まりになる（B241。3400 年の記録が 3400〜3500 年の居ない区間で切られて 3500 年から
    // 始まる形）。記録の区間（次の記録・止まる記録の手前まで）から居ない区間を引いた残りの始まりを言う。
    const lost = emptiedPlans.find((e) => e.featureId === p.targetId)?.lost ?? [];
    if (lost.length === 0) return p.carried;
    return p.carried.flatMap((start, i) =>
      subtractIntervals([{ start, end: p.carried[i + 1] ?? p.stopsAt }], lost, calendar).map((iv) => iv.start),
    );
  };
  // 引き継ぐ年と止まる年が同じ地物をまとめる。地物によって違えば、どの地物の話かを名前で言う
  // （まとめて言うと、同じ年に「適用する」と「維持する」が並ぶ。B469）。
  const ranges = new Map<string, { carried: string[]; stops: string[]; names: string[] }>();
  for (const p of plans) {
    const removed = removedRecords?.get(p.targetId) ?? [];
    const carried = yearLabels(
      carriedOf(p).filter((year) => !removed.some((r) => compare(r, year, calendar) === 0)),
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
    // 素性の欄の「この姿は○年まで続きます」と同じく、効く範囲の終わりは引き継ぎが無くても言う。
    if (stops.length > 0) lines.push(REPARENT_STRINGS.previewCarryStops(stops, who));
  }
  if (destination.kind === CARRY_DESTINATION.Created) {
    const end = createdAggregateEndsAt(plans, calendar);
    if (end !== null) lines.push(REPARENT_STRINGS.previewCreatedEnds(formatTimePoint(end)));
  }
  lines.push(...emptiedParentLines(histories, emptiedPlans, features, at, calendar));
  return lines;
}

/**
 * `at` に `targetIds` を `destination` へ移すと、後の年に互いを上位領域にする記録になるので確定できない、という断りの文
 * （そうならなければ null）。確定の断り（`domain/affiliation/parent-cycle-refusal.ts`）と同じ計画・同じ文で、押す前に言う。
 */
export function reparentCycleNotice(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  destination: CarryDestination,
  at: TimePoint,
  calendar: Calendar,
): string | null {
  const destinationId = existingDestinationOf(destination);
  if (destinationId === undefined) return null;
  const cycle = firstParentCycle(planParentCarry(histories, targetIds, destination, at, calendar));
  if (cycle === null) return null;
  const latest = lazyLatestNames(histories, calendar);
  const nameOf = (id: FeatureId): string => {
    const feature = features.find((f) => f.id === id);
    // 見ている年に居る地物は、その年の呼び方（名前が無ければ id）だけで呼ぶ（仮決定 74）。
    // 輪になる年の名前へ進むと、同じ板のほかの行（id）と食い違う。記録から引くのは
    // 見ている年に居ない地物だけ。
    if (feature !== undefined) return featureDisplayName(feature);
    return featureDisplayNameIn(histories, id, cycle.at, calendar, latest) ?? idToString(id);
  };
  return msgAffiliationParentCycle(formatTimePoint(cycle.at), nameOf(cycle.targetId), nameOf(destinationId));
}

/**
 * 自動で消える集約地物が、後の年に消える・再び現れることを言う文（年と種類ごとに 1 文。古い順）。`plans` は
 * 確定と同じ計画（`planEmptiedParents`・`planMergeEmptiedParents`・`planVanishEmptiedParents`）、`features` は
 * 確定の年の地物（名前を引く）、`at` は確定の年。
 *
 * 確定の年に消えること自体は呼び手が別の文で言う（所属変更・結ぶの板の「自動で消えます」、形を無くす確認の
 * 同じ文）ので、ここでは言わない。言うのは、確定の年には消えず後の年に消えるもの（B242。消える上位領域の
 * そのまた上位領域が、後の年の途中だけ下位領域を全て失う形）、一度戻ってまた消えるもの、再び現れる年
 * （区間が複数あればそのたび。B339）。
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
    let disappeared = false;
    for (const iv of p.lost) {
      if (p.emptiedAtStart && compare(iv.start, at, calendar) === 0) {
        disappeared = true;
        continue;
      }
      events.push({ featureId: p.featureId, at: iv.start, kind: disappeared ? 'again' : 'later' });
      disappeared = true;
    }
    for (const back of p.returns) events.push({ featureId: p.featureId, at: back, kind: 'returns' });
  }
  const latest = lazyLatestNames(histories, calendar);
  const nameOf = (id: FeatureId, year: TimePoint): string => {
    const feature = features.find((f) => f.id === id);
    // 見ている年に居る地物は、その年の呼び方（名前が無ければ id）だけで呼ぶ（仮決定 74）。
    // 消える年・再び現れる年の名前へ進まない。記録から引くのは見ている年に居ない地物だけ。
    if (feature !== undefined) return featureDisplayName(feature);
    return featureDisplayNameIn(histories, id, year, calendar, latest) ?? idToString(id);
  };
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
 * 引き継ぎが形だけ無い期間を越えて再び現れる記録まで届く所の知らせ（B389）。
 * 板はこれが空でないときだけ「越えるか止めるか」の選択を出す。年の計算は
 * 確定と同じ計画（`planParentCarry` の `absenceCrossings`）。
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
