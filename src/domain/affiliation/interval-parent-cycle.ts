// 存続期間の編集が、**互いを上位領域にする記録**（所属の輪）を作らないかを見る（B346）。
//
// **何が壊れていたか。** 歴史の錨を消す・開始年を動かす・終わりを外すと、別の年に書かれた記録がその年を覆う。その記録の
// 所属（上位領域 P）は書かれた年のもので、覆うようになった年には P が編集した地物 F の下（下位領域、またはその下）に
// 居ることがある。例: 2500 年に B を F の下へ、1500 年に F を B の下へ移す（1500 年の所属変更の引き継ぎは 2500 年の
// F の記録で止まる。B222）。F の 2500 年の歴史の錨を消すと、1500 年の記録（F は B の下）が 2500 年より後も効き、2500 年の
// B の記録（B は F の下）と合わせて輪になる。終わりを外す・後ろへ延ばした期間では、終わらせたときに最上位にした下位領域を
// 元の所属へ戻す（`interval-edit.ts` の `coreEdit`）ので、戻した下位領域を通る輪もできる。所属変更の引き継ぎ
// （`parent-carry.ts`）と結合の確定（B217）は同じ形を見て止める・断るが、存続期間の編集は見ていなかった。
//
// **規則。** 輪になる編集は確定せずに断る（結合の置き場と同じ。所有者の答え B217「輪になる置き場への確定を断る」）。
// 輪になる年だけ所属を外す案は採らない: 輪は利用者が書いた 2 つの所属（F は P の下・P は F の下）の食い違いで、どちらを
// 外すかをアプリが決める根拠が無い。
//
// **どこを見るか。** 存続期間の編集が新しく作る所属は、F から上位領域への向き（F に効く記録が入れ替わった年・F が新しく
// 居るようになった年）と、戻した下位領域から F への向き（F が新しく居るようになった年の中）だけで、どちらも F を通る。
// ほかの地物に起きるのは、所属を外す・居る区間を切る、だけである。だから、編集の後の F の記録のうち **F の所属が編集の前と
// 違う区間**について、その上位領域が F の下に居る年があるかを見れば足りる。所属が前と同じ区間は見ない: 輪を持ったまま
// 開いたファイル（読み込みの検査は聞くだけ）で、輪と関係の無い編集まで断らない。居る区間を縮めるだけの編集（終わりを
// 打つ・「この年に終わったことにする」）は、所属の違う区間ができないので、ここでは断らない。
//
// 判定は所属変更の引き継ぎ・結合の確定と同じ `firstTimeUnder` の 1 本（教訓 §5.44）。純粋。

import { resolveAt, type AnchorSeries } from '../anchor-series';
import { featureDisplayName, type Feature } from '../feature';
import { existenceIndexOf, type ExistenceIndex } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { effectiveEnd } from './interval-edit';
import { firstTimeUnder, recordStarts } from './parent-carry';

/** {@link parentCycleByIntervalEdit} の答え。 */
export interface IntervalParentCycle {
  /** 輪になる最初の年。 */
  readonly at: TimePoint;
  /** その年に編集した地物の上位領域で、同じ年に編集した地物の下に居る地物。 */
  readonly parentId: FeatureId;
  /** その年の `parentId` の表示名。 */
  readonly parentName: string;
}

/** 系列 `series` の `at` の年に効く記録の中の `featureId`（居なければ undefined）。 */
function selfAt(series: AnchorSeries | undefined, featureId: FeatureId, at: TimePoint, calendar: Calendar): Feature | undefined {
  if (series === undefined) return undefined;
  const r = resolveAt(series, at, calendar);
  return r.kind === 'present' ? r.entry.anchor.snapshot.features.find((f) => f.id === featureId) : undefined;
}

/**
 * 存続期間の編集（`before` → `after`）で、編集した地物 `featureId` の **所属が編集の前と違う区間**に、その上位領域が
 * `featureId` の下（下位領域、またはその下）に居る年があれば、その最初の年と上位領域を返す。無ければ null（先頭の注記）。
 * `featureId` は自分の系列を持つこと（存続期間の編集の前提）。
 */
export function parentCycleByIntervalEdit(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): IntervalParentCycle | null {
  const now = after.find((h) => h.featureId === featureId)?.series;
  if (now === undefined) return null;
  // この地物を上位領域にする記録が 1 つも無ければ、輪は閉じない（下位領域を持ったことのない地物の編集は、ここで終わる）。
  const claimed = after.some((h) =>
    h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.parentId === featureId)),
  );
  if (!claimed) return null;
  const was = before.find((h) => h.featureId === featureId)?.series;
  // 編集の前の系列で、効く記録が入れ替わる年（記録の始まりと終わり）。この間では、前の所属は変わらない。
  const cuts = (was?.entries ?? []).flatMap((e) => (e.end === null ? [e.start] : [e.start, e.end]));
  let starts: readonly TimePoint[] | undefined;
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
      if (selfAt(was, featureId, from, calendar)?.parentId === parentId) continue;
      starts ??= recordStarts(after, calendar);
      index ??= existenceIndexOf(after, calendar);
      const at = firstTimeUnder(after, parentId, featureId, from, times[k + 1] ?? end, calendar, starts, index);
      if (at === null) continue;
      const parent = after
        .map((h) => selfAt(h.series, parentId, at, calendar))
        .find((f): f is Feature => f !== undefined);
      return { at, parentId, parentName: parent === undefined ? '' : featureDisplayName(parent) };
    }
  }
  return null;
}
