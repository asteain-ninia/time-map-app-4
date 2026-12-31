// 全部の年からの削除で、ほかに存在しなくなる集約地物を求める。
//
// 削除の確定と同じ処理をした前後の記録で、存在する期間を比べる（`existenceDiff`）。
// 確定の手順をここに写さないので、手順が増えても結果がずれない。返すのは id と、存在し続ける
// 年がどちら側かだけで、文は画面の側が作る。

import type { TimeInterval } from '../affiliation/series-intervals';
import { directDomainYearsDroppedWith } from '../affiliation/vacated-aggregates';
import { FEATURE_KIND } from '../feature';
import { existenceDiff, existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';

/** 一部の年だけ存在しない集約地物が存在し続ける年は、存在しない年から見てどちらの側にあるか。 */
export const REMAINING_SIDE = {
  /** 存在しなくなる年のどれよりも古い年にだけ、存在し続ける。 */
  Older: 'older',
  /** 存在しなくなる年のどれよりも新しい年にだけ、存在し続ける。 */
  Newer: 'newer',
  /** 古い年と新しい年の両方か、存在しなくなる年どうしの間に、存在し続ける。 */
  Both: 'both',
} as const;
export type RemainingSide = (typeof REMAINING_SIDE)[keyof typeof REMAINING_SIDE];

/** 一部の年だけ存在しなくなる集約地物 1 つ。 */
export interface PartlyRemovedAggregate {
  readonly featureId: FeatureId;
  readonly remains: RemainingSide;
}

/** 削除の対象のほかに存在しなくなる集約地物。 */
export interface DeletionCascade {
  /** 下位領域を全て失い、どの年にも存在しなくなる集約地物。 */
  readonly autoRemovedIds: readonly FeatureId[];
  /** 上の集約地物 `featureId` の記録と一緒に消える、直轄領の記録の年（古い順）。消えるものだけ。 */
  readonly droppedDirectDomains: readonly { readonly featureId: FeatureId; readonly years: readonly TimeInterval[] }[];
  /** 一部の年だけ存在しなくなり、ほかの年には存在し続ける集約地物。 */
  readonly partlyRemoved: readonly PartlyRemovedAggregate[];
}

/**
 * `targetId` を削除する前後の記録 `before` と `after` を比べ、ほかに存在しなくなる集約地物を
 * 求める。調べるのは、削除の前のどこかの記録で集約地物であるもの。
 *
 * - どの年にも存在しなくなる: 削除の後の記録に無いか、あってもどの年にも存在しない。
 * - 一部の年だけ存在しなくなる: 存在し続ける年がどちら側か（{@link RemainingSide}）も返す。
 *
 * 削除の前から存在しない年は数えない。
 */
export function deletionCascadeBetween(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  targetId: FeatureId,
  calendar: Calendar,
): DeletionCascade {
  const aggregateIds = new Set<FeatureId>();
  for (const h of before) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (f.kind === FEATURE_KIND.Aggregate && f.id !== targetId) aggregateIds.add(f.id);
      }
    }
  }
  if (aggregateIds.size === 0) return { autoRemovedIds: [], droppedDirectDomains: [], partlyRemoved: [] };

  const recordedAfter = new Set<FeatureId>();
  for (const h of after) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (aggregateIds.has(f.id)) recordedAfter.add(f.id);
      }
    }
  }
  const beforeIndex = existenceIndexOf(before, calendar);
  const afterIndex = existenceIndexOf(after, calendar);
  const changes = new Map(
    existenceDiff(beforeIndex, afterIndex, aggregateIds).map((change) => [change.featureId, change] as const),
  );
  const autoRemovedIds: FeatureId[] = [];
  const droppedDirectDomains: { featureId: FeatureId; years: readonly TimeInterval[] }[] = [];
  const partlyRemoved: PartlyRemovedAggregate[] = [];
  for (const id of aggregateIds) {
    const change = changes.get(id);
    if (!recordedAfter.has(id) || change?.whole === true) {
      autoRemovedIds.push(id);
      // 削除の対象が直轄領なら、その記録は利用者が消したもので、一緒に消えるものではない。
      const years = recordedAfter.has(id) ? [] : directDomainYearsDroppedWith(beforeIndex, after, id, targetId);
      if (years.length > 0) droppedDirectDomains.push({ featureId: id, years });
      continue;
    }
    const firstLost = change?.lost[0]?.interval;
    const lastLost = change?.lost[change.lost.length - 1]?.interval;
    if (firstLost === undefined || lastLost === undefined) continue;
    // 存在する区間と存在しなくなる区間は、どちらも古い順で、互いに重ならない。
    const remaining = existenceIntervals(afterIndex, id);
    const lastEnd = remaining[remaining.length - 1]?.end ?? null;
    const firstStart = remaining[0]?.start;
    const olderOnly = lastEnd !== null && compare(lastEnd, firstLost.start, calendar) <= 0;
    const newerOnly =
      firstStart !== undefined && lastLost.end !== null && compare(firstStart, lastLost.end, calendar) >= 0;
    partlyRemoved.push({
      featureId: id,
      remains: olderOnly ? REMAINING_SIDE.Older : newerOnly ? REMAINING_SIDE.Newer : REMAINING_SIDE.Both,
    });
  }
  return { autoRemovedIds, droppedDirectDomains, partlyRemoved };
}
