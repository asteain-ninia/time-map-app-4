// 上位領域の存続期間の編集で、下位領域が最上位になる年を算出する処理（B761。要件定義書 §4.7 原則 13）。歴史の錨の
// 削除や開始年・終了年の保存前の確認では、確定時と同じドライランの前後の記録を渡して使用する。純粋関数。

import {
  directDomainReading, endedWithParentDiff, existenceIndexOf, existenceIntervals, existingChildIntervals, type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, isWithin } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { intersectIntervals, mergeIntervals, subtractIntervals, type TimeInterval } from './series-intervals';

/** 最上位になる下位領域 1 件と、その区間（古い順）。 */
export interface ChildLeftTopLevel {
  readonly featureId: FeatureId;
  readonly intervals: readonly TimeInterval[];
}

/**
 * 確定前の記録 `before` では `parentId` の下位領域として存在し、確定後の記録 `after` では最上位の地物として存在する
 * 年を、下位領域ごとに返す（最初の年が古い順）。確定前に上位領域と一緒に終わったままだった年に、最上位の地物として
 * 存在するようになる年も数える。直轄領は、名前も存在も上位領域から導かれるため数えない（原則 13）。
 */
export function childrenLeftTopLevel(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  parentId: FeatureId,
  calendar: Calendar,
): readonly ChildLeftTopLevel[] {
  const was = existenceIndexOf(before, calendar);
  const now = existenceIndexOf(after, calendar);
  const returned = new Map(endedWithParentDiff(before, after, calendar).map((c) => [c.featureId, c.returned]));
  // 上位領域の居る年が減らず、終わったままだった下位領域も戻らなければ、最上位になるものは無い。
  const gone = subtractIntervals(existenceIntervals(was, parentId), existenceIntervals(now, parentId), calendar);
  if (gone.length === 0 && returned.size === 0) return [];
  const under = new Map<FeatureId, TimeInterval[]>();
  for (const { childId, span } of was.pointingAt.get(parentId) ?? []) {
    if (span.directDomainOf === undefined) under.set(childId, [...(under.get(childId) ?? []), span.interval]);
  }
  return [...under]
    .flatMap(([featureId, recorded]): ChildLeftTopLevel[] => {
      const left = mergeIntervals(
        [...intersectIntervals(existenceIntervals(was, featureId), gone, calendar), ...(returned.get(featureId) ?? [])], calendar,
      );
      const present = intersectIntervals(mergeIntervals(recorded, calendar), existenceIntervals(now, featureId), calendar);
      const candidates = intersectIntervals(present, left, calendar);
      const intervals = subtractIntervals(candidates, yearsWithParent(now, featureId), calendar);
      return intervals.length === 0 ? [] : [{ featureId, intervals }];
    })
    .sort((a, b) => compare(a.intervals[0]!.start, b.intervals[0]!.start, calendar));
}

/** 上位領域と一緒に終わる地物 1 件。 */
export interface EndedWithParent {
  readonly featureId: FeatureId;
  readonly at: TimePoint;
  /** 再び存在する年（戻らなければ null）。 */
  readonly returnsAt: TimePoint | null;
  readonly directDomain: boolean;
}

/**
 * 下位領域を残して終わらせた記録 `apart` と、下位領域も一緒に終わらせた記録 `together` を比べて、一緒に終わる地物を返す
 * （終わる年の古い順。下位領域の下位領域と直轄領も入る）。1 件も無ければ、どちらを選んでも同じになる。
 */
export function endedTogether(
  apart: readonly FeatureHistory[],
  together: readonly FeatureHistory[],
  calendar: Calendar,
): readonly EndedWithParent[] {
  const [was, now] = [existenceIndexOf(apart, calendar), existenceIndexOf(together, calendar)];
  return endedWithParentDiff(apart, together, calendar)
    .flatMap(({ featureId, ended }): EndedWithParent[] => {
      const first = intersectIntervals(ended, existenceIntervals(was, featureId), calendar)[0];
      if (first === undefined) return [];
      const back = existenceIntervals(now, featureId).find((iv) => compare(iv.start, first.start, calendar) > 0);
      const directDomain = (was.spansOf.get(featureId) ?? []).some(({ interval, directDomainOf }) =>
        directDomainOf !== undefined && isWithin(first.start, interval.start, interval.end, calendar));
      return [{ featureId, at: first.start, returnsAt: back?.start ?? null, directDomain }];
    })
    .sort((a, b) => compare(a.at, b.at, calendar));
}

/** 確定後の記録 `after` で新しく、上位領域が終わった後に最上位の地物として残る直轄領と、その最初の年・直轄領に戻る年。 */
export function directDomainsLeftTopLevel(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): readonly Pick<EndedWithParent, 'featureId' | 'at' | 'returnsAt'>[] {
  const [was, now] = [existenceIndexOf(before, calendar), existenceIndexOf(after, calendar)];
  return [...now.spansOf].flatMap(([featureId, spans]) => {
    if (!spans.some((s) => s.directDomainOf !== undefined)) return [];
    const { attached, released } = directDomainReading(now, featureId);
    const first = subtractIntervals(released, directDomainReading(was, featureId).released, calendar)[0];
    if (first === undefined) return [];
    const back = attached.find((iv) => compare(iv.start, first.start, calendar) > 0);
    return [{ featureId, at: first.start, returnsAt: back?.start ?? null }];
  });
}

/** 地物 `featureId` が、存在する上位領域の下に居る年。 */
function yearsWithParent(index: ExistenceIndex, featureId: FeatureId): readonly TimeInterval[] {
  const { calendar } = index;
  const parents = new Set((index.spansOf.get(featureId) ?? []).flatMap(({ parentId }) => (parentId === undefined ? [] : [parentId])));
  return mergeIntervals(
    [...parents].flatMap((parentId) =>
      intersectIntervals(
        existingChildIntervals(index, parentId).flatMap(({ childId, interval }) => (childId === featureId ? [interval] : [])),
        existenceIntervals(index, parentId),
        calendar,
      )),
    calendar,
  );
}
