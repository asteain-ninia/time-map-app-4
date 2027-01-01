// 年の区間（始まりを含み、終わりを含まない区間の列）の足し引きと、歴史の錨の系列を区間の境で
// 分ける・切る関数。存在判定の決まりは持たない。循環参照になるので、`hierarchy/existence.ts` と
// `interval-edit.ts` は読み込まない。

import { createAnchor } from '../anchor';
import {
  effectiveEnd,
  normalizeSeries,
  resolveAt,
  withUniqueAnchorId,
  copyAnchorEntry,
  splitOffEntry,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { deriveAnchorId } from '../anchor-id';
import type { WriteReason } from '../anchor-write-reason';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, intervalsOverlap, isWithin } from '../time/normalized';
import type { TimePoint, TimeValue } from '../time/time-point';

/** 半開区間 [start, end)。`end === null` は「ずっと先まで」。 */
export interface TimeInterval {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
}

/** `a < b`（null は無限大）。 */
export function endsBefore(a: TimeValue | null, b: TimeValue | null, calendar: Calendar): boolean {
  if (a === null) return false;
  if (b === null) return true;
  return compare(a, b, calendar) < 0;
}

/** 系列が存在する区間（隣り合う区間はつなぐ）。 */
export function presenceOf(series: AnchorSeries, calendar: Calendar): readonly TimeInterval[] {
  const out: { start: TimePoint; end: TimePoint | null }[] = [];
  series.entries.forEach((entry, i) => {
    const end = effectiveEnd(series.entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) return;
    const last = out[out.length - 1];
    if (last !== undefined && last.end !== null && compare(last.end, entry.start, calendar) === 0) {
      last.end = end;
      return;
    }
    out.push({ start: entry.start, end });
  });
  return out;
}

/** `a` から `b` を引いた区間（どちらも昇順で重ならない区間の列）。 */
export function subtractIntervals(
  a: readonly TimeInterval[],
  b: readonly TimeInterval[],
  calendar: Calendar,
): readonly TimeInterval[] {
  const out: TimeInterval[] = [];
  for (const piece of a) {
    let pieces: TimeInterval[] = [piece];
    for (const cut of b) {
      const next: TimeInterval[] = [];
      for (const p of pieces) {
        // 重ならなければそのまま。
        if (!intervalsOverlap(p.start, p.end, cut.start, cut.end, calendar)) {
          next.push(p);
          continue;
        }
        if (compare(p.start, cut.start, calendar) < 0) next.push({ start: p.start, end: cut.start });
        if (cut.end !== null && endsBefore(cut.end, p.end, calendar)) next.push({ start: cut.end, end: p.end });
      }
      pieces = next;
    }
    out.push(...pieces);
  }
  return out;
}

/** 区間 [s, e) と区間の列が重なるか。 */
export function overlapsAny(
  s: TimePoint,
  e: TimePoint | null,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): boolean {
  return intervals.some((iv) => intervalsOverlap(s, e, iv.start, iv.end, calendar));
}

/** 時刻 t がどれかの区間に入るか。 */
export function insideAny(t: TimePoint, intervals: readonly TimeInterval[], calendar: Calendar): boolean {
  return intervals.some((iv) => isWithin(t, iv.start, iv.end, calendar));
}

/**
 * 系列を `t` で 2 つに分ける。条件は、`t` に効いている歴史の錨が `t` より前に始まり、`shouldSplit`
 * が真であること。後半は前半のコピーで、元の終わりを引き継ぐ。分けない場合は同じ系列を返す。
 * 歴史の錨を同じ内容のまま分ける処理はすべてこれを使う。`t` が暦に存在するかは調べない。
 *
 * `reason` は分ける理由で、後半が歴史の錨か二次錨かを決める（`anchor-write-reason.ts`）。`t` に
 * 始まる記録がもうあれば分けないので、もうある記録の印は変わらない。
 */
export function splitSeriesAt(
  series: AnchorSeries,
  ownerId: FeatureId,
  t: TimePoint,
  calendar: Calendar,
  reason: WriteReason,
  shouldSplit: (entry: AnchorEntry) => boolean = () => true,
): AnchorSeries {
  const r = resolveAt(series, t, calendar);
  if (r.kind !== 'present') return series;
  if (compare(r.entry.start, t, calendar) === 0) return series;
  if (!shouldSplit(r.entry)) return series;
  const copy = withUniqueAnchorId(
    series.entries,
    createAnchor(deriveAnchorId(ownerId, t), r.entry.anchor.snapshot),
  );
  const tail = splitOffEntry(reason, r.entry, copy, t, r.entry.end);
  return normalizeSeries([...series.entries, tail], calendar);
}

