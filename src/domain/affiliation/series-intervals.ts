// 年の区間（半開区間の列）の加減算と、歴史の錨の系列を区間の境目で分割する・切り取るための関数群。存続期間の編集・
// 所属変更・存在の読み取り（`hierarchy/existence.ts`）から使われる。存在するかどうかの規則は持たないため、
// `hierarchy/existence.ts` も `interval-edit.ts` も読み込まない（読み込むと循環参照になる）。純粋関数。

import { createAnchor } from '../anchor';
import {
  createAnchorEntry,
  effectiveEnd,
  normalizeSeries,
  resolveAt,
  withUniqueAnchorId,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { deriveAnchorId } from '../anchor-id';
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
 * 系列を時刻 `t` で 2 つに分割する（`t` で有効な歴史の錨が `t` より前に始まっていて、`shouldSplit` が
 * 真のときだけ）。後半は前半のコピーで、**前半の終わりを引き継ぐ**（終わりのある錨を分割しても、後半がその
 * 終わりより先へ続かない）。錨を同じ内容のまま分割する処理はすべてこれを使う（集約地物の空の区間を末端地物にする
 * 処理 `aggregate-leaf-period.ts`、競合解決で削りを止める年 `ui/consistency-resolution.ts` など。開発ガイド §
 * 5.44）。時刻が暦に無いかどうかは確認しない（呼び出し元は記録や検出から得た時刻を渡す）。分割しない場合は同じ
 * 系列を返す。
 */
export function splitSeriesAt(
  series: AnchorSeries,
  ownerId: FeatureId,
  t: TimePoint,
  calendar: Calendar,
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
  const tail = createAnchorEntry(copy, t, r.entry.end);
  return normalizeSeries([...series.entries, tail], calendar);
}

/** 区間の列の端の時刻（区間ごとに始まりと、あれば終わり。並べ替えない）。 */
export function boundariesOf(intervals: readonly TimeInterval[]): TimePoint[] {
  return intervals.flatMap((iv) => (iv.end === null ? [iv.start] : [iv.start, iv.end]));
}

/** 系列を `times` の順に {@link splitSeriesAt} で割る（`t` をまたぐ錨の id は前の片に残る）。 */
export function splitSeriesAtTimes(
  series: AnchorSeries,
  ownerId: FeatureId,
  times: readonly TimePoint[],
  calendar: Calendar,
  shouldSplit?: (entry: AnchorEntry) => boolean,
): AnchorSeries {
  return times.reduce((out, t) => splitSeriesAt(out, ownerId, t, calendar, shouldSplit), series);
}

// --- 区間を指定して居なくする ------------------------------------------------------

/**
 * 系列の `cuts` の区間で、その地物を存在しない状態にする（歴史の錨を区間の境目で分割し、区間内の
 * 部分を取り除く）。残る部分の最初の断片は元の錨の id を保ち、2 つ目以降はコピーに一意な id を
 * 振る。残る部分の終わりが元の有効な終わりと異なる場合は、明示的に終わりを設定する（そこに
 * 途切れができる）。純粋関数。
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
      // 終わりの無い歴史の錨は、次の錨の始まりで区切られている。次の錨が切り取られて無くなるなら、
      // その始まりを明示的な終わりとして設定する（設定しないと、残る錨がその先まで続いてしまう）。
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
      out.push(createAnchorEntry(anchor, piece.start, pieceEnd));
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
 * 編集の前 `before` と後 `after` で入れ替わった・増えた・消えた系列を返す（**参照で比較する**。編集で変更されなかった
 * 系列は同じ参照のまま返る）。順序は `after` にあって `before` にない系列、続いて `before` にあって `after` にない
 * 系列。編集前後の系列を比較する箇所はすべてこれを使う（開発ガイド §5.44）。持ち主の id で引いて比較すると、同じ
 * 地物の系列が 2 本ある記録で、変更していない系列まで入れ替わったと数えてしまう。
 */
export function changedHistories(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
): readonly FeatureHistory[] {
  const inBefore = new Set(before);
  const inAfter = new Set(after);
  return [...after.filter((h) => !inBefore.has(h)), ...before.filter((h) => !inAfter.has(h))];
}

/** {@link changedHistories} の系列の持ち主（重なりなし。並びは同じ）。 */
export function changedHistoryIds(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
): readonly FeatureId[] {
  return [...new Set(changedHistories(before, after).map((h) => h.featureId))];
}
