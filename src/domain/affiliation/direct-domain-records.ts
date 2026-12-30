// 直轄領の記録を、年の区間を指定して探す・切り取る・通常の最上位の地物に変換する関数群。存続期間の編集・合体
// （結合）・所属変更・削除された地物への参照の整理が使う。`interval-edit.ts` は読み込まない（循環参照を防ぐため）。
// 純粋関数。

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
  endedWithParentIntervals,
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

/**
 * `id`（自分の系列を持つ）が、`parentId` を親とする **印のある分け残し**（末端）として存在する区間（古い順・
 * 重ならない）。空なら、どの年にも `parentId` の分け残しではない。
 */
export function directDomainIntervalsOf(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  parentId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const own = histories.find((h) => h.featureId === id);
  return own === undefined ? [] : directDomainIntervalsIn(own.series, id, parentId, calendar);
}

/** {@link directDomainIntervalsOf} の、`id` 自身の系列 `series` を渡す形。 */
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
 * 直轄領 `featureId`（自分の系列を持つ）の記録のうち、`intervals` の中にあるものを、直轄領の印と所属を外した通常の
 * 最上位の地物にする（区間の境目で歴史の錨を分割し、区間の外は元のままにする）。変更がなければ `histories` をそのまま
 * 返す。純粋関数。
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
  const series = splitSeriesAtTimes(history.series, featureId, boundariesOf(intervals), calendar, markedHere);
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
 * 上位領域 `parentId` の直轄領の記録が、直轄領または解散の年の地物として存在すると判定される年
 * （`hierarchy/existence.ts` の規則 3 の (a)・(c)）。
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
 * 直轄領 `id`（自分の系列を持つ）について、`parentId` の直轄領として登録されている記録を、`intervals` の区間内だけ
 * 削除する（区間の外と、別の上位領域の下や最上位にあった記録は変更しない）。持ち主が載る歴史の錨が残らなければ、
 * 履歴ごと削除する。合体（結合）で消える地物と結果地物の直轄領の処理（`editing/apply-merge-proposal.ts`）から
 * 呼ばれる。削除対象が無ければ `histories` をそのまま返す。純粋関数。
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
 * 上位領域 `parentId` の直轄領（自身の系列を持ち、いずれかの年に `parentId` を指す印がある末端地物）をすべて探し、
 * それぞれを `intervals` の範囲内だけ切る（{@link cutDirectDomainWithin}）。合体（結合）で消える地物の、
 * 存在しなくなる区間の直轄領を一緒に削除する（`editing/apply-merge-proposal.ts` の手順 2c。B345）。純粋関数。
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
 * `parentId` の直轄領として存在する系列ごとに、`select` が選んだ区間を切る（`only` を渡すと、その地物だけを
 * 対象にする）。系列は配列を 1 回だけ走査して読む（5,000 件で、地物ごとに配列の先頭から探し直すと 0.1 秒を超える。
 * B177）。同じ持ち主の系列が 2 本ある壊れた記録では、2 本目を処理する際にも、切った後の配列にある先の系列を参照する
 * （{@link cutDirectDomainWithin} が切る系列と同じ）。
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
 * 上位領域 `parentId` の直轄領の記録のうち、確定前の記録 `before` で直轄領が存在しなかった年の分（上位領域がまだ
 * 始まっていない年など。解散の年は存在するため含まれない）を削除する。上位領域がすべての年から消えるときと、直轄領が
 * 別の場所へ移るときに、存在しなかった年へ通常の面情報として現れないようにするためである。どの年にも存在しなかった
 * 直轄領は変更しない（削除すると地物ごと無くなるため）。`only` を指定すると、ほかの場所へ移るその直轄領だけを扱う。
 * 純粋関数。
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
    // 移る直轄領が上位領域と一緒に終わったままの年は、終わりを消せばまた存在するので切らない。
    const ended = only === undefined ? [] : endedWithParentIntervals(existenceIndexOf(before, calendar), id);
    const dormant = subtractIntervals(subtractIntervals(marked, live, calendar), ended, calendar);
    if (dormant.length === 0) return [];
    // 存在していた年の記録が、先にほかの上位領域へ付け替えられていることがあるため、前の記録でも
    // 確認する。
    const existsElsewhere =
      intersectIntervals(marked, live, calendar).length > 0 ||
      subtractIntervals(featurePresence(out, id, calendar), dormant, calendar).length > 0 ||
      existenceIntervals(existenceIndexOf(before, calendar), id).length > 0;
    return existsElsewhere ? dormant : [];
  }, only);
}

/**
 * `at` の時点で直轄領である地物 `ids` の、存在しなかった年の記録（{@link cutDormantDirectDomainRecords}）を切る。
 * 所属変更と合体（結合）で直轄領がほかの上位領域の下へ移る前や消える前に実行し、存在しなかった年に面として
 * 現れないようにする。純粋関数。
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
 * 上位領域 `parentId` の記録がすべて無くなるとき、その直轄領の記録もあわせて削除する。確定前の記録 `before` で解散の
 * 年だった分は、通常の地物として存在していたため残す（印は参照の整理 `scrubReferencesToVanished` が外す）。
 * 純粋関数。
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
