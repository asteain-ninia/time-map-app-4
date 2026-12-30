// 削除できるかの判定。上位・下位の関係にある地物が全部の年に無いか、削除の後の階層に無理が
// 無ければ、できると答える。
//
// 1 つの時点や、上位・下位の片方だけを調べて決めない。ある年にだけ関係が残っていることがある。
// 階層は、確定と同じ処理をした後の記録を `validateHierarchy` で調べる。

import { overlapsAny } from '../affiliation/series-intervals';
import { scrubReferences } from '../affiliation/vanished-references';
import type { Feature } from '../feature';
import type { FeatureId } from '../ids';
import { aggregateRecordIntervals, existenceIndexOf } from '../hierarchy/existence';
import { buildForest } from '../hierarchy/forest';
import { createAggregateShapeMemo, validateHierarchy } from '../hierarchy/validate';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';

import { existingSlicesAtStarts } from './bundle';

export const DELETE_REJECT = {
  /** どの歴史の錨にも載っていない。 */
  NotFound: 'not-found',
  /** 削除の後のどこかの時点で、階層の検査に通らない。 */
  ReorganizationImpossible: 'reorganization-impossible',
} as const;

export type DeleteRejectKind =
  (typeof DELETE_REJECT)[keyof typeof DELETE_REJECT];

export const DELETE_VERDICT = {
  Allowed: 'allowed',
  Rejected: 'rejected',
} as const;

/** 判定の結果。断るときは、理由の種類と関係する地物の id を持つ。 */
export type DeleteVerdict =
  | { readonly kind: typeof DELETE_VERDICT.Allowed }
  | {
      readonly kind: typeof DELETE_VERDICT.Rejected;
      readonly reason: DeleteRejectKind;
      readonly featureIds: readonly FeatureId[];
    };

/** 1 つの歴史の錨の地物のうち、`targetId` の下位領域。 */
export function childRefsInAnchor(features: readonly Feature[], targetId: FeatureId): readonly FeatureId[] {
  // ふつうは 1 地物だけなので、階層を組み立てずに調べる。上位領域が同じ歴史の錨に無くても数える。
  if (features.length <= 1) {
    const feature = features[0];
    return feature?.parentId === targetId ? [feature.id] : [];
  }
  // 地物が複数あれば、重複する id は後のものを使い、最初の位置に置く。
  const forest = buildForest(features);
  const childRefs: FeatureId[] = [];
  for (const id of forest.orderedIds) {
    const f = forest.byId.get(id);
    if (f?.parentId === targetId) childRefs.push(id);
  }
  return childRefs;
}

/**
 * どこかの年に、`targetId` の上位領域か下位領域があるか。上位領域は、その年に集約地物の
 * 記録があるときだけ数える。記録が無い年の所属は、最上位と読まれる。
 */
export function isReferencedInAnyYear(
  histories: readonly FeatureHistory[],
  targetId: FeatureId,
  calendar: Calendar,
): boolean {
  if (histories.some((h) => h.series.entries.some((e) => childRefsInAnchor(e.anchor.snapshot.features, targetId).length > 0))) {
    return true;
  }
  const index = existenceIndexOf(histories, calendar);
  return (index.spansOf.get(targetId) ?? []).some(
    ({ parentId, interval }) =>
      parentId !== undefined && overlapsAny(interval.start, interval.end, aggregateRecordIntervals(index, parentId), calendar),
  );
}

/**
 * `targetId` を削除できるかを、全部の年を通して調べる。`after` は、
 * 確定と同じ処理（`deleteFeatureFromHistories`）をした後の記録。
 *
 * 1. どの歴史の錨にも無ければ `NotFound`。
 * 2. 上位領域も下位領域も、どの年にも無ければ、できると答える（{@link isReferencedInAnyYear}）。
 * 3. あれば、削除の後の記録を時点ごとに調べる（`validateHierarchy`）。どこかで通らなければ
 *    `ReorganizationImpossible` と、関係する地物の id を返す。
 *
 * 3 で調べるのは、その時点に存在する地物だけ。下位領域を全て失った集約地物は、記録が残っていても
 * 存在しないので、違反にならない。`after` が `null` なら調べられないので、できると答える。
 */
export function judgeDeletion(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[] | null,
  targetId: FeatureId,
  calendar: Calendar,
): DeleteVerdict {
  // 削除する前にどこかの年の記録にある地物。削除する地物は除く。その年に無い上位領域を
  // 指していても、ここにあれば壊れた所属とはみなさない。削除する地物を指したままなら、
  // 外し漏れなので報告する。
  const presentInSomeYear = new Set<FeatureId>();
  let existsSomewhere = false;
  for (const h of before) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (f.id === targetId) existsSomewhere = true;
        else presentInSomeYear.add(f.id);
      }
    }
  }
  if (!existsSomewhere) {
    return { kind: DELETE_VERDICT.Rejected, reason: DELETE_REJECT.NotFound, featureIds: [targetId] };
  }
  if (after === null || !isReferencedInAnyYear(before, targetId, calendar)) {
    return { kind: DELETE_VERDICT.Allowed };
  }

  const violating: FeatureId[] = [];
  // ほとんどの集約地物は隣の時点と形が同じなので、形の判定を使い回す。
  const aggregateShapeMemo = createAggregateShapeMemo();
  for (const slice of existingSlicesAtStarts(after, calendar)) {
    const features = slice.absentIds.size === 0 ? slice.features : scrubReferences(slice.features, slice.absentIds);
    const validation = validateHierarchy(features, { vertexStore: slice.vertices(), aggregateShapeMemo, presentInSomeYear });
    if (validation.ok) continue;
    for (const v of validation.violations) {
      for (const id of v.featureIds) violating.push(id);
    }
  }
  if (violating.length > 0) {
    return {
      kind: DELETE_VERDICT.Rejected,
      reason: DELETE_REJECT.ReorganizationImpossible,
      featureIds: [targetId, ...violating],
    };
  }
  return { kind: DELETE_VERDICT.Allowed };
}
