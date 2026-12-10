// どの年の錨にも居ない地物と、その地物への参照（上位領域としての所属と、集約地物の下位領域の一覧の載り）を扱う純関数。
//
// 依存の少ない置き場にしてある。読み込みの検査（`persistence/consistency.ts`）と、確定の側（存続期間の編集
// `interval-edit.ts` など）の両方から引くので、どちらにも依存しない。

import { FEATURE_KIND, withAggregateChildIds, withParentId, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';

/**
 * 全部の系列の全部の錨のどこかに載っている地物の id。「どの年にも存在しない上位領域」（本当に壊れた参照）は
 * この集合で見る（読み込みの検査と保存の前の検査が同じ 1 本を使う）。
 */
export function featureIdsInAnyAnchor(histories: readonly FeatureHistory[]): ReadonlySet<FeatureId> {
  const ids = new Set<FeatureId>();
  for (const h of histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) ids.add(f.id);
    }
  }
  return ids;
}

/**
 * 消えた地物への参照を、残る地物から両方向とも外す（教訓 5.21）。消えた地物を指す親を外し、
 * 集約地物の下位領域の一覧からも消えた地物を外す。変わらない地物はそのまま返す。純粋。
 */
export function scrubReferences(
  features: readonly Feature[],
  removed: ReadonlySet<FeatureId>,
): Feature[] {
  return features.map((f) => {
    let next = f;
    if (next.parentId !== undefined && removed.has(next.parentId)) {
      next = withParentId(next, undefined);
    }
    if (next.kind === FEATURE_KIND.Aggregate) {
      const kept = next.childIds.filter((cid) => !removed.has(cid));
      if (kept.length !== next.childIds.length) {
        next = withAggregateChildIds(next, kept);
      }
    }
    return next;
  });
}
