// 持ち主の地物がどの錨にも載っていない歴史を残さない。
//
// 形を無くす編集は、その年の錨を中身の無い記録で残す。その後で、より古い錨を消すと、持ち主の載る
// 錨が 1 本も無い歴史ができ、保存の前の検査（`persistence/consistency.ts` の orphan-history）が
// 保存を止める。そこで、確定のときに歴史ごと消す。

import type { AnchorSeries } from '../anchor-series';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';

/** 系列のどれかの錨に持ち主 `ownerId` が載っているか。 */
export function seriesCarriesOwner(series: AnchorSeries, ownerId: FeatureId): boolean {
  return series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.id === ownerId));
}

/**
 * 系列のどれかの錨に、地物が 1 つでも載っているか。{@link seriesCarriesOwner} と違い、
 * 持ち主でなくてもよい。下位領域を自分の系列へ移した後に写し元を消すか
 * （`affiliation/materialize.ts`）は、こちらで決める。持ち主で決めると、まだ移していない地物の
 * 記録ごと消える。
 */
export function seriesCarriesAnyFeature(series: AnchorSeries): boolean {
  return series.entries.some((e) => e.anchor.snapshot.features.length > 0);
}

/**
 * `ownerId` の歴史に、持ち主の記録を持つ錨が 1 つも無ければ、その歴史を除く。記録は自分の
 * 歴史にだけ入るので、ほかの地物には影響しない。
 */
export function withoutOwnerlessHistory(
  histories: readonly FeatureHistory[],
  ownerId: FeatureId,
): readonly FeatureHistory[] {
  const own = histories.find((h) => h.featureId === ownerId);
  if (own === undefined || seriesCarriesOwner(own.series, ownerId)) return histories;
  return histories.filter((h) => h.featureId !== ownerId);
}
