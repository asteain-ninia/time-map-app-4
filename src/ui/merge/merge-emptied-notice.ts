// UI layer (merge): **結合のダイアログが出す、存在しなくなる上位領域の予告**。所属変更の板と同じ文を出す
// （「下位領域をすべて失うため、この年から存在しなくなります」と、後の年に存在しなくなる・再び存在する年の文）。
//
// 数え方は確定と同じ。確定と同じ 1 本で主体の記録を動かした後の、存在の差から数える（`planMergeEmptiedParents`。
// 教訓 5.26 / 5.29）。ここは文にするだけ。純粋。

import { featureDisplayName, type Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import { planMergeEmptiedParents } from '../../domain/merge/moved-records';
import { mergeEndingTargets } from '../../domain/merge/proposal';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { emptiedParentLines } from '../reparent/carry-notice';
import { REPARENT_STRINGS, REPARENT_TEXT } from '../reparent/strings';
import { formatThisTime } from '../timeline/time-display';

/**
 * `at` に `targetIds` を結び、結果の地物を `gainingParentId`（`mergeGainingParentId` で決定から求めたもの）の
 * 下に置くときの予告の文（無ければ空）。1. 下位領域を全て失って `at` の年から存在しなくなる上位領域、2. 後の年に
 * 存在しなくなる・再び存在する年（確定の年に存在しなくなるものが無くても、後の年にだけ存在しなくなる上位領域が
 * あれば言う。B242）。`features` は結ぶの提案に渡すのと同じ、`at` の年の地物（`live-lookup.ts` の `featuresAt`）。
 */
export function mergeEmptiedNotice(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  gainingParentId: FeatureId | undefined,
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  if (targetIds.length === 0) return [];
  const endingIds = mergeEndingTargets(features, targetIds);
  const plans = planMergeEmptiedParents(histories, { targetIds, endingIds, gainingId: gainingParentId }, at, calendar);
  const losing = plans
    .filter((plan) => plan.emptiedAtStart)
    .flatMap((plan) => features.filter((f) => f.id === plan.featureId).map(featureDisplayName));
  return [
    ...(losing.length === 0
      ? []
      : [REPARENT_STRINGS.previewAutoRemoved(losing.join(REPARENT_TEXT.nameSeparator), formatThisTime(at))]),
    ...emptiedParentLines(histories, plans, features, at, calendar),
  ];
}
