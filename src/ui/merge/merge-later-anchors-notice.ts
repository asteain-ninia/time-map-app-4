// UI layer (merge): **結合のダイアログが出す、結合で消える地物の後の年の錨の一覧**（B218）。消える地物は
// 結合した年で終わるので、一緒に無くなる錨の年を確定の前に言う。
//
// 数え方は確定と同じ（消える地物は `mergeEndingTargets`、後の年の錨は `planMergeTargetFates` を確定の前の記録に
// 当てる。アプリが帳簿のために割っただけの錨は入らない。教訓 5.26 / 5.29）。ここは文にするだけ。純粋。

import { featureDisplayName, type Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import { planMergeTargetFates } from '../../domain/merge/later-anchors';
import { mergeEndingTargets } from '../../domain/merge/proposal';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { formatTimePoint } from '../timeline/time-display';
import { MERGE_OPTIONS_STRINGS, MERGE_OPTIONS_TEXT } from './strings';

/**
 * `at` に `targetIds` を結合するとき、消える地物ごとの「「国 N」には、3500年からの錨があります。」の行（後の年の錨が
 * 無ければ空。空ならダイアログは欄ごと出さない）。`features` は結合の提案に渡すのと同じ、`at` の年の地物。
 */
export function mergeLaterAnchorLines(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  if (targetIds.length === 0) return [];
  const ending = mergeEndingTargets(features, targetIds);
  const fates = planMergeTargetFates(histories, ending, at, calendar);
  return fates.flatMap((fate) => {
    if (fate.laterAnchorStarts.length === 0) return [];
    const feature = features.find((f) => f.id === fate.featureId);
    if (feature === undefined) return [];
    const years = fate.laterAnchorStarts.map(formatTimePoint).join(MERGE_OPTIONS_TEXT.yearSeparator);
    return [MERGE_OPTIONS_STRINGS.laterAnchorsLine(featureDisplayName(feature), years)];
  });
}
