// 下位領域を全て失った上位領域が、どの年に存在しなくなり、どの年に戻るかを求める。下位領域が無い
// 間だけ存在せず、下位領域が戻る年に、記録のとおりに戻る。
//
// ほとんどの確定は、上位領域の記録を切らない。その年に存在しないことは、読む側が決める
// （`hierarchy/existence.ts`）。予告は、確定の前後の存在する期間を比べて作る
// （{@link emptiedPlansBetween}）。
//
// - 所属変更（{@link planEmptiedParents}）: 確定と同じ引き継ぎの計画で、移す地物の所属だけを
//   差し替えた記録と比べる。形の計算はしない。
// - 合体（`planMergeParentChanges`）: 確定と同じ処理で主体と下位領域の記録を動かし、仮の結果地物を
//   足した記録と比べる。
// - 形を無くす確定（{@link emptiedPlansAfterVanish}）: 確定をそのまま当てた記録と比べる。
//
// 重なりの解決では {@link planIntervalEmptiedParents} で、下位領域が無くなる上位領域を求める。
//
// - 数えるのは、編集の前には下位領域があり、この確定で無くなった年だけ。
// - 一緒に消える上位領域は、その間は下位領域に数えない。
// - さらに上の上位領域も、同じ決まりで調べる。
//
// 戻った上位領域の名前・色・種別ラベル・所属は、編集の前にその年に効いていた記録のもの。
// 直轄領を持つ集約地物は、直轄領が下位領域に残るので、対象にならない。

