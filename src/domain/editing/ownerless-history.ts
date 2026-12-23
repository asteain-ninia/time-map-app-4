// **持ち主の居ない歴史を残さない**（バグ狩り 6 回目の H4）。
//
// 歴史（`FeatureHistory`）は持ち主の地物の、年ごとの姿の並びである。どの錨にも持ち主が載っていない歴史は、読み込みの
// 検査（`persistence/consistency.ts` の orphan-history）が食い違いと言い、保存の前の検査が保存を止める。
//
// 頂点の削除や最後の外周の削除で形を無くすと、確定はその年の錨を中身の無い写しで残す（後の錨はそのまま）。そのあと
// 前の錨を削除する・中身の無い錨の開始年を前へ動かすなどで、持ち主の載る錨が 1 本も無くなると、押す前の板は
// 「どの年にも存在しなくなる」と言うのに、中身の無い錨だけの歴史が残って保存できなくなっていた。確定は板の言うとおり、
// その歴史を丸ごと落とす。判定はこの 1 本で、存続期間の編集（`affiliation/interval-edit.ts` の `editFeatureInterval`）と
// 削除の写しの確定（`apply-proposal.ts` の `applyEditProposal`・`removeFeatureAtTime`）が通す（教訓 §5.44）。
//
// 純粋。

import type { AnchorSeries } from '../anchor-series';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';

/** 系列のどれかの錨に持ち主 `ownerId` が載っているか。 */
export function seriesCarriesOwner(series: AnchorSeries, ownerId: FeatureId): boolean {
  return series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.id === ownerId));
}

/**
 * 系列のどれかの錨に、地物が 1 つでも載っているか。{@link seriesCarriesOwner} とは意味が違う:
 * 持ち主が居なくても、ほかの地物が載っていれば真である。下位領域を自分の系列へ移した後の
 * 写し元を落とす判定（`affiliation/materialize.ts`）は、持ち主の有無ではなくこちらで見る
 * （持ち主で見ると、まだ移していない地物の記録ごと歴史を落としてしまう。B270 の残り）。
 */
export function seriesCarriesAnyFeature(series: AnchorSeries): boolean {
  return series.entries.some((e) => e.anchor.snapshot.features.length > 0);
}

/**
 * `ownerId` の歴史が持ち主の載る錨を 1 本も持たなければ、その歴史を落とした `histories`。持ち主が載っていれば、
 * または歴史が無ければ、`histories` をそのまま返す。落とす歴史の錨には、ほかの地物の記録は載っていない（記録の
 * 置き場は自分の歴史の錨の 1 通り。B58）ので、ほかの地物を道連れにしない。
 */
export function withoutOwnerlessHistory(
  histories: readonly FeatureHistory[],
  ownerId: FeatureId,
): readonly FeatureHistory[] {
  const own = histories.find((h) => h.featureId === ownerId);
  if (own === undefined || seriesCarriesOwner(own.series, ownerId)) return histories;
  return histories.filter((h) => h.featureId !== ownerId);
}
