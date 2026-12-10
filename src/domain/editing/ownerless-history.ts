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
import { materializeOwnSeries, residentFeatureIds } from '../affiliation/materialize';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';

/** 系列のどれかの錨に持ち主 `ownerId` が載っているか。 */
export function seriesCarriesOwner(series: AnchorSeries, ownerId: FeatureId): boolean {
  return series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.id === ownerId));
}

/**
 * `ownerId` の歴史が持ち主の載る錨を 1 本も持たなければ、その歴史を落とした `histories`。その歴史の錨に居候している
 * 地物（集約地物の錨に書かれた下位領域）は、落とす前に自分の系列へ起こす（道連れに消さない）。持ち主が載っていれば、
 * または歴史が無ければ、`histories` をそのまま返す。
 */
export function withoutOwnerlessHistory(
  histories: readonly FeatureHistory[],
  ownerId: FeatureId,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const own = histories.find((h) => h.featureId === ownerId);
  if (own === undefined || seriesCarriesOwner(own.series, ownerId)) return histories;
  const residents = residentFeatureIds(histories, ownerId);
  const raised = residents.length === 0 ? histories : materializeOwnSeries(histories, residents, calendar).histories;
  return raised.filter((h) => h.featureId !== ownerId);
}
