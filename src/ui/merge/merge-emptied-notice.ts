// UI layer (merge): **結ぶの板が出す、自動で消える上位領域の予告**。所属変更の板と同じ文を出す
// （「下位領域を全て失うので、この年から自動で消えます」と、後の年に消える・再び現れる年の文）。
//
// 数え方は確定と同じ（消える上位領域は `aggregatesEmptiedByMove`、結果の地物を得る既にある地物は
// `mergeGainingParentId`、再び現れる年は `planMergeLater` と `planMergeEmptiedParents` を確定の前の記録に当てる。
// 教訓 5.26 / 5.29）。
// もともと下位領域を持たない集約地物（提案が一緒に消す）は、所属変更の板と同じく別の文で言う。
// ここは文にするだけ。純粋。

import {
  aggregatesAlreadyEmpty,
  aggregatesEmptiedByMove,
  planMergeEmptiedParents,
} from '../../domain/affiliation/emptied-parents';
import { featureDisplayName, type Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { MergeLaterAnchors } from '../../domain/merge/decision';
import { planMergeLater } from '../../domain/merge/later-anchors';
import { mergeEndingTargets } from '../../domain/merge/proposal';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { emptiedParentLines } from '../reparent/carry-notice';
import { REPARENT_STRINGS, REPARENT_TEXT } from '../reparent/strings';

/**
 * `at` に `targetIds` を結び、結果の地物を `gainingParentId`（`mergeGainingParentId` で決定から求めたもの）の
 * 下に置くときの予告の文（無ければ空）。1. 下位領域を全て失って自動で消える上位領域、2. もともと下位領域を
 * 持たないので一緒に消える集約地物、3. 後の年に消える・再び現れる年（確定の年に消えるものが無くても、後の年に
 * だけ消える上位領域があれば言う。B242）。`features` は結ぶの提案に渡すのと
 * 同じ、`at` の年の地物（`live-lookup.ts` の `featuresAt`）。`laterAnchors` はダイアログで選んだ、結合で消える
 * 地物の後の年の錨の扱い（再び現れる年が変わる）。
 */
export function mergeEmptiedNotice(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  gainingParentId: FeatureId | undefined,
  laterAnchors: MergeLaterAnchors,
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  if (targetIds.length === 0) return [];
  const emptied = aggregatesEmptiedByMove(features, [...new Set(targetIds)], gainingParentId);
  const alreadyEmpty = new Set<FeatureId>(aggregatesAlreadyEmpty(features, gainingParentId));
  const namesOf = (ids: readonly FeatureId[]): string =>
    ids
      .flatMap((id) => {
        const feature = features.find((f) => f.id === id);
        return feature === undefined ? [] : [featureDisplayName(feature)];
      })
      .join(REPARENT_TEXT.nameSeparator);
  const losing = emptied.filter((id) => !alreadyEmpty.has(id));
  const hollow = emptied.filter((id) => alreadyEmpty.has(id));
  return [
    ...(losing.length === 0 ? [] : [REPARENT_STRINGS.previewAutoRemoved(namesOf(losing))]),
    ...(hollow.length === 0 ? [] : [REPARENT_STRINGS.previewAlreadyEmptyRemoved(namesOf(hollow))]),
    ...emptiedParentLines(
      histories,
      planMergeEmptiedParents(
        histories,
        emptied,
        targetIds,
        gainingParentId,
        at,
        calendar,
        planMergeLater(
          histories,
          targetIds,
          mergeEndingTargets(features, targetIds),
          gainingParentId,
          at,
          laterAnchors,
          calendar,
        ).leaving,
      ),
      features,
      at,
      calendar,
    ),
  ];
}
