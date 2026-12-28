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
 * 系列のいずれかの歴史の錨に、地物が 1 つでも載っているかどうか。{@link seriesCarriesOwner} とは
 * 意味が異なる: 持ち主がいなくても、ほかの地物が載っていれば真になる。下位領域を自分の系列へ移した
 * 後の写し元を落とす判定（`affiliation/materialize.ts`）は、持ち主の有無ではなくこちらで判定する
 * （持ち主で判定すると、まだ移していない地物の記録ごと歴史を落としてしまう。B270 の残り）。
 */
export function seriesCarriesAnyFeature(series: AnchorSeries): boolean {
  return series.entries.some((e) => e.anchor.snapshot.features.length > 0);
}

/**
 * `ownerId` の歴史に持ち主の記録を持つ錨が 1 つもなければ、その歴史を除いた `histories` を返す。持ち主の
 * 記録があれば、または歴史が無ければ、`histories` をそのまま返す。除く歴史の錨には、ほかの地物の記録は
 * 含まれない（記録の置き場は自分の歴史の錨の 1 通り。B58）ので、ほかの地物には影響しない。
 */
export function withoutOwnerlessHistory(
  histories: readonly FeatureHistory[],
  ownerId: FeatureId,
): readonly FeatureHistory[] {
  const own = histories.find((h) => h.featureId === ownerId);
  if (own === undefined || seriesCarriesOwner(own.series, ownerId)) return histories;
  return histories.filter((h) => h.featureId !== ownerId);
}
