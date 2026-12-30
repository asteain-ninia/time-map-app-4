// 下位領域ごと終わる予定の主体（`hierarchy/existence.ts` の決まり 6）を、その終わりより古い年に合体（結合）するとき、下位領域も
// 予定どおり終わらせる計画（B730）。確定と結合のダイアログが同じ計画を使う。純粋。
//
// 終わらせ方は主体ごとに 2 通りある。
// - **印**（{@link MergeEndWithChildren.marked}）: 結果地物が主体の終わりの年に終わるなら、結果地物の終わりに下位領域ごと終わる印を
//   付ける。下位領域には終わりを書かないので、結果地物の終わりを外せば下位領域も続く。所属の付け替えは州の歴史の錨を終わりの
//   年で割るが、後ろ側は「終わった後の記録」と読まれて州が戻るので、`affiliation/ended-records.ts` の `keepEndedRecords` が前の
//   錨へつなぎ直す。
// - **下位領域の終わり**（{@link MergeEndWithChildren.written}）: 結果地物の終わりでは表せないとき、下位領域のそれぞれに終わりを
//   書く。結果地物がその年に終わらない形と、終わりの年まで続く直轄領の土地が 2 つ以上あり、その全部が同じ年まで一緒に終わった
//   ままではない形（合わせた 1 つの直轄領では、一部だけを残したり戻したりできない）。その年に、連合と一緒に終わったままの
//   主体が入っている形も同じ（予定が違うのに、印ではその下位領域まで終わる）。
//
// どちらも、終わりの年以後に始まっていた歴史の錨は、主体を指したまま残す。印のある主体の下位領域に、ほかの主体が入って
// いれば、どう終わるかが決まっていないので計画は undefined。

import { cutOwnedSeries } from '../affiliation/direct-domain-records';
import type { CarryAcrossAbsence } from '../affiliation/parent-carry';
import { endsBefore, insideAny, intersectIntervals, type TimeInterval } from '../affiliation/series-intervals';
import { effectiveEnd, setEndWithChildren, withEntryEnd } from '../anchor-series';
import { isDirectDomainLeaf, FEATURE_KIND } from '../feature';
import {
  endedWithParentIntervals, endingChildrenIntervals, existenceIndexOf, existenceIntervals, hasEndWithChildren, withoutEndingChildren,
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
  /** 主体の直轄領か。 */
  readonly directDomain: boolean;
  /** 終わりの年から、一緒に終わったままの記録が続く間。 */
  readonly ended: TimeInterval;
}

/** 結果地物の終わりに付ける印（先頭の注記）。 */
export interface MergeEndMark {
  /** 結果地物の終わり。 */
  readonly at: TimePoint;
  readonly children: readonly EndingChild[];
  /** 結果地物の直轄領が、一緒に終わったままの間（終わりの年まで続く直轄領が無ければ undefined）。 */
  readonly directDomain: TimeInterval | undefined;
}

export interface MergeEndWithChildren {
  readonly marked: MergeEndMark | undefined;
  /** 自分の記録に終わりを書く下位領域。 */
  readonly written: readonly EndingChild[];
  /** 結果地物の終わり（null は終わり無し）。 */
  readonly resultEnd: TimePoint | null;
}

