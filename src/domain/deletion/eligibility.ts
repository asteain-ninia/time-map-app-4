// U31 deletion — 削除の判定（全部の年を通して見る。FR-41）。
//
// FR-41: 面情報の削除は、全時刻を通じてその地物への上位/下位領域参照を持つ他地物が
// 存在しないか、再編が許容される場合にのみ可能とする。
//
// 教訓 5.21 適用: 判定は全部の歴史の錨（全時間軸）を横断し、上位・下位の両方向の参照を錨ごとに
// 列挙する。単一時点・片方向だけの判定をしない（「ある時刻にだけ参照が残る」入力を見落とさない）。
//
// 教訓 5.26「編集制約はコマンド確定前にも同じサービスで検証する」適用: 「再編許容」は、確定が書くのと同じ
// 削除の後の記録（`bundle.ts` の `deleteFeatureFromHistories`）を、時刻ごとの「その時刻に存在する地物」に
// 束ねて、U08 の不変条件の検査（`validateHierarchy`）に通して判定する。判定のための掃除の写しは持たない。
//
// 結果は構造化して返す（削除可能 / 拒否 + 拒否理由の種別 + 関わる地物の ID）。拒否理由は日本語の文
// （messages.ts）と、機械可読な値（this kind）の両方で扱える（教訓 5.26 / FR-115）。

import { scrubReferences } from '../affiliation/vanished-references';
import type { Feature } from '../feature';
import type { FeatureId } from '../ids';
import { buildForest } from '../hierarchy/forest';
import { createAggregateShapeMemo, validateHierarchy } from '../hierarchy/validate';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';

import { existingSlicesAtStarts } from './bundle';

export const DELETE_REJECT = {
  /** The target feature is present in no anchor — nothing to delete (教訓 5.24). */
  NotFound: 'not-found',
  /** 再編不能: 削除の後の、どこかの時刻に存在する地物が、U08 の不変条件に触れる。 */
  ReorganizationImpossible: 'reorganization-impossible',
} as const;

export type DeleteRejectKind =
  (typeof DELETE_REJECT)[keyof typeof DELETE_REJECT];

export const DELETE_VERDICT = {
  Allowed: 'allowed',
  Rejected: 'rejected',
} as const;

/**
 * Structured eligibility verdict. The `Allowed` branch carries no payload; the
 * `Rejected` branch carries the machine-readable reason kind PLUS the involved
 * feature ids, so a caller can build a日本語 message AND a test can assert on the
 * kind/ids without parsing prose (教訓 5.26).
 */
export type DeleteVerdict =
  | { readonly kind: typeof DELETE_VERDICT.Allowed }
  | {
      readonly kind: typeof DELETE_VERDICT.Rejected;
      readonly reason: DeleteRejectKind;
      /** Features implicated in the rejection (the target, violating ids, …). */
      readonly featureIds: readonly FeatureId[];
    };

/** A reference to the target across one anchor: the parents and children that point at it. */
export interface AnchorReferences {
  /** This anchor lists the target as a direct child of these aggregates (下位領域参照元). */
  readonly parentRefs: readonly FeatureId[];
  /** This anchor has these features parented to the target (上位領域参照元 = the target's children). */
  readonly childRefs: readonly FeatureId[];
}

/**
 * Enumerate, for one anchor's feature set, every BIDIRECTIONAL reference to
 * `targetId` (教訓 5.21: both directions, never one-sided):
 *   - childRefs: features whose parentId === target (the target's sub-regions),
 *   - parentRefs: aggregates whose childIds contain target (the target's parents).
 * Both lists are derived from the same forest so the relation is consistent.
 */
