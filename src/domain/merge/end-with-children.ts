// 下位領域ごと終わる予定の主体（`hierarchy/existence.ts` の決まり 6）を、その終わりより古い年に合体（結合）するとき、下位領域も
// 予定どおり終わらせる計画（B730）。確定と結合のダイアログが同じ計画を使う。純粋。
//
// 州には終わりを書かず、結果地物の終わりに下位領域ごと終わる印を付ける。所属の付け替えは州の歴史の錨を終わりの年で割るが、
// 後ろ側は「終わった後の記録」と読まれて州が戻るので、`affiliation/ended-records.ts` の `keepEndedRecords` が前の錨へ
// つなぎ直す。終わりの年以後に始まっていた歴史の錨は、主体を指したまま残す。
//
// 結果地物の終わりは 1 つなので、次の形は表せない（計画は undefined）。
// - 結果地物が、印のある主体の終わりの年に終わらない。
// - 終わりの年まで続く直轄領の土地が 2 つ以上あり、その全部が同じ年まで一緒に終わったままではない（合わせた 1 つの直轄領では、
//   一部だけを残したり戻したりできない）。
// - 印のある主体の下位領域に、ほかの主体が入っている。

import type { CarryAcrossAbsence } from '../affiliation/parent-carry';
import { endsBefore, intersectIntervals, type TimeInterval } from '../affiliation/series-intervals';
import { effectiveEnd, setEndWithChildren, withEntryEnd } from '../anchor-series';
import { isDirectDomainLeaf, FEATURE_KIND } from '../feature';
import {
  endingChildrenIntervals, existenceIndexOf, existenceIntervals, hasEndWithChildren, withoutEndingChildren,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { mergeAggregateResultEndAt, type MergeLaterPlan } from './later-anchors';
import { directDomainTargetRuns } from './result-direct-domain';

/** 主体と一緒に終わる下位領域 1 つ。 */
export interface EndingChild {
  readonly featureId: FeatureId;
  /** 一緒に終わる主体。 */
  readonly fromId: FeatureId;
  /** 終わりの年から、一緒に終わったままの記録が続く間。 */
  readonly ended: TimeInterval;
}

export interface MergeEndWithChildren {
  /** 結果地物の終わり。 */
  readonly at: TimePoint;
  /** 主体の並び。 */
  readonly children: readonly EndingChild[];
  /** 結果地物の直轄領が、一緒に終わったままの間（終わりの年まで続く直轄領が無ければ undefined）。 */
  readonly directDomain: TimeInterval | undefined;
}

/**
 * 主体の下位領域を予定どおり終わらせる計画（先頭の注記）。選んでも結果が変わらないか、表せなければ undefined。`histories` と
 * `later` は {@link mergeAggregateResultEndAt} と同じもの。
 */
export function planMergeEndWithChildren(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  later: MergeLaterPlan,
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): MergeEndWithChildren | undefined {
  if (!hasEndWithChildren(histories)) return undefined;
  const index = existenceIndexOf(histories, calendar);
  const kept = existenceIndexOf(withoutEndingChildren(histories), calendar);
  const same = (a: TimePoint | null, b: TimePoint | null): boolean => !endsBefore(a, b, calendar) && !endsBefore(b, a, calendar);
  const end = mergeAggregateResultEndAt(histories, targetIds, later, at, calendar, carryAcrossAbsence);

  const children: EndingChild[] = [];
  // 結果地物の終わりの直前まで続く、直轄領になる土地ごとの、一緒に終わったままの間（続かなければ null）。
  const lands: (TimeInterval | null)[] = [];
  for (const { featureId: fromId, gone } of later.fates) {
    if (gone.end === null) continue;
    const goneEnd = gone.end;
    const ending = endingChildrenIntervals(index, fromId).find(({ start }) => compare(start, goneEnd, calendar) === 0);
    const atResultEnd = same(goneEnd, end);
    if (atResultEnd && (index.spansOf.get(fromId) ?? []).some((s) => s.kind === FEATURE_KIND.Leaf && same(s.interval.end, goneEnd))) lands.push(null);
    for (const { childId, span } of index.pointingAt.get(fromId) ?? []) {
      const { interval } = span;
      if (compare(interval.start, goneEnd, calendar) >= 0 || endsBefore(interval.end, goneEnd, calendar)) continue;
      const [ended] = ending === undefined ? [] : intersectIntervals([interval], [ending], calendar);
      if (atResultEnd && span.directDomainOf === fromId) lands.push(ended ?? null);
      if (ended === undefined || intersectIntervals([ended], existenceIntervals(kept, childId), calendar).length === 0) continue;
      if (!atResultEnd || targetIds.includes(childId)) return undefined;
      children.push({ featureId: childId, fromId, ended });
    }
  }
  if (end === null || children.length === 0) return undefined;
  for (const { run } of directDomainTargetRuns(histories, later.carryPlans, at, calendar)) if (same(run.end, end)) lands.push(null);
  const [first] = lands;
  if (lands.length > 1 && !lands.every((land) => land !== null && first != null && same(land.end, first.end))) return undefined;
  return { at: end, children, directDomain: first ?? undefined };
}

/**
 * 確定した記録の結果地物 `resultId` の終わりに、下位領域ごと終わる印を付ける。この確定が新しく作った直轄領は、結果地物の
 * 終わりの年で終わる形なので、一緒に終わったままの間まで続ける（続けないと、結果地物の終わりを外しても直轄領の土地が戻らない）。
 */
export function markResultEndsWithChildren(
  histories: readonly FeatureHistory[],
  resultId: FeatureId,
  { at, directDomain }: MergeEndWithChildren,
  calendar: Calendar,
): readonly FeatureHistory[] {
  return histories.map((h) => {
    if (h.featureId === resultId) return { ...h, series: setEndWithChildren(h.series, at, true, calendar) };
    if (directDomain === undefined) return h;
    const { entries } = h.series;
    const last = entries.findIndex((e, i) => {
      const end = effectiveEnd(entries, i, calendar);
      return end !== null && compare(end, at, calendar) === 0 &&
        e.anchor.snapshot.features.some((f) => f.id === h.featureId && isDirectDomainLeaf(f) && f.parentId === resultId);
    });
    if (last < 0) return h;
    return { ...h, series: { entries: entries.map((e, i) => (i === last ? withEntryEnd(e, directDomain.end) : e)) } };
  });
}