/** 区間の列の端の時刻（区間ごとに始まりと、あれば終わり。並べ替えない）。 */
export function boundariesOf(intervals: readonly TimeInterval[]): TimePoint[] {
  return intervals.flatMap((iv) => (iv.end === null ? [iv.start] : [iv.start, iv.end]));
}

/** 系列を `times` の順に {@link splitSeriesAt} で分ける。元の id は、前の側に残る。 */
export function splitSeriesAtTimes(
  series: AnchorSeries,
  ownerId: FeatureId,
  times: readonly TimePoint[],
  calendar: Calendar,
  reason: WriteReason,
  shouldSplit?: (entry: AnchorEntry) => boolean,
): AnchorSeries {
  return times.reduce((out, t) => splitSeriesAt(out, ownerId, t, calendar, reason, shouldSplit), series);
}

/**
 * 系列の `cuts` の区間で、地物を存在しない状態にする。区間の境界で分け、区間内を取り除く。残る
 * 最初の部分は元の id を持ち、2 つ目からは新しい id にする。残る部分の終わりが元と違えば、終わりを
 * 設定する。
 */
export function cutSeries(
  series: AnchorSeries,
  ownerId: FeatureId,
  cuts: readonly TimeInterval[],
  calendar: Calendar,
): AnchorSeries {
  if (cuts.length === 0) return series;
  const out: AnchorEntry[] = [];
  series.entries.forEach((entry, i) => {
    const end = effectiveEnd(series.entries, i, calendar);
    const pieces = subtractIntervals([{ start: entry.start, end }], cuts, calendar);
    pieces.forEach((piece, k) => {
      const sameEnd =
        piece.end === null ? end === null : end !== null && compare(piece.end, end, calendar) === 0;
      // 終わりの無い歴史の錨は、次の始まりで区切られている。次が切られて無くなるなら、その始まりを
      // 終わりとして書く。書かないと、その先まで続いてしまう。
      const next = series.entries[i + 1];
      const nextSurvives = next !== undefined && !insideAny(next.start, cuts, calendar);
      const keepOwnEnd = sameEnd && (entry.end !== null || next === undefined || nextSurvives);
      const pieceEnd = keepOwnEnd ? entry.end : piece.end;
      const anchor =
        k === 0
          ? entry.anchor
          : withUniqueAnchorId(
              [...series.entries, ...out],
              createAnchor(deriveAnchorId(ownerId, piece.start), entry.anchor.snapshot),
            );
      out.push(copyAnchorEntry(entry, anchor, piece.start, pieceEnd));
    });
  });
  return normalizeSeries(out, calendar);
}

export function mergeIntervals(intervals: readonly TimeInterval[], calendar: Calendar): readonly TimeInterval[] {
  const sorted = [...intervals].sort((a, b) => compare(a.start, b.start, calendar));
  const out: { start: TimePoint; end: TimePoint | null }[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && !endsBefore(last.end, iv.start, calendar)) {
      if (iv.end === null || endsBefore(last.end, iv.end, calendar)) last.end = iv.end;
      continue;
    }
    out.push({ start: iv.start, end: iv.end });
  }
  return out;
}

/** `featureId` の歴史の錨に、その地物が載っている区間。 */
export function featurePresence(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const entries = histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
  const intervals: TimeInterval[] = [];
  entries.forEach((entry, i) => {
    if (!entry.anchor.snapshot.features.some((f) => f.id === featureId)) return;
    const end = effectiveEnd(entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) return;
    intervals.push({ start: entry.start, end });
  });
  return mergeIntervals(intervals, calendar);
}

/** 区間の列どうしの重なり（どちらも昇順で重ならない列）。 */
export function intersectIntervals(
  a: readonly TimeInterval[],
  b: readonly TimeInterval[],
  calendar: Calendar,
): readonly TimeInterval[] {
  return subtractIntervals(a, subtractIntervals(a, b, calendar), calendar);
}

/**
 * 編集の前後で、入れ替わった・増えた・消えた系列。参照で比べる。並びは、`after` だけにあるもの、
 * `before` だけにあるものの順。持ち主の id で引いて比べると、同じ地物の系列が 2 本ある記録で、
 * 変えていないものまで数えてしまう。
 */
export function changedHistories(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
): readonly FeatureHistory[] {
  const inBefore = new Set(before);
  const inAfter = new Set(after);
  return [...after.filter((h) => !inBefore.has(h)), ...before.filter((h) => !inAfter.has(h))];
}

/** {@link changedHistories} の系列の持ち主（重複なし。並びは同じ）。 */
export function changedHistoryIds(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
): readonly FeatureId[] {
  return [...new Set(changedHistories(before, after).map((h) => h.featureId))];
}
