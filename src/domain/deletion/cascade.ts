// U31 deletion — 全部の年からの削除で、対象のほかに居なくなる集約地物を、**確定の結果**から数える（B293）。
//
// 確定（`bundle.ts` の `deleteFeatureFromHistories`）は、歴史の錨ごとの掃除の後に、一部の年の記録からだけ外れた
// 集約地物の上位領域の後始末（`settlePartlyVanished`）と、どの年にも居ない上位領域への参照の掃除を通す。消す前の
// 影響の一覧が歴史の錨ごとの掃除の結果だけを読んでいた間は、後始末で一緒に居なくなる「上位領域の上位領域」を言わな
// かった。そこで、一覧は確定と同じ結果の記録を受け取り、削除の前後の存在の差（`existenceDiff`。所属変更・合体・
// 存続期間の編集の予告と同じ 1 本）から数える。数え方をここに写さないので、確定の段が増えても一覧は付いて行く。
//
// 一部の年だけ居なくなる集約地物は、居続ける年が、居なくなる年より古い側・新しい側のどちらにあるかも同じ差から
// 読む（B484。確認の文が「それより前の年の記録は残ります」と決め打ちで言い、新しい年だけ残る場面で事実と違った）。
//
// 文言は持たない（UI 側の責務）。返すのは ID と、居続ける年の側だけ。純粋。

import { FEATURE_KIND } from '../feature';
import { existenceDiff, existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';

/** 一部の年だけ居なくなる集約地物が居続ける年は、居なくなる年から見てどちらの側にあるか。 */
export const REMAINING_SIDE = {
  /** 居なくなる年のどれよりも古い年にだけ居続ける。 */
  Older: 'older',
  /** 居なくなる年のどれよりも新しい年にだけ居続ける。 */
  Newer: 'newer',
  /** 古い年と新しい年の両方に、または居なくなる年どうしの間に居続ける。 */
  Both: 'both',
} as const;
export type RemainingSide = (typeof REMAINING_SIDE)[keyof typeof REMAINING_SIDE];

/** 一部の年だけ居なくなる集約地物 1 件。 */
export interface PartlyRemovedAggregate {
  readonly featureId: FeatureId;
  readonly remains: RemainingSide;
}

/** 削除の対象のほかに居なくなる集約地物（確定の結果から数えたもの）。 */
export interface DeletionCascade {
  /** 下位領域を全部失って、**どの年にも**居なくなる集約地物（FR-35 / FR-41）。 */
  readonly autoRemovedIds: readonly FeatureId[];
  /** 下位領域を全部失う年にだけ居なくなり、**ほかの年には居続ける**集約地物。 */
  readonly partlyRemoved: readonly PartlyRemovedAggregate[];
}

/**
 * 削除の前の記録 `before` と、`targetId` を全部の年から削除した後の記録 `after`（確定が書くもの）を比べ、対象の
 * ほかに居なくなる集約地物を数える。見るのは、削除の前のどこかの記録で集約地物である地物（記録に出てくる順）。
 *
 * - どの年にも居なくなる: 削除の後の記録に 1 つも載っていないか、削除の後はどの年にも存在しない。
 * - 一部の年だけ居なくなる: 削除の前は存在して後は存在しない年があり、ほかの年には存在し続ける。存在し続ける年の
 *   側（{@link RemainingSide}）は、削除の後に存在する区間と、存在しなくなる区間の並びから読む。
 *
 * 削除の前から存在しない年（下位領域の居ない年の記録）は、削除で居なくなったと数えない。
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
  if (aggregateIds.size === 0) return { autoRemovedIds: [], partlyRemoved: [] };

  const recordedAfter = new Set<FeatureId>();
  for (const h of after) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (aggregateIds.has(f.id)) recordedAfter.add(f.id);
      }
    }
  }
  const afterIndex = existenceIndexOf(after, calendar);
  const changes = new Map(
    existenceDiff(existenceIndexOf(before, calendar), afterIndex, aggregateIds).map(
      (change) => [change.featureId, change] as const,
    ),
  );
  const autoRemovedIds: FeatureId[] = [];
  const partlyRemoved: PartlyRemovedAggregate[] = [];
  for (const id of aggregateIds) {
    const change = changes.get(id);
    if (!recordedAfter.has(id) || change?.whole === true) {
      autoRemovedIds.push(id);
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
  return { autoRemovedIds, partlyRemoved };
}
