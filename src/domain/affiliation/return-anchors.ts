// 新しく作る系列が、上位領域と一緒に終わったままになる間をまたぐときの、戻る年の決め方。新しい系列には自分の歴史の錨が
// 1 本しかないので、そのままでは元の地物が自分の歴史の錨で戻る年に現れず、その年の土地が無くなる
// （`hierarchy/existence.ts` の決まり 6）。終わりは書かない。上位領域の終わりを消せば、終わらずに続いていた記録に戻る。純粋。

import type { AnchorSeries } from '../anchor-series';
import { endedWithParentIntervals, endingChildrenIntervals, existenceIndexOf, existenceIntervals, hasEndWithChildren } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { boundariesOf, insideAny, intersectIntervals, splitSeriesAtTimes, type TimeInterval } from './series-intervals';

/** 新しい系列の元の地物が、一緒に終わったままの間に戻る年。 */
export interface SourceReturns {
  /** 新しい系列が戻る年（一緒に終わったままの区間ごとに 1 つ。戻らなければ無い）。 */
  readonly times: readonly TimePoint[];
  /** 数える元の地物が変わりうる年（{@link counts}）。 */
  readonly changes: readonly TimePoint[];
  /** 新しい系列が、一緒に終わってからまだ戻っていない区間。 */
  readonly waits: readonly TimeInterval[];
  /** `t` に、新しい系列がまだ戻っていないか。 */
  readonly awaiting: (t: TimePoint) => boolean;
  /** 元の地物 `id` の土地を、`t` の新しい系列の土地に数えるか（一緒に終わったままの間は、存在する年だけ）。 */
  readonly counts: (id: FeatureId, t: TimePoint) => boolean;
}

/**
 * `at` に `parentId` の下へ新しく作る系列が、`parentId` と一緒に終わったままになる区間での、元の地物 `sourceIds` の戻り。
 * `histories` は **確定の前の** 記録。一緒に終わらなければ undefined。
 *
 * 戻るのは、元の地物のどれかが最初に存在する年。`until` が `'all'` なら、元の地物に終わったままのものが無くなった年
 * （元の地物をそのまま下位領域に持つ新しい上位領域。先に戻すと、まだ終わったままの下位領域まで一緒に戻り、無かった土地が
 * 現れる。それまでは、先に戻った地物が最上位にある）。
 */
export function sourceReturnsUnder(
  histories: readonly FeatureHistory[],
  parentId: FeatureId | undefined,
  sourceIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
  until: 'first' | 'all' = 'first',
): SourceReturns | undefined {
  if (parentId === undefined || !hasEndWithChildren(histories)) return undefined;
  const index = existenceIndexOf(histories, calendar);
  const ended = endingChildrenIntervals(index, parentId).filter(({ start }) => compare(start, at, calendar) > 0);
  if (ended.length === 0) return undefined;

  const presentOf = new Map(sourceIds.map((id) => [id, intersectIntervals(ended, existenceIntervals(index, id), calendar)] as const));
  const present = [...presentOf.values()].flat().sort((a, b) => compare(a.start, b.start, calendar));
  const waiting = until === 'first' ? [] : sourceIds.flatMap((id) => endedWithParentIntervals(index, id));
  const firsts = ended.map((interval) => ({
    interval,
    back: present.find((iv) => insideAny(iv.start, [interval], calendar) && !insideAny(iv.start, waiting, calendar))?.start,
  }));
  const waits = firsts.map(({ interval, back }) => ({ start: interval.start, end: back ?? interval.end }));
  return {
    times: firsts.flatMap(({ back }) => back ?? []),
    changes: boundariesOf([...present, ...ended]),
    waits,
    awaiting: (t) => insideAny(t, waits, calendar),
    counts: (id, t) => !insideAny(t, ended, calendar) || insideAny(t, presentOf.get(id) ?? [], calendar),
  };
}

/** 新しく作った地物 `featureId` の系列に、戻る年（{@link SourceReturns.times}）の歴史の錨を持たせる。 */
export function withReturnAnchors(
  series: AnchorSeries, featureId: FeatureId, returns: SourceReturns | undefined, calendar: Calendar,
): AnchorSeries {
  return returns === undefined ? series : splitSeriesAtTimes(series, featureId, returns.times, calendar);
}
