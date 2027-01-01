// 直轄領の記録を、年の区間で探す・切る・ふつうの最上位の地物に直す。循環参照になるので、
// `interval-edit.ts` は読み込まない。

import { createAnchorSnapshot } from '../anchor';
import {
  effectiveEnd,
  normalizeSeries,
  resolveAt,
  withEntrySnapshot,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { seriesCarriesOwner } from '../editing/ownerless-history';
import { isDirectDomainLeaf, withVanishedParentDetached } from '../feature';
import {
  aggregateRecordIntervals,
  dissolvedIntervalsOf,
  existenceIndexOf,
  existenceIntervals,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import {
  boundariesOf,
  cutSeries,
  featurePresence,
  insideAny,
  intersectIntervals,
  mergeIntervals,
  splitSeriesAtTimes,
  subtractIntervals,
  type TimeInterval,
} from './series-intervals';

/** `id` が、`parentId` の直轄領である区間（古い順。重ならない）。 */
export function directDomainIntervalsOf(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  parentId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const own = histories.find((h) => h.featureId === id);
  return own === undefined ? [] : directDomainIntervalsIn(own.series, id, parentId, calendar);
}

/** {@link directDomainIntervalsOf} の、系列 `series` を渡す形。 */
export function directDomainIntervalsIn(
  series: AnchorSeries,
  id: FeatureId,
  parentId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const out: TimeInterval[] = [];
  series.entries.forEach((entry, i) => {
    const marked = entry.anchor.snapshot.features.some(
      (f) => f.id === id && isDirectDomainLeaf(f) && f.parentId === parentId,
    );
    if (!marked) return;
    const end = effectiveEnd(series.entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) return;
    out.push({ start: entry.start, end });
  });
  return out.length === 0 ? out : mergeIntervals(out, calendar);
}

/**
 * 直轄領 `featureId` の、`intervals` の中の記録を、印と所属を外したふつうの最上位の地物にする。
 * 区間の境で歴史の錨を分け、外は元のまま残す。変わらなければ `histories` をそのまま返す。
 */
export function releaseDirectDomainWithin(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const index = histories.findIndex((h) => h.featureId === featureId);
  const history = index >= 0 ? histories[index] : undefined;
  if (history === undefined || intervals.length === 0) return histories;
  const markedHere = (entry: AnchorEntry): boolean =>
    entry.anchor.snapshot.features.some((f) => f.id === featureId && isDirectDomainLeaf(f));
  const series = splitSeriesAtTimes(history.series, featureId, boundariesOf(intervals), calendar, 'directDomainRecord', markedHere);
  let changed = false;
  const entries = series.entries.map((entry) => {
    if (!insideAny(entry.start, intervals, calendar) || !markedHere(entry)) return entry;
    changed = true;
    return withEntrySnapshot(
      entry,
      createAnchorSnapshot(
        entry.anchor.snapshot.features.map((f) => (f.id === featureId ? withVanishedParentDetached(f) : f)),
        entry.anchor.snapshot.vertices,
      ),
    );
  });
  if (!changed) return histories;
  return histories.map((h, i) => (i === index ? { featureId, series: normalizeSeries(entries, calendar) } : h));
}

/**
 * 上位領域 `parentId` の直轄領の記録が、直轄領か、上位領域が終わった後の地物として存在する
 * 年（`hierarchy/existence.ts`）。
 */
export function directDomainYearsOf(index: ExistenceIndex, parentId: FeatureId): readonly TimeInterval[] {
  return mergeIntervals(
    [...aggregateRecordIntervals(index, parentId), ...dissolvedIntervalsOf(index, parentId)],
    index.calendar,
  );
}

/** 呼び手が選んだ区間を切り、持ち主が残らない系列は落とす。 */
export function cutOwnedSeries(
  series: AnchorSeries, id: FeatureId, cuts: readonly TimeInterval[], calendar: Calendar,
): AnchorSeries | undefined {
  const cut = cutSeries(series, id, cuts, calendar);
  return seriesCarriesOwner(cut, id) ? cut : undefined;
}

/**
 * 直轄領 `id` の、`parentId` の直轄領である記録を、`intervals` の中だけ切る。別の上位領域の
 * 下や、最上位だった記録は変えない。地物の載る歴史の錨が残らなければ、系列ごと消す。
 * 変わらなければ `histories` をそのまま返す。
 */
export function cutDirectDomainWithin(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  parentId: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const cuts = intersectIntervals(intervals, directDomainIntervalsOf(histories, id, parentId, calendar), calendar);
  if (cuts.length === 0) return histories;
  const i = histories.findIndex((h) => h.featureId === id);
  const h = i >= 0 ? histories[i] : undefined;
  if (h === undefined) return histories;
  const cut = cutOwnedSeries(h.series, id, cuts, calendar);
  return cut === undefined
    ? histories.filter((_, k) => k !== i)
    : histories.map((x, k) => (k === i ? { featureId: id, series: cut } : x));
}

/**
 * 上位領域 `parentId` の直轄領を全部探し、`intervals` の中だけ切る
 * （{@link cutDirectDomainWithin}）。合体で消える地物の直轄領を一緒に消すのに使う。
 */
export function cutDirectDomainsOf(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  return cutMarkedDomains(histories, parentId, calendar, () => intervals);
}

/**
 * `parentId` の直轄領である系列ごとに、`select` が選んだ区間を切る。`only` を渡すと、
 * その地物だけを対象にする。地物ごとに配列の先頭から探すと遅いので、1 回の走査で済ませる。
 * 同じ地物の系列が 2 本ある記録では、{@link cutDirectDomainWithin} と同じ先の系列を使う。
 */
function cutMarkedDomains(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  calendar: Calendar,
  select: (marked: readonly TimeInterval[], id: FeatureId, current: readonly FeatureHistory[]) => readonly TimeInterval[],
  only?: FeatureId,
): readonly FeatureHistory[] {
  let out = histories;
  const seen = new Set<FeatureId>();
  for (const { featureId: id, series } of histories) {
    if (id === parentId || (only !== undefined && id !== only)) continue;
    const marked = seen.has(id)
      ? directDomainIntervalsOf(out, id, parentId, calendar)
      : directDomainIntervalsIn(series, id, parentId, calendar);
    seen.add(id);
    if (marked.length === 0) continue;
    const cuts = select(marked, id, out);
    if (cuts.length > 0) out = cutDirectDomainWithin(out, id, parentId, cuts, calendar);
  }
  return out;
}

/**
 * 上位領域 `parentId` の直轄領の記録のうち、確定の前 `before` に存在しなかった年の
 * 分（上位領域がまだ始まっていない年など）を切る。上位領域が全部の年から消えるときや、
 * 直轄領がほかへ移るときに、その年にふつうの面として現れるのを防ぐ。
 *
 * どの年にも存在しなかった直轄領は、切ると地物ごと無くなるので変えない。`only` を渡すと、
 * その直轄領だけを切る。
 */
export function cutDormantDirectDomainRecords(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  parentId: FeatureId,
  calendar: Calendar,
  only?: FeatureId,
): readonly FeatureHistory[] {
  let years: readonly TimeInterval[] | undefined;
  return cutMarkedDomains(after, parentId, calendar, (marked, id, out) => {
    const live = years ??= directDomainYearsOf(existenceIndexOf(before, calendar), parentId);
    const dormant = subtractIntervals(marked, live, calendar);
    if (dormant.length === 0) return [];
    // 存在していた年の記録が、もうほかの上位領域へ付け替えられていることがあるので、前の記録でも
    // 調べる。
    const existsElsewhere =
      intersectIntervals(marked, live, calendar).length > 0 ||
      subtractIntervals(featurePresence(out, id, calendar), dormant, calendar).length > 0 ||
      existenceIntervals(existenceIndexOf(before, calendar), id).length > 0;
    return existsElsewhere ? dormant : [];
  }, only);
}

/**
 * `at` に直轄領である `ids` の、存在しなかった年の記録を切る
 * （{@link cutDormantDirectDomainRecords}）。所属変更と合体で、直轄領がほかへ移る前か消える前に
 * 使う。
 */
export function cutDormantRecordsOfMoved(
  histories: readonly FeatureHistory[],
  ids: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  return ids.reduce((state, id) => {
    const own = state.find((h) => h.featureId === id);
    const r = own === undefined ? undefined : resolveAt(own.series, at, calendar);
    const self = r?.kind === 'present' ? r.entry.anchor.snapshot.features.find((f) => f.id === id) : undefined;
    if (self?.parentId === undefined || !isDirectDomainLeaf(self)) return state;
    return cutDormantDirectDomainRecords(state, state, self.parentId, calendar, id);
  }, histories);
}

/**
 * 上位領域 `parentId` の記録が全部無くなるとき、その直轄領の記録も消す。上位領域が終わった後の
 * 年の分は、ふつうの地物として存在していたので残す。印は `scrubReferencesToVanished` が外す。
 */
export function dropDirectDomainRecordsOf(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const dissolved = dissolvedIntervalsOf(existenceIndexOf(before, calendar), parentId);
  return histories.flatMap((h) => {
    const cuts = subtractIntervals(directDomainIntervalsIn(h.series, h.featureId, parentId, calendar), dissolved, calendar);
    if (cuts.length === 0) return [h];
    const series = cutOwnedSeries(h.series, h.featureId, cuts, calendar);
    return series === undefined ? [] : [{ featureId: h.featureId, series }];
  });
}
