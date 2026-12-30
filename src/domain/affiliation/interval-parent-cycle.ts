// 存続期間の編集が、互いを上位領域にする記録（所属の循環）を作らないかを調べる。作る編集は断る。
//
// 歴史の錨を消す・開始年を動かす・終わりを外すと、別の年に書かれた所属がその年を覆う。例: 2500 年に
// B を F の下へ、1500 年に F を B の下へ移した後、F の 2500 年の歴史の錨を消すと、1500 年の「F は
// B の下」が 2500 年より後にも効いて循環する。終わりを外したときに、元の所属へ戻る下位領域を通って
// 循環することもある。
//
// 循環する年だけ所属を外すことはしない。利用者が書いた 2 つの所属の食い違いで、どちらを外すかを
// アプリが決める根拠が無い。
//
// この編集で新しくできる所属は、どれも F を通る。だから、F の所属が編集の前と違う区間だけを、
// その上位領域が F の下にあるかを調べればよい。同じ区間は調べない。循環を持ったまま開いた
// ファイルで、関係の無い編集まで断らないため。

import { effectiveEnd, endTime } from '../anchor-series';
import { visibleFeatureName } from '../feature';
import { idToString } from '../ids';
import { existenceIndexOf, type ExistenceIndex } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { featureDisplayNameIn, featureRecordAtIn, recordInSeriesAt } from '../editing/containing-history';

import { firstTimeUnder } from './parent-carry';

/** {@link parentCycleByIntervalEdit} の結果。 */
export interface IntervalParentCycle {
  /** 輪になる最初の年。 */
  readonly at: TimePoint;
  /** その年に編集した地物の上位領域で、同じ年に編集した地物の下にあるもの。 */
  readonly parentId: FeatureId;
  /** その年の `parentId` の表示名。 */
  readonly parentName: string;
}

/**
 * 存続期間の編集の前後で、地物 `featureId` の所属が違う区間に、その上位領域が `featureId` の
 * 下（さらにその下も含む）にある年があれば、その最初の年と上位領域。無ければ null。
 * `featureId` は自分の系列を持つこと。
 */
export function parentCycleByIntervalEdit(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): IntervalParentCycle | null {
  const now = after.find((h) => h.featureId === featureId)?.series;
  if (now === undefined) return null;
  // この地物を上位領域に指す記録が 1 つも無ければ、循環しない。
  const claimed = after.some((h) =>
    h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.parentId === featureId)),
  );
  if (!claimed) return null;
  const was = before.find((h) => h.featureId === featureId)?.series;
  // 編集の前の系列で、効いている記録が替わる年。この間は、編集の前の所属は変わらない。
  const cuts = (was?.entries ?? []).flatMap((e) => (e.end === null ? [e.start] : [e.start, endTime(e.end)]));
  let index: ExistenceIndex | undefined;
  for (let i = 0; i < now.entries.length; i += 1) {
    const entry = now.entries[i]!;
    const parentId = entry.anchor.snapshot.features.find((f) => f.id === featureId)?.parentId;
    if (parentId === undefined) continue;
    const end = effectiveEnd(now.entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) continue;
    const times = [
      entry.start,
      ...cuts
        .filter((t) => compare(t, entry.start, calendar) > 0 && (end === null || compare(t, end, calendar) < 0))
        .sort((a, b) => compare(a, b, calendar)),
    ];
    for (let k = 0; k < times.length; k += 1) {
      const from = times[k]!;
      // 編集の前もこの上位領域の下に居た区間は、編集が作った所属ではない。
      if (was !== undefined && recordInSeriesAt(was, featureId, from, calendar)?.feature.parentId === parentId) continue;
      index ??= existenceIndexOf(after, calendar);
      const at = firstTimeUnder(after, parentId, featureId, from, times[k + 1] ?? end, calendar, undefined, index);
      if (at === null) continue;
      // 名前が無ければ id を使う。その年に記録が無ければ、ほかの年の記録から名前を引く。
      const parent = featureRecordAtIn(after, parentId, at, calendar);
      const parentName =
        (parent === undefined ? null : visibleFeatureName(parent)) ??
        featureDisplayNameIn(after, parentId, at, calendar) ??
        idToString(parentId);
      return { at, parentId, parentName };
    }
  }
  return null;
}
