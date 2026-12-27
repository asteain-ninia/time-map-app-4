// 上位領域の存続期間の編集で、下位領域が最上位になる年を算出する処理（B761。要件定義書 §4.7 原則 13）。歴史の錨の
// 削除や開始年・終了年の保存前の確認では、確定時と同じドライランの前後の記録を渡して使用する。純粋関数。

import { existenceIndexOf, existenceIntervals, existingChildIntervals, type ExistenceIndex } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';

import { intersectIntervals, mergeIntervals, subtractIntervals, type TimeInterval } from './series-intervals';

/** 最上位になる下位領域 1 件と、その区間（古い順）。 */
export interface ChildLeftTopLevel {
  readonly featureId: FeatureId;
  readonly intervals: readonly TimeInterval[];
}

/**
 * 確定前の記録 `before` では `parentId` の下位領域として存在し、確定後の記録 `after` では最上位の地物として存在する
 * 年を、下位領域ごとに返す（最初の年が古い順）。直轄領は、名前も存在も上位領域から導かれるため数えない（原則 13）。
 */
export function childrenLeftTopLevel(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  parentId: FeatureId,
  calendar: Calendar,
): readonly ChildLeftTopLevel[] {
  const was = existenceIndexOf(before, calendar);
  const now = existenceIndexOf(after, calendar);
  // 上位領域の居る年が減らなければ、下位領域の所属は外れない。
  const gone = subtractIntervals(existenceIntervals(was, parentId), existenceIntervals(now, parentId), calendar);
  if (gone.length === 0) return [];
  const under = new Map<FeatureId, TimeInterval[]>();
  for (const { childId, span } of was.pointingAt.get(parentId) ?? []) {
    if (span.directDomainOf === undefined) under.set(childId, [...(under.get(childId) ?? []), span.interval]);
  }
  return [...under]
    .flatMap(([featureId, recorded]): ChildLeftTopLevel[] => {
      const present = intersectIntervals(existenceIntervals(was, featureId), existenceIntervals(now, featureId), calendar);
      const candidates = intersectIntervals(intersectIntervals(mergeIntervals(recorded, calendar), present, calendar), gone, calendar);
      const intervals = subtractIntervals(candidates, yearsWithParent(now, featureId), calendar);
      return intervals.length === 0 ? [] : [{ featureId, intervals }];
    })
    .sort((a, b) => compare(a.intervals[0]!.start, b.intervals[0]!.start, calendar));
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
