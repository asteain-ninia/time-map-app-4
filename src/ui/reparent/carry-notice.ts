// UI layer (reparent): **所属変更の板が出す、後の記録への引き継ぎの予告**（B160）と、下位領域を全て失って存在しなくなる
// 集約地物が、後の年に存在しなくなる・再び現れる年の予告（B229）。
//
// 年の計算は確定と同じ引き継ぎの計画（`domain/affiliation/parent-carry.ts` の `planParentCarry`）を、確定と同じく確定の
// 前の記録に当てる。存在しなくなる集約地物は、その計画どおりに所属を差し替えた記録との存在の差から数える
// （`domain/affiliation/emptied-parents.ts` の `planEmptiedParents`。教訓 5.26 / 5.29）。ここは文にするだけ。純粋。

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
import { formatThatTime, formatThisTime, formatTimePoint } from '../timeline/time-display';

import { REPARENT_STRINGS, REPARENT_TEXT } from './strings';

/** 予告の文で地物を呼ぶ名前（その地物が存在しなくなる・再び存在する年を渡す）。 */
type NameInYear = (id: FeatureId, year: TimePoint) => string;

function nameInYearOf(histories: readonly FeatureHistory[], features: readonly Feature[], calendar: Calendar): NameInYear {
  const latest = lazyLatestNames(histories, calendar);
  return (id, year) => {
    const feature = features.find((f) => f.id === id);
    // 見ている年に存在する地物は、その年の呼び方（名前が無ければ id）だけで呼ぶ（仮決定 74）。
    // 消える年・再び現れる年の名前へ進まない。記録から引くのは見ている年に存在しない地物だけ。
    if (feature !== undefined) return featureDisplayName(feature);
    return featureDisplayNameIn(histories, id, year, calendar, latest) ?? idToString(id);
  };
}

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
 * 3. 新しく作る上位領域が下位領域を全部失って存在しなくなる年、4. 下位領域を全て失う集約地物が後の年に
 * 存在しなくなる・再び現れる年（{@link emptiedParentLines}。その年から存在しなくなることは、ダイアログが
 * `affiliation/preview.ts` の `aggregatesAbsentAfterMove` で言う）。
 * `features` は確定の提案に渡すのと同じ、`at` の年の地物（`affiliation/candidates.ts` の `featuresWithDestination`）。
 * 名前を引くのに使う。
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
  const lines: string[] = [];
  // 引き継ぐ年と止まる年が同じ地物をまとめる。地物によって違えば、どの地物のことかを名前で示す
  // （まとめて表示すると、同じ年に「適用する」と「維持する」が並ぶ。B469）。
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
    // 素性の欄の「この姿は○年まで続きます」と同じく、効く範囲の終わりは引き継ぎが無くても言う。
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
 * `at` に `targetIds` を `destination` へ移すと、より新しい年に互いを上位領域にする記録になるため確定できない、という
 * 拒否の文言（そうならなければ null）。`carryAcrossAbsence` は、ダイアログの「存在しない期間を越えて引き継ぐか」の
 * 選択。確定時の拒否（`domain/affiliation/parent-cycle-refusal.ts`）と同じ計画・同じ文言で、ボタンを押す前に
 * 表示する。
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
    // 見ている年に存在する地物は、その年の呼び方（名前が無ければ id）だけで呼ぶ（仮決定 74）。
    // 輪になる年の名前へ進むと、同じダイアログのほかの行（id）と食い違う。記録から引くのは見ている
    // 年に存在しない地物だけ。
    if (feature !== undefined) return featureDisplayName(feature);
    return featureDisplayNameIn(histories, id, cycle.at, calendar, latest) ?? idToString(id);
  };
  return msgAffiliationParentCycle(formatTimePoint(cycle.at), nameOf(cycle.targetId), nameOf(destinationId));
}

/** 下位領域を全て失って、どの年にも存在しなくなる集約地物の文（記録が無くなるもの、記録が残るものの順。無ければ空。B576）。 */
export function nowhereLines(
  histories: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  features: readonly Feature[],
  calendar: Calendar,
): readonly string[] {
  const nameOf = nameInYearOf(histories, features, calendar);
  return [NOWHERE_RECORD.Removed, NOWHERE_RECORD.Kept].flatMap((record) => {
    const names = plans.flatMap((p) => (p.nowhere === record ? [nameOf(p.featureId, p.lost[0]!.start)] : []));
    return names.length === 0
      ? []
      : [REPARENT_STRINGS.previewNowhere([...new Set(names)].join(REPARENT_TEXT.nameSeparator), record === NOWHERE_RECORD.Removed)];
  });
}

/**
 * 下位領域を全て失って、より古いどの年にも存在しなくなり、より新しい年から始まる集約地物の文（始まる年の古い順。
 * 存在しなくなる年・始まる年・現れ方ごとに 1 文。無ければ空。B763）。
 */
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

/**
 * 下位領域を全て失う集約地物の予告文全体（合体（結合）と、形を無くす確定）。確定の年から存在しなくなるもの、どの
 * 年にも存在しなくなるもの（{@link nowhereLines}）、より新しい年から始まるもの（{@link startsLaterLines}）、より
 * 新しい年に存在しなくなる・再び存在するもの（{@link emptiedParentLines}）の順。
 */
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
 * 所属変更で下位領域を全て失い、「この年から存在しなくなります」とは別の文言で表示する集約地物
 * （{@link reparentEmptiedNotice}）。
 */
export interface ReparentEmptiedNotice {
  /** その集約地物。確定の年から存在しなくなる文では言わない。 */
  readonly ids: ReadonlySet<FeatureId>;
  readonly lines: readonly string[];
}

/**
 * `at` に `targetIds` を `destination` へ移すと、どの年にも存在しなくなる集約地物（B576）・より新しい年から始まる
 * 集約地物（B763）と、その文。引数は {@link reparentCarryNotice} と同じ。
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
 * 下位領域を全て失う集約地物が、後の年に存在しなくなる・再び現れることを言う文（年と種類ごとに 1 文。古い順）。
 * `plans` は、確定の前後の存在の差から作った計画（所属変更の `planEmptiedParents`・合体（結合）の
 * `planMergeParentChanges`・形を無くす確定の `emptiedPlansAfterVanish`）。`features` は確定の年の地物
 * （名前を引く）、`at` は確定の年。
 *
 * 確定の年に存在しなくなること（所属変更の板と {@link emptiedNoticeLines}）と、どの年にも存在しなくなること
 * （{@link nowhereLines}）・後の年から始まること（{@link startsLaterLines}）は別の文で言うので、ここでは言わない。言うのは、確定の年には消えず後の年に消えるもの（B242。消える上位領域の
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
      // 前に消えてから一度も戻っていない（あいだの年は確定の前から存在しない）なら、消えたままなので
      // 表示しない。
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
 * 引き継ぎが形だけ無い期間を越えて再び現れる記録まで届く所の知らせ（B389）。ダイアログはこれが
 * 空でないときだけ「越えるか止めるか」の選択肢を表示する。年の計算は確定と同じ計画
 * （`planParentCarry` の `absenceCrossings`）。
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
