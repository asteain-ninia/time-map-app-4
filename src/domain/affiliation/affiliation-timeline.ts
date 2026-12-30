// 所属変更の確定の後で、地物 1 つの所属が年ごとにどう移るかを、区間の列で組み立てる。文は画面の側が
// 作る。
//
// 確定の前後で変わった区間だけを並べても足りない。引き継ぎの止まる年に上位領域がまた現れる形では、
// その年からの所属が前後で同じなので、現れる年が出てこない。前から最上位だった地物では、
// 上位領域が存在しない間の「最上位」も前後で同じになる。
//
// 所属は、確定と同じ引き継ぎの計画（`planParentCarry`）から組み立てる。確定の年から引き継ぎの止まる
// 所までは新しい上位領域、その先は記録のとおり。上位領域が存在するかは `hierarchy/existence.ts` の
// 決まりで数え、新しい上位領域には、下位領域を得て存在し始める年を足す。自動で消える集約地物は、
// ここでは数えない。

import { effectiveEnd, resolveAt } from '../anchor-series';
import {
  aggregateRecordIntervals,
  countedAsChildIntervals,
  existenceIntervals,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { insideAny, intersectIntervals, mergeIntervals, type TimeInterval } from './series-intervals';

/** 年表の 1 区間。半開区間 [start, end) の間、値は変わらない。 */
export interface AffiliationSegment {
  readonly interval: TimeInterval;
  /** 上位領域の下位領域として数える区間か（`countedAsChildIntervals`）。 */
  readonly countedAsChild: boolean;
  /** 確定の後に、記録が指す所属。上位領域が存在しない年も、指したまま。 */
  readonly recordedAfterParentId: FeatureId | undefined;
  /** 確定の後の、読まれる所属。指す上位領域が存在しない年は最上位（undefined）。 */
  readonly afterParentId: FeatureId | undefined;
}

export interface AffiliationTimelineInput {
  readonly histories: readonly FeatureHistory[];
  /** `histories` の存在する区間の索引（画面が覚えたものを使い回す）。 */
  readonly index: ExistenceIndex;
  readonly targetId: FeatureId;
  /** 行き先の既にある上位領域。 */
  readonly destinationParentId: FeatureId;
  /** 確定の年。年表はこの年から先だけを返す。 */
  readonly at: TimePoint;
  /** 引き継ぎが止まる年。止まらなければ null。 */
  readonly stopsAt: TimePoint | null;
  /**
   * 新しい上位領域が下位領域を得ている区間（各計画の `window` と `countedAsChildIntervals` が
   * 重なる区間の和）。その上位領域が集約地物のとき、いつから存在し始めるかを求めるのに使う。
   */
  readonly gainingDuring: readonly TimeInterval[];
}

/**
 * `at` に `targetId` を `destinationParentId` の下へ移すときの、確定の年からの所属。値が同じ隣り
 * 合う区間はまとめる。地物が存在しない区間も返す。
 */
export function affiliationTimeline(
  input: AffiliationTimelineInput,
): readonly AffiliationSegment[] {
  const { histories, index, targetId, destinationParentId, at, stopsAt, gainingDuring } = input;
  const calendar: Calendar = index.calendar;
  const entries = histories.find((h) => h.featureId === targetId)?.series.entries ?? [];
  const presence = existenceIntervals(index, targetId);
  const counted = countedAsChildIntervals(index, targetId);

  // 新しい上位領域が、確定の後に存在する区間。元から存在する区間と、下位領域を得て存在し始める
  // 区間の和。
  const destinationExistsAfter = mergeIntervals(
    [
      ...existenceIntervals(index, destinationParentId),
      ...intersectIntervals(aggregateRecordIntervals(index, destinationParentId), gainingDuring, calendar),
    ],
    calendar,
  );
  const existsAfter = (parentId: FeatureId): readonly TimeInterval[] =>
    parentId === destinationParentId ? destinationExistsAfter : existenceIntervals(index, parentId);

  // 区間の境目: 確定の年、引き継ぎの止まる年、自分の記録の始まりと終わり、自分と関係する上位領域の
  // 存在する区間の端。
  const boundaries: TimePoint[] = [at];
  if (stopsAt !== null) boundaries.push(stopsAt);
  const addEnds = (intervals: readonly TimeInterval[]): void => {
    for (const iv of intervals) {
      boundaries.push(iv.start);
      if (iv.end !== null) boundaries.push(iv.end);
    }
  };
  addEnds(presence);
  addEnds(counted);
  addEnds(destinationExistsAfter);
  const parents = new Set<FeatureId>([destinationParentId]);
  entries.forEach((entry, i) => {
    boundaries.push(entry.start);
    const end = effectiveEnd(entries, i, calendar);
    if (end !== null) boundaries.push(end);
    const self = entry.anchor.snapshot.features.find((f) => f.id === targetId);
    if (self?.parentId !== undefined) parents.add(self.parentId);
  });
  for (const parentId of parents) addEnds(existenceIntervals(index, parentId));

  const starts = [...boundaries]
    .filter((t) => compare(t, at, calendar) >= 0)
    .sort((a, b) => compare(a, b, calendar))
    .filter((t, i, all) => i === 0 || compare(t, all[i - 1]!, calendar) !== 0);

  const segments: AffiliationSegment[] = [];
  starts.forEach((start, i) => {
    const end = starts[i + 1] ?? null;
    const resolved = resolveAt({ entries }, start, calendar);
    const recordedBefore =
      resolved.kind === 'present'
        ? resolved.entry.anchor.snapshot.features.find((f) => f.id === targetId)?.parentId
        : undefined;
    const carried = stopsAt === null || compare(start, stopsAt, calendar) < 0;
    const recordedAfter = carried ? destinationParentId : recordedBefore;
    const segment: AffiliationSegment = {
      interval: { start, end },
      countedAsChild: insideAny(start, counted, calendar),
      recordedAfterParentId: recordedAfter,
      afterParentId:
        recordedAfter !== undefined && insideAny(start, existsAfter(recordedAfter), calendar)
          ? recordedAfter
          : undefined,
    };
    const last = segments[segments.length - 1];
    if (
      last !== undefined &&
      last.interval.end !== null &&
      compare(last.interval.end, start, calendar) === 0 &&
      last.countedAsChild === segment.countedAsChild &&
      last.recordedAfterParentId === segment.recordedAfterParentId &&
      last.afterParentId === segment.afterParentId
    ) {
      segments[segments.length - 1] = { ...last, interval: { start: last.interval.start, end } };
    } else {
      segments.push(segment);
    }
  });
  return segments;
}

/**
 * 新しい上位領域が下位領域を得ている区間（{@link AffiliationTimelineInput.gainingDuring}）を、
 * 計画から求める。`windowOf` は、地物ごとの新しい所属が効く区間。
 */
export function gainingDuringOf(
  index: ExistenceIndex,
  windows: readonly { readonly targetId: FeatureId; readonly window: readonly TimeInterval[] }[],
): readonly TimeInterval[] {
  return mergeIntervals(
    windows.flatMap((w) =>
      intersectIntervals(w.window, countedAsChildIntervals(index, w.targetId), index.calendar),
    ),
    index.calendar,
  );
}