import { createAnchorSnapshot } from '../anchor';
import { effectiveEnd, resolveAt, withEntrySnapshot } from '../anchor-series';
import { featureRecordAtIn, findHistoryIn } from '../editing/containing-history';
import { FEATURE_KIND, withChosenParentId, isAreaFeature } from '../feature';
import {
  aggregateRecordIntervals,
  existenceDiff,
  existingChildIntervals,
  existenceIndexOf,
  existenceIntervals,
  type ExistenceChange,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import {
  insideAny,
  intersectIntervals,
  mergeIntervals,
  splitSeriesAt,
  subtractIntervals,
  type TimeInterval,
} from './series-intervals';
import { aggregatesGoneBetween } from './interval-edit';
import { existingDestinationOf, type CarryDestination, type ParentCarryPlan } from './parent-carry';
import { dropVacatedRecords, withAncestors } from './vacated-aggregates';

/** 上位領域 1 つの、存在しなくなる区間（{@link planIntervalEmptiedParents}）。 */
export interface EmptiedParentCut {
  readonly featureId: FeatureId;
  /** 存在しなくなる区間（古い順。重ならない）。 */
  readonly lost: readonly TimeInterval[];
}

/** 下位領域が無い間だけ存在しなくなる上位領域 1 つの予告。 */
export interface EmptiedParentPlan {
  readonly featureId: FeatureId;
  /** 確定の年から存在しなくなるか。偽なら、より新しい年にだけ存在しなくなる。 */
  readonly emptiedAtStart: boolean;
  /** 存在しなくなる区間（確定の年から。古い順。重ならない）。 */
  readonly lost: readonly TimeInterval[];
  /**
   * 存在しなくなった後、下位領域が戻ってまた現れる年（古い順）。戻らない区間の分は入らない。
   * 編集の前から存在しない年を挟むと、区間の終わりより新しい年になる。
   */
  readonly returns: readonly TimePoint[];
  /**
   * 確定の後、どの年にも存在しなくなるもの（{@link NOWHERE_RECORD}）。どこかの年に存在するなら
   * 無い。
   */
  readonly nowhere?: NowhereRecord;
  /** 記録が無くなるとき（`Removed`）に、一緒に消える直轄領の記録の年（古い順）。無ければ省く。 */
  readonly droppedDirectDomainYears?: readonly TimeInterval[];
  /**
   * 確定の後、`returns` の最初の年より前のどの年にも存在しないとき、その年。
   * また現れるのではなく、その年から始まる。`asLeaf` は、形を持つ末端地物として現れるか。
   */
  readonly startsLater?: { readonly at: TimePoint; readonly asLeaf: boolean };
}

/** どの年にも存在しなくなる上位領域の記録の行く末。 */
export const NOWHERE_RECORD = {
  /** 記録も一緒に無くなる。 */
  Removed: 'removed',
  /** 消すとほかの地物に影響するので、記録は残る（`dropVacatedAggregates`）。 */
  Kept: 'kept',
} as const;
export type NowhereRecord = (typeof NOWHERE_RECORD)[keyof typeof NOWHERE_RECORD];

/**
 * 確定の前 `before` と、確定の後の見込み `predicted` の間で、地物 `ids` が存在しなくなる計画。
 * どの予告もここを通る。`drop` は、共通の後始末（`settleVacatedAggregates`）の前に当てる、
 * 確定ごとの後始末。消した地物を指す所属の整理は、結果に影響せず時間もかかるので行わない。
 */
export function emptiedPlansBetween(
  before: readonly FeatureHistory[],
  predicted: readonly FeatureHistory[],
  ids: Iterable<FeatureId>,
  at: TimePoint,
  calendar: Calendar,
  options: {
    readonly index?: ExistenceIndex;
    readonly drop?: (histories: readonly FeatureHistory[]) => readonly FeatureHistory[];
  } = {},
): readonly EmptiedParentPlan[] {
  const index = options.index ?? existenceIndexOf(before, calendar);
  const after = existenceIndexOf(predicted, calendar);
  const changes = existenceDiff(index, after, ids);
  const plans = emptiedPlansOfChanges(changes, at, calendar).map((plan): EmptiedParentPlan => {
    const start = existenceIntervals(after, plan.featureId)[0]?.start;
    if (start === undefined || compare(start, plan.lost[0]!.start, calendar) <= 0) return plan;
    const asLeaf = featureRecordAtIn(predicted, plan.featureId, start, calendar)?.kind === FEATURE_KIND.Leaf;
    return { ...plan, startsLater: { at: start, asLeaf } };
  });
  if (!changes.some((change) => change.whole)) return plans;
  const settled = dropVacatedRecords(before, options.drop?.(predicted) ?? predicted, calendar);
  const gone = new Map(aggregatesGoneBetween(before, settled, null, calendar).map((c) => [c.featureId, c]));
  return plans.map((plan) => {
    const record = gone.get(plan.featureId);
    if (record === undefined) return plan;
    if (!record.whole) return { ...plan, nowhere: NOWHERE_RECORD.Kept };
    const { droppedDirectDomainYears } = record;
    return {
      ...plan,
      nowhere: NOWHERE_RECORD.Removed,
      ...(droppedDirectDomainYears.length === 0 ? {} : { droppedDirectDomainYears }),
    };
  });
}

/**
 * 存在する期間の差 `changes`（`existenceDiff`）を、地物ごとの計画に直す。
 * `at` から存在しなくなるものは `emptiedAtStart`。また現れる年は、その区間より後で、次の区間より
 * 前に存在し始めるものだけを入れる。
 */
export function emptiedPlansOfChanges(
  changes: readonly ExistenceChange[],
  at: TimePoint,
  calendar: Calendar,
): readonly EmptiedParentPlan[] {
  return changes.flatMap(({ featureId, lost }) => {
    const first = lost[0];
    if (first === undefined) return [];
    const returns = lost.flatMap(({ returnsAt }, i) => {
      const next = lost[i + 1];
      return returnsAt !== null && (next === undefined || compare(returnsAt, next.interval.start, calendar) < 0)
        ? [returnsAt]
        : [];
    });
    return [
      {
        featureId,
        emptiedAtStart: compare(first.interval.start, at, calendar) === 0,
        lost: lost.map((l) => l.interval),
        returns,
      },
    ];
  });
}

/**
 * 形を無くす確定の予告。地物 `featureId` が `at` から存在しなくなると、下位領域を全て失って
 * 存在しなくなる上位領域（その上も）の計画。`afterOf` は、確定（`applyEditProposal`）を当てた
 * 後の記録を返す。
 *
 * 調べるのは、存在しなくなる区間に `featureId` が指していた上位領域と、どこかの年にその
 * 上位領域である地物（下から順）。`featureId` 自身は、下位領域を失って消えるのではないので
 * 入れない。上位領域を指していなければ、確定を当てずに空を返す。
 */
export function emptiedPlansAfterVanish(
  before: readonly FeatureHistory[],
  afterOf: () => readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  index: ExistenceIndex = existenceIndexOf(before, calendar),
): readonly EmptiedParentPlan[] {
  const window = recordWindowAt(before, featureId, at, calendar);
  if (window === undefined) return [];
  const left = parentsWithin(before, featureId, [window], calendar);
  if (left.length === 0) return [];
  const watched = [...withAncestors(index, left)].filter((id) => id !== featureId);
  return emptiedPlansBetween(before, afterOf(), watched, at, calendar, { index });
}

/**
 * 所属変更の予告。`at` に所属を変えると、下位領域を全て失って存在しなくなる上位領域（その
 * 上も）の計画。確定の引き継ぎの計画 `carryPlans` のとおりに、移す地物の所属だけを
 * `destination` に差し替えた記録を作り、存在する期間を比べる。
 *
 * 調べるのは、移す地物が確定の年に指していた上位領域と、どこかの年にその上位領域である
 * 地物（下から順）。引き継ぎは所属の変わる記録で止まるので、ほかの上位領域は関係しない。
 * 新しく存在するようになる上位領域は、`ui/reparent/outcome-preview.ts` が言う。
 */
export function planEmptiedParents(
  histories: readonly FeatureHistory[],
  carryPlans: readonly ParentCarryPlan[],
  destination: CarryDestination,
  at: TimePoint,
  calendar: Calendar,
): readonly EmptiedParentPlan[] {
  const left = carryPlans.flatMap((plan) => (plan.oldParentId === undefined ? [] : [plan.oldParentId]));
  if (left.length === 0) return [];
  const moved = recordsWithMovedParents(histories, carryPlans, existingDestinationOf(destination), at, calendar);
  if (moved === histories) return [];
  const index = existenceIndexOf(histories, calendar);
  return emptiedPlansBetween(histories, moved, withAncestors(index, left), at, calendar, { index });
}

/**
 * 引き継ぎの計画 `plans` で新しい所属を書き込む記録（確定の年から、引き継ぎが止まる年の手前まで）の
 * 所属だけを、`newParentId` に差し替えた記録。確定の年に存在しない地物には書かない。変わらなければ
 * `histories` をそのまま返す。
 */
export function recordsWithMovedParents(
  histories: readonly FeatureHistory[],
  plans: readonly ParentCarryPlan[],
  newParentId: FeatureId | undefined,
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const plan of plans) {
    if (plan.window.length === 0) continue;
    const index = out.findIndex((h) => h.featureId === plan.targetId);
    const history = index >= 0 ? out[index] : undefined;
    if (history === undefined) continue;
    const range: TimeInterval = { start: at, end: plan.stopsAt };
    // 確定の年の分割点は、ユーザーが所属を変えた年の記録。止まる年の分割点は、引き継ぎを止めるためのもの。
    const fromAt = splitSeriesAt(history.series, plan.targetId, at, calendar, 'userEdit');
    const series = plan.stopsAt === null ? fromAt : splitSeriesAt(fromAt, plan.targetId, plan.stopsAt, calendar, 'affiliationRewritten');
    let changed = false;
    const entries = series.entries.map((entry) => {
      if (!insideAny(entry.start, [range], calendar)) return entry;
      const features = entry.anchor.snapshot.features.map((f) =>
        isAreaFeature(f) && f.id === plan.targetId && f.parentId !== newParentId ? withChosenParentId(f, newParentId) : f,
      );
      if (features.every((f, k) => f === entry.anchor.snapshot.features[k])) return entry;
      changed = true;
      return withEntrySnapshot(entry, createAnchorSnapshot(features, entry.anchor.snapshot.vertices));
    });
    if (!changed) continue;
    const updated: FeatureHistory = { featureId: plan.targetId, series: { entries } };
    out = out.map((h, i) => (i === index ? updated : h));
  }
  return out;
}