/**
 * 主体の下位領域を予定どおり終わらせる計画（先頭の注記）。選んでも結果が変わらなければ undefined。`histories` と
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
  const resultEnd = mergeAggregateResultEndAt(histories, targetIds, later, at, calendar, carryAcrossAbsence);

  // 結果地物の終わりの年に終わる下位領域と、それより古い年に終わる下位領域。
  const atResultEnd: EndingChild[] = [];
  const sooner: EndingChild[] = [];
  // 結果地物の終わりの直前まで続く、直轄領になる土地ごとの、一緒に終わったままの間（続かなければ null）。
  const lands: (TimeInterval | null)[] = [];
  let markable = true;
  for (const { featureId: fromId, gone } of later.fates) {
    // 連合が後で戻る主体は `gone.end` が戻る年になるので、結果地物の終わりの年で見る。
    if (resultEnd !== null && insideAny(resultEnd, endedWithParentIntervals(index, fromId), calendar)) markable = false;
    if (gone.end === null) continue;
    const goneEnd = gone.end;
    const ending = endingChildrenIntervals(index, fromId).find(({ start }) => compare(start, goneEnd, calendar) === 0);
    const withResult = same(goneEnd, resultEnd);
    if (withResult && (index.spansOf.get(fromId) ?? []).some((s) => s.kind === FEATURE_KIND.Leaf && same(s.interval.end, goneEnd))) lands.push(null);
    for (const { childId, span } of index.pointingAt.get(fromId) ?? []) {
      const { interval } = span;
      if (compare(interval.start, goneEnd, calendar) >= 0 || endsBefore(interval.end, goneEnd, calendar)) continue;
      const [ended] = ending === undefined ? [] : intersectIntervals([interval], [ending], calendar);
      const directDomain = span.directDomainOf === fromId;
      if (withResult && directDomain) lands.push(ended ?? null);
      if (ended === undefined || intersectIntervals([ended], existenceIntervals(kept, childId), calendar).length === 0) continue;
      if (targetIds.includes(childId)) return undefined;
      (withResult ? atResultEnd : sooner).push({ featureId: childId, fromId, directDomain, ended });
    }
  }
  if (atResultEnd.length + sooner.length === 0) return undefined;
  if (resultEnd === null || atResultEnd.length === 0) return { marked: undefined, written: sooner, resultEnd };
  for (const { run } of directDomainTargetRuns(histories, later.carryPlans, at, calendar)) if (same(run.end, resultEnd)) lands.push(null);
  const [first] = lands;
  if (lands.length > 1 && !lands.every((land) => land !== null && first != null && same(land.end, first.end))) markable = false;
  if (!markable) {
    return { marked: undefined, written: [...sooner, ...atResultEnd], resultEnd };
  }
  return { marked: { at: resultEnd, children: atResultEnd, directDomain: first ?? undefined }, written: sooner, resultEnd };
}

/**
 * 計画の下位領域の、一緒に終わったままの間の記録を切る。さらに下位領域を持つものの終わりには、下位領域ごと終わる印を付ける
 * （付けないと、その下の地物が最上位に残る）。
 */
export function endWrittenChildren(
  histories: readonly FeatureHistory[], { written }: MergeEndWithChildren, calendar: Calendar,
): readonly FeatureHistory[] {
  if (written.length === 0) return histories;
  const endedOf = new Map<FeatureId, TimeInterval[]>();
  for (const { featureId, ended } of written) endedOf.set(featureId, [...(endedOf.get(featureId) ?? []), ended]);
  return histories.flatMap((h) => {
    const ended = endedOf.get(h.featureId);
    if (ended === undefined) return [h];
    const cut = cutOwnedSeries(h.series, h.featureId, ended, calendar);
    if (cut === undefined) return [];
    const isAggregateBefore = (t: TimePoint): boolean => cut.entries.some((e, i) => {
      const end = effectiveEnd(cut.entries, i, calendar);
      return end !== null && compare(end, t, calendar) === 0 &&
        e.anchor.snapshot.features.some((f) => f.id === h.featureId && f.kind === FEATURE_KIND.Aggregate);
    });
    const series = ended.reduce(
      (s, { start }) => (isAggregateBefore(start) ? setEndWithChildren(s, start, true, calendar) : s), cut,
    );
    return [{ ...h, series }];
  });
}

/**
 * 確定した記録の結果地物 `resultId` の終わりに、下位領域ごと終わる印を付ける。この確定が新しく作った直轄領は、結果地物の
 * 終わりの年で終わる形なので、一緒に終わったままの間まで続ける（続けないと、結果地物の終わりを外しても直轄領の土地が戻らない）。
 */
export function markResultEndsWithChildren(
  histories: readonly FeatureHistory[],
  resultId: FeatureId,
  { at, directDomain }: MergeEndMark,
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
