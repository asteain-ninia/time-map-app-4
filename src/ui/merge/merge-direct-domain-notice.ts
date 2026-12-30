// UI layer (merge): **結ぶの板が出す、結果地物の置き場を集約地物と直轄領に作り替えることの見込み**（B249）。
//
// 結果地物の上位領域に形を持つ末端地物を選ぶと、確定（`applyMergeProposal`）は所属変更と同じ 1 本で、それを集約地物
// ＋ 直轄領に作り替える。所属変更の板と同じ判定（`previewDirectDomain`）で見込みを返し、板は所属変更と同じ欄と文
// （`ui/reparent/DirectDomainNameField.tsx`）で出す。使い回す直轄領の名前は、確定と同じ 1 本（`reusedDirectDomainName`。
// 中で `directDomainToReuse`）を確定の前の記録に当てて引く（教訓 5.26 / 5.29）。置き場が確定の年に集約地物なら null
// （後の年に末端地物へ戻る置き場（B250）も、所属変更の板と同じく言わない）。純粋。

import { parentExisting } from '../../domain/affiliation/decision';
import {
  previewDirectDomain,
  reusedDirectDomainName,
  type DirectDomainPreview,
} from '../../domain/affiliation/preview';
import type { Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';

/**
 * `at` に `targetIds` を結び、結果の地物を `gainingParentId`（`mergeGainingParentId` で決定から求めたもの）の下に
 * 置くとき、その地物が集約地物と直轄領に変わる見込み（変わらなければ null）。`features` は結ぶの提案に渡すのと
 * 同じ、`at` の年の地物（`live-lookup.ts` の `existingFeaturesAt`）。`histories` は確定の前の記録。
 */
export function mergeDirectDomainPreview(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  gainingParentId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): DirectDomainPreview | null {
  return previewDirectDomain(features, parentExisting(gainingParentId), (ownerId) =>
    reusedDirectDomainName(histories, ownerId, targetIds, at, calendar),
  );
}
