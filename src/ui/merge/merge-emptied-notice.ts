// UI layer (merge): **結ぶの板が出す、自動で消える上位領域の予告**。所属変更の板と同じ 2 文を出す
// （「下位領域を全て失うので、この年から自動で消えます」と「…は、○年から再び現れます。」）。
//
// 数え方は確定と同じ（消える上位領域は `aggregatesEmptiedByMove`、結果の地物を得る既にある地物は
// `mergeGainingParentId`、再び現れる年は `planMergeEmptiedParents` を確定の前の記録に当てる。教訓 5.26 / 5.29）。
// ここは文にするだけ。純粋。

import { resolveAt } from '../../domain/anchor-series';
import { aggregatesEmptiedByMove, planMergeEmptiedParents } from '../../domain/affiliation/emptied-parents';
import { featureDisplayName, type Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { emptiedReturnLines } from '../reparent/carry-notice';
import { REPARENT_STRINGS, REPARENT_TEXT } from '../reparent/strings';

/**
 * `at` に `targetIds` を結び、結果の地物を `gainingParentId`（`mergeGainingParentId` で決定から求めたもの）の
 * 下に置くときの予告の文（無ければ空）。1. 自動で消える上位領域、2. それが再び現れる年。
 */
export function mergeEmptiedNotice(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  gainingParentId: FeatureId | undefined,
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  if (targetIds.length === 0) return [];
  const features: Feature[] = [];
  for (const h of histories) {
    const r = resolveAt(h.series, at, calendar);
    if (r.kind === 'present') features.push(...r.entry.anchor.snapshot.features);
  }
  const emptied = aggregatesEmptiedByMove(features, [...new Set(targetIds)], gainingParentId);
  if (emptied.length === 0) return [];
  const names = emptied.flatMap((id) => {
    const feature = features.find((f) => f.id === id);
    return feature === undefined ? [] : [featureDisplayName(feature)];
  });
  return [
    REPARENT_STRINGS.previewAutoRemoved(names.join(REPARENT_TEXT.nameSeparator)),
    ...emptiedReturnLines(
      planMergeEmptiedParents(histories, emptied, targetIds, gainingParentId, at, calendar),
      features,
      calendar,
    ),
  ];
}
