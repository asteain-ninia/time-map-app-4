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
import { formatTimePoint } from '../timeline/time-display';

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
 * 3. 新しく作る上位領域が下位領域を全部失って終わる年、4. 自動で消える集約地物が再び現れる年。
 * `features` は確定の提案に渡すのと同じ、`at` の年の地物（`affiliation/candidates.ts` の `featuresWithDestination`。
 * ダイアログの「自動で消えます」の行と同じもの）。記録の断面の全部を渡すと、選んでいない存在しない集約地物まで
 * 「自動で消える」と数える。
 */
export function reparentCarryNotice(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  destination: CarryDestination,
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  if (targetIds.length === 0) return [];
  const plans = planParentCarry(histories, targetIds, destination, at, calendar);
  const lines: string[] = [];
  const carried = yearLabels(
    plans.flatMap((p) => p.carried),
    calendar,
  );
  if (carried.length > 0) lines.push(REPARENT_STRINGS.previewCarryLater(carried));
  const stops = yearLabels(
    plans.flatMap((p) => (p.stopsAt === null ? [] : [p.stopsAt])),
    calendar,
  );
  // 素性の欄の「この姿は○年まで続きます」と同じく、効く範囲の終わりは引き継ぎが無くても言う。
  if (stops.length > 0) lines.push(REPARENT_STRINGS.previewCarryStops(stops));
  if (destination.kind === CARRY_DESTINATION.Created) {
    const end = createdAggregateEndsAt(plans, calendar);
    if (end !== null) lines.push(REPARENT_STRINGS.previewCreatedEnds(formatTimePoint(end)));
  }
  // 自動で消える集約地物（その年の地物から数える。板の「自動で消えます」の文と同じ 1 本）が再び現れる年。
  const gaining = existingDestinationOf(destination);
  const emptied = aggregatesEmptiedByMove(features, targetIds, gaining);
  lines.push(
    ...emptiedReturnLines(histories, planEmptiedParents(histories, emptied, plans, destination, at, calendar), features, calendar),
  );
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
 * 自動で消える集約地物が、下位領域が戻る後の年に再び現れることを言う文（年ごとに 1 文。古い順）。`plans` は
 * 確定と同じ計画（`planEmptiedParents`・`planMergeEmptiedParents`）、`features` は確定の年の地物（名前を引く）。
 * 所属変更と結ぶの板が使う。
 */
export function emptiedReturnLines(
  histories: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  features: readonly Feature[],
  calendar: Calendar,
): readonly string[] {
  const returning = plans.flatMap((p) =>
    p.emptiedAtStart && p.returnsAt !== null ? [{ featureId: p.featureId, at: p.returnsAt }] : [],
  );
  const latest = lazyLatestNames(histories, calendar);
  const years = [...returning.map((r) => r.at)].sort((a, b) => compare(a, b, calendar));
  const lines: string[] = [];
  years.forEach((year, i) => {
    const previous = years[i - 1];
    if (previous !== undefined && compare(previous, year, calendar) === 0) return;
    const names = returning
      .filter((r) => compare(r.at, year, calendar) === 0)
      .map((r) => {
        const feature = features.find((f) => f.id === r.featureId);
        // 見ている年に居る地物は、その年の呼び方（名前が無ければ id）だけで呼ぶ（仮決定 74）。
        // 再び現れる年の名前へ進まない。記録から引くのは見ている年に居ない地物だけ。
        if (feature !== undefined) return featureDisplayName(feature);
        return featureDisplayNameIn(histories, r.featureId, year, calendar, latest) ?? idToString(r.featureId);
      });
    lines.push(
      REPARENT_STRINGS.previewEmptiedReturns(names.join(REPARENT_TEXT.nameSeparator), formatTimePoint(year)),
    );
  });
  return lines;
}