/**
 * 地物 `featureId` が区間 `lost` で存在しなくなるときに、連動して存在しなくなる上位領域とその区間を
 * 返す。`lost` の中で `featureId` が指していた上位領域と、それより上のすべてを調べる。対象は、
 * 編集前には下位領域があり、この編集で無くなる年だけ。`histories` は編集前の記録。
 */
export function planIntervalEmptiedParents(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  lost: readonly TimeInterval[],
  calendar: Calendar,
): readonly EmptiedParentCut[] {
  if (lost.length === 0) return [];
  const roots = parentsWithin(histories, featureId, lost, calendar);
  if (roots.length === 0) return [];
  const index = existenceIndexOf(histories, calendar);
  // 調べる地物。`roots` と、どこかの年にその上位領域である地物（下から順）。
  const watched = [...withAncestors(index, roots)];
  const pointing = new Map(watched.map((id) => [id, existingChildIntervals(index, id)]));
  // 上位領域の記録が途切れている年は、もう存在しないので数えない。形を持つ末端地物の記録も
  // 切らない。下位領域を持つ末端地物は壊れた記録だが、切ると形ごと消える。
  const candidateOf = new Map(watched.map((id) => [
    id,
    intersectIntervals(
      mergeIntervals(pointing.get(id)!.map((p) => p.interval), calendar), aggregateRecordIntervals(index, id), calendar,
    ),
  ]));

  // 一緒に存在しなくなる上位領域は、その間は下位領域に数えないので、変わらなくなるまで繰り返す。
  // 区間は広がるだけなので、必ず止まる。上限は念のため。
  const lostOf = new Map<FeatureId, readonly TimeInterval[]>(watched.map((id) => [id, []]));
  for (let round = 0; round <= watched.length; round += 1) {
    let changed = false;
    for (const id of watched) {
      const kept = pointing.get(id)!.flatMap((p) => {
        let pieces: readonly TimeInterval[] = [p.interval];
        if (p.childId === featureId) pieces = subtractIntervals(pieces, lost, calendar);
        const childLost = lostOf.get(p.childId);
        if (childLost !== undefined) pieces = subtractIntervals(pieces, childLost, calendar);
        return pieces;
      });
      const gone = subtractIntervals(candidateOf.get(id)!, mergeIntervals(kept, calendar), calendar);
      if (subtractIntervals(gone, lostOf.get(id)!, calendar).length === 0) continue;
      lostOf.set(id, gone);
      changed = true;
    }
    if (!changed) break;
  }

  return watched.flatMap((id) => {
    const gone = lostOf.get(id)!;
    return gone.length === 0 ? [] : [{ featureId: id, lost: gone }];
  });
}

