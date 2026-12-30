// 結果地物の上位領域に末端地物を選んだときの、作り替える直轄領の見込み。所属変更と同じ
// 判定（`previewDirectDomain`）を使う。前からある直轄領を使い回すときの名前は、確定と同じ
// `reusedDirectDomainName` で引く。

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
 * `at` に `targetIds` を合体し、結果地物を `gainingParentId` の下に置くときの見込み。上位領域がその
 * 年に集約地物なら null で、より新しい年に末端地物へ戻ることも表示しない。`features` は `at` に
 * 存在する地物、`histories` は確定前の記録。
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