export function referencesInAnchor(
  features: readonly Feature[],
  targetId: FeatureId,
): AnchorReferences {
  // 自分の系列の錨は通常 1 地物だけ（B58）。参照は記録そのものから読み、同じ錨に親が
  // 居なくても数える。0・1 件では id の重複も並べ替えも起きないので、森を組む必要がない。
  if (features.length <= 1) {
    const feature = features[0];
    return {
      parentRefs: feature?.kind === 'aggregate' && feature.childIds.includes(targetId) ? [feature.id] : [],
      childRefs: feature?.parentId === targetId ? [feature.id] : [],
    };
  }
  // 複数の記録では従来どおり、重複 id の後勝ちと最初の位置を保つ。
  const forest = buildForest(features);
  const childRefs: FeatureId[] = [];
  for (const id of forest.orderedIds) {
    const f = forest.byId.get(id);
    if (f?.parentId === targetId) childRefs.push(id);
  }
  const parentRefs: FeatureId[] = [];
  for (const id of forest.orderedIds) {
    const f = forest.byId.get(id);
    if (f !== undefined && f.kind === 'aggregate' && f.childIds.includes(targetId)) {
      parentRefs.push(id);
    }
  }
  return { parentRefs, childRefs };
}

/** True iff some other feature references `targetId` in `features` (either direction). */
export function hasReferencesInAnchor(
  features: readonly Feature[],
  targetId: FeatureId,
): boolean {
  const refs = referencesInAnchor(features, targetId);
  // 教訓 5.18: decide on the lengths, not a falsy short-circuit.
  return refs.parentRefs.length > 0 || refs.childRefs.length > 0;
}

/**
 * `targetId` の削除が許されるかを、全部の年を通して判定する（FR-41）。`before` は削除の前の記録、`after` は削除の後の
 * 記録（`deleteFeatureFromHistories` の結果。確定が書くもの）。
 *
 * 1. 対象が、削除の前のどの歴史の錨にも載っていなければ `NotFound`（教訓 5.24）。
 * 2. どの歴史の錨でも、ほかの地物が対象を参照していなければ、無条件に許す（FR-41 の前段）。
 * 3. 参照があれば、削除の後の記録を、歴史の錨の始まりの時刻ごとに「その時刻に存在する地物」に束ね
 *    （`existingSlicesAtStarts`）、時刻ごとに U08 の検査（`validateHierarchy`。頂点の表つき）に掛ける。全部の時刻が
 *    通れば許し（再編許容）、どこかで不変条件に触れれば `ReorganizationImpossible` と、触れた地物の ID を返す。
 *
 * 検査に掛けるのは存在する地物だけである。下位領域を全て失った集約地物は、記録が残っていてもその年に存在しない
 * （問 2。`hierarchy/existence.ts`）ので、「下位領域の無い集約地物」の違反にならない。存在しない地物への参照
 * （下位領域の一覧の載りと所属）は、検査の前に外す。
 *
 * `after` が `null`（削除の後の記録を組めなかった）のときは、手順 3 を調べられないので、許すと答える。
 */
export function judgeDeletion(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[] | null,
  targetId: FeatureId,
  calendar: Calendar,
): DeleteVerdict {
  // 削除の前にどこかの年の記録に載っている地物（対象を除く）。断面に居ない上位領域を指す記録は、その上位領域が
  // ここに入っていれば壊れた所属と言わない（その年は読む側で最上位と読む。B191）。対象そのものを指す記録は
  // 削除が外すはずなので、外れていなければ言う。
  const presentInSomeYear = new Set<FeatureId>();
  let existsSomewhere = false;
  let referencedSomewhere = false;
  for (const h of before) {
    for (const e of h.series.entries) {
      const features = e.anchor.snapshot.features;
      for (const f of features) {
        if (f.id === targetId) existsSomewhere = true;
        else presentInSomeYear.add(f.id);
      }
      if (!referencedSomewhere && hasReferencesInAnchor(features, targetId)) referencedSomewhere = true;
    }
  }
  if (!existsSomewhere) {
    return { kind: DELETE_VERDICT.Rejected, reason: DELETE_REJECT.NotFound, featureIds: [targetId] };
  }
  if (!referencedSomewhere || after === null) {
    return { kind: DELETE_VERDICT.Allowed };
  }

  const violating: FeatureId[] = [];
  // 形の検査は、時刻をまたいで下位領域の形が同じ集約地物の判定を使い回す（調べる範囲は同じ）。
  // 束は時刻ごとに 1 つあり、ほとんどの集約地物は隣の時刻と形が変わらない。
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

/** True iff the verdict permits deletion. */
export function isDeletable(verdict: DeleteVerdict): boolean {
  return verdict.kind === DELETE_VERDICT.Allowed;
}