/**
 * `at` に `featureId` を載せている記録の、`at` から終わりまでの区間。無ければ undefined。
 * 確定が書き換える範囲なので、その年に存在するかは問わない。
 */
export function recordWindowAt(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): TimeInterval | undefined {
  const found = findHistoryIn(histories, featureId);
  if (found === undefined) return undefined;
  const { entries } = found.history.series;
  const r = resolveAt(found.history.series, at, calendar);
  if (r.kind !== 'present' || !r.entry.anchor.snapshot.features.some((f) => f.id === featureId)) return undefined;
  return { start: at, end: effectiveEnd(entries, entries.indexOf(r.entry), calendar) };
}

/** `featureId` が、`intervals` と重なる記録で指していた上位領域（見つけた順。重複なし）。 */
export function parentsWithin(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureId[] {
  const out = new Set<FeatureId>();
  for (const h of histories) {
    h.series.entries.forEach((entry, i) => {
      const self = entry.anchor.snapshot.features.find((f) => f.id === featureId);
      if (self?.parentId === undefined || self.parentId === featureId || out.has(self.parentId)) return;
      const record: TimeInterval = { start: entry.start, end: effectiveEnd(h.series.entries, i, calendar) };
      if (intersectIntervals([record], intervals, calendar).length > 0) out.add(self.parentId);
    });
  }
  return [...out];
}
