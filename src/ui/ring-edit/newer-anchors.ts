// 穴・飛び地の追加・削除を、同じ地物のより新しい年の歴史の錨へ反映していないことの知らせ（B669。所有者の裁定
// 2026-12-26: 反映しない。ほかの錨から項目を写す操作で、利用者が反映する）。直接の確定と、重なりの解決を通った確定の
// 両方が同じこの 1 本を通る。確定の結果の形から数えるので、解決で元に戻った追加では何も言わない。

import { FEATURE_KIND, type LeafFeature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { Ring } from '../../domain/ring';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { calendar, type DomainRoot } from '../consistency-context';
import { featureByIdAt } from '../live-lookup';
import { ANCHOR_EDIT_STRINGS } from '../property/anchor-edit-strings';
import { comparableCycle } from '../same-records';
import { APP_STRINGS } from '../shell/strings';
import { formatTimePoint } from '../timeline/time-display';

/** 輪が形の中にあるか。重なりの解決は輪の番号を付け直すので、番号か頂点のつながりのどちらかが同じなら同じ輪とみなす。 */
function holds(leaf: LeafFeature, ring: Ring): boolean {
  const cycle = comparableCycle(ring.vertexIds).join(' ');
  return leaf.shape.rings.some((r) => r.id === ring.id || comparableCycle(r.vertexIds).join(' ') === cycle);
}

/** `at` の穴・飛び地の変更が、より新しい年の歴史の錨に反映されていないことの文。言うことが無ければ空文字。 */
export function ringEditNotInNewerText(before: DomainRoot, after: DomainRoot, featureId: FeatureId, at: TimePoint): string {
  const [was, now] = [featureByIdAt(before, at, featureId), featureByIdAt(after, at, featureId)];
  if (was?.kind !== FEATURE_KIND.Leaf || now?.kind !== FEATURE_KIND.Leaf) return '';
  const added = now.shape.rings.filter((ring) => !holds(was, ring));
  const removed = was.shape.rings.filter((ring) => !holds(now, ring));
  const entries = after.histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
  const without = entries.filter((entry) => {
    if (compare(entry.start, at, calendar) <= 0) return false;
    const leaf = entry.anchor.snapshot.features.find((f) => f.id === featureId);
    return leaf?.kind === FEATURE_KIND.Leaf &&
      (added.some((ring) => !holds(leaf, ring)) || removed.some((ring) => holds(leaf, ring)));
  });
  const first = without[0];
  return first === undefined
    ? ''
    : APP_STRINGS.ringEditNotInNewer(
        formatTimePoint(at), formatTimePoint(first.start), without.length, ANCHOR_EDIT_STRINGS.openButton,
      );
}
