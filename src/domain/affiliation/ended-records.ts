// 上位領域と一緒に終わったままの地物（`hierarchy/existence.ts` の決まり 6）の記録を、ほかの地物の編集から守る。
//
// 境を共有する頂点の移動・追加・削除は、その年に効いている記録の全部へ歴史の錨を足す。終わったままの年に足すと、終わりの年
// より新しい年に始まる歴史の錨は「終わった後の記録」と読まれるので、触っていない州がその年から現れる。足した中身は、州が
// 国の下に再び現れる年から効かせ（隣の境と揃える）、現れなければ足さない。純粋。

import { effectiveEnd, normalizeSeries, withEntryEnd, withEntryStart, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { endedWithParentIntervals, existenceIndexOf, hasEndWithChildren } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, normalize } from '../time/normalized';

import { cutOwnedSeries } from './direct-domain-records';
import { changedHistoryIds, endsBefore, insideAny, intersectIntervals, type TimeInterval } from './series-intervals';

/** 系列 `now` のうち、`before` に無くて区間 `ended` の中に始まる歴史の錨を、区間の終わりへ移す（届かなければ除く）。 */
function withoutAddedWithin(
  before: AnchorSeries, now: AnchorSeries, ended: readonly TimeInterval[], calendar: Calendar,
): AnchorSeries {
  const starts = new Set(before.entries.map((e) => normalize(e.start, calendar)));
  // 前からある歴史の錨は、始まりが変わっていても、利用者が動かしたもの（開始年の編集）なので残す。
  const known = new Set(before.entries.map((e) => e.anchor.id));
  const out: AnchorEntry[] = [];
  let changed = false;
  for (const entry of now.entries) {
    const added = !known.has(entry.anchor.id) && !starts.has(normalize(entry.start, calendar));
    const within = added ? ended.find((iv) => insideAny(entry.start, [iv], calendar)) : undefined;
    const prev = out[out.length - 1];
    // すぐ前の歴史の錨から途切れて始まるものは、記録の続きに足したものではない。
    if (within === undefined || prev === undefined || (prev.end !== null && compare(prev.end, entry.start, calendar) !== 0)) {
      out.push(entry);
      continue;
    }
    changed = true;
    if (within.end === null || !endsBefore(within.end, entry.end, calendar)) {
      out[out.length - 1] = withEntryEnd(prev, entry.end);
      continue;
    }
    if (prev.end !== null) out[out.length - 1] = withEntryEnd(prev, within.end);
    out.push(withEntryStart(entry, within.end));
  }
  return changed ? normalizeSeries(out, calendar) : now;
}

/**
 * 存続期間の編集で 1 枚の面に戻した国の直轄領など、`featureId` のほかの地物の記録の古い側が切れて、上位領域と一緒に
 * 終わったままだった年から始まるようになったら、その年の記録も切る。始まりがその年になると「終わった後の記録」と読まれ、
 * 無かった面が現れる。自分の歴史の錨で戻る年からの記録は残す。
 */
export function withoutSurfacedRecords(
  before: readonly FeatureHistory[], after: readonly FeatureHistory[], featureId: FeatureId, calendar: Calendar,
): readonly FeatureHistory[] {
  if (before === after || !hasEndWithChildren(before)) return after;
  const was = existenceIndexOf(before, calendar);
  const seriesBefore = new Map(before.map((h) => [h.featureId, h.series]));
  const next = after.flatMap((h) => {
    const old = h.featureId === featureId ? undefined : seriesBefore.get(h.featureId);
    const ended = endedWithParentIntervals(was, h.featureId);
    if (old === undefined || old === h.series || ended.length === 0) return [h];
    const starts = new Set(old.entries.map((e) => normalize(e.start, calendar)));
    const { entries } = h.series;
    const surfaced = entries.flatMap(({ start }, i): TimeInterval[] => {
      const continues = i > 0 && !endsBefore(effectiveEnd(entries, i - 1, calendar), start, calendar);
      const within = continues || starts.has(normalize(start, calendar)) ? undefined : ended.find((iv) => insideAny(start, [iv], calendar));
      if (within === undefined) return [];
      const back = entries.slice(i + 1).find((e) => starts.has(normalize(e.start, calendar)))?.start ?? null;
      return [{ start, end: back !== null && (within.end === null || compare(back, within.end, calendar) < 0) ? back : within.end }];
    });
    if (surfaced.length === 0) return [h];
    const series = cutOwnedSeries(h.series, h.featureId, surfaced, calendar);
    return series === undefined ? [] : [{ ...h, series }];
  });
  return next.length === after.length && next.every((h, i) => h === after[i]) ? after : next;
}

/**
 * 編集の前 `before` に上位領域と一緒に終わったままだった年へ、確定 `after` が足した歴史の錨を取り除く（先頭の注記）。編集で
 * 上位領域が戻った年に足したものは残す。該当がなければ `after` をそのまま返す。
 */
export function keepEndedRecords(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (before === after || !hasEndWithChildren(before) || !hasEndWithChildren(after)) return after;
  const was = existenceIndexOf(before, calendar);
  const changed = new Set(changedHistoryIds(before, after).filter((id) => endedWithParentIntervals(was, id).length > 0));
  if (changed.size === 0) return after;
  const seriesBefore = new Map(before.map((h) => [h.featureId, h.series]));
  const without = (endedOf: (id: FeatureId) => readonly TimeInterval[]): readonly FeatureHistory[] => {
    const next = after.map((h): FeatureHistory => {
      const old = changed.has(h.featureId) ? seriesBefore.get(h.featureId) : undefined;
      if (old === undefined) return h;
      const series = withoutAddedWithin(old, h.series, endedOf(h.featureId), calendar);
      return series === h.series ? h : { ...h, series };
    });
    return next.every((h, i) => h === after[i]) ? after : next;
  };
  const cleared = without((id) => endedWithParentIntervals(was, id));
  if (cleared === after) return after;
  // 足した歴史の錨を除いて読んだとき、編集の後も終わったままの年だけを対象にする。
  const now = existenceIndexOf(cleared, calendar);
  return without((id) => intersectIntervals(endedWithParentIntervals(was, id), endedWithParentIntervals(now, id), calendar));
}
