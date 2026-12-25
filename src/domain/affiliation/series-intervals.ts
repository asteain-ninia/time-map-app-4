// 年の区間（半開区間の列）の足し引きと、歴史の錨の系列を区間の境目で割る・切る道具。存続期間の編集・所属変更・
// 存在の読み取り（`hierarchy/existence.ts`）が使う。存在するかどうかの決まりは持たないので、`hierarchy/existence.ts` も
// `interval-edit.ts` も読み込まない（読み込むと循環する）。純粋。

import { createAnchor } from '../anchor';
import {
  continuousRunOf,
  createAnchorEntry,
  effectiveEnd,
  normalizeSeries,
  resolveAt,
  withUniqueAnchorId,
  type AnchorEntry,
  type AnchorSeries,
  type RejectReason,
  type SeriesResult,
} from '../anchor-series';
import { deriveAnchorId } from '../anchor-id';
import type { AnchorId, FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, intervalsOverlap, isWithin } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

/** 半開区間 [start, end)。`end === null` は「ずっと先まで」。 */
export interface TimeInterval {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
}

/** `a < b`（null は無限大）。 */
export function endsBefore(a: TimePoint | null, b: TimePoint | null, calendar: Calendar): boolean {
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
 * 系列を時刻 `t` で 2 つに割る（`t` に効いている錨が `t` より前に始まっていて、`shouldSplit` が真のときだけ）。
 * 後ろの片は前の片の写しで、**前の片の終わりを引き継ぐ**（終わりのある錨を割っても、後ろの片がその終わりより
 * 先へ続かない）。錨を同じ中身のまま割る所はどこもこれを使う（集約地物の空の区間を末端地物にする処理
 * `aggregate-leaf-period.ts`、競合の解決で削りを止める年 `ui/consistency-resolution.ts` など。開発ガイド §5.44）。
 * 時刻が暦に無いかは確かめない（呼び手は記録や検出から取った時刻を渡す）。割らなければ同じ系列を返す。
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

// --- 記録の続き（途切れ）と、区間を指定して居なくする --------------------------------
// （途切れの定義と、続きの範囲を求める 2 本は `anchor-series.ts` の `hasGapAfter`・`continuousRunOf`）

/**
 * 系列の `cuts` の区間で、その地物を居なくする（錨を区間の境目で割り、区間の中の部分は落とす）。
 * 残る部分の最初の片は元の錨の id を保ち、2 つ目からの片は写しに一意な id を振る。残る片の
 * 終わりが元の効く終わりと違えば、明示の終わりを打つ（＝そこに途切れができる）。純粋。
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
      // 終わりの無い錨は次の錨の始まりで区切られている。次の錨が切り取られて居なくなるなら、
      // その始まりを明示の終わりとして打つ（打たないと、残る錨が先まで続いてしまう）。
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

/**
 * **「この年で終了する」**（増分 7 の手直し 3 回目 / 再検証 #2）: `at` に効いている錨から
 * 先の、**途切れずに続いている記録をまとめて**終わらせる。再び現れるのは、途切れ（その地物が
 * 居ない年）を挟んだ後に始まる記録だけ。`anchorId` はその年に効いている錨（呼び手の確認用）。
 * 続きの始まりで終わらせる（何も残らない）のは断る（`endNotAfterStart`）。
 */
export function endRunAt(
  series: AnchorSeries,
  ownerId: FeatureId,
  anchorId: AnchorId,
  at: TimePoint,
  calendar: Calendar,
): SeriesResult {
  const result = endRunInterval(series, anchorId, at, calendar);
  if (!result.ok) return result;
  return { ok: true, series: cutSeries(series, ownerId, [result.interval], calendar) };
}

/** Validate the end operation's cut without rewriting histories or shapes. */
export function endRunInterval(
  series: AnchorSeries, anchorId: AnchorId, at: TimePoint, calendar: Calendar,
): { readonly ok: true; readonly interval: TimeInterval } | { readonly ok: false; readonly reason: RejectReason } {
  const index = series.entries.findIndex((e) => e.anchor.id === anchorId);
  if (index < 0) return { ok: false, reason: { code: 'anchorNotFound', id: anchorId } };
  const { first, last } = continuousRunOf(series.entries, index, calendar);
  const runStart = series.entries[first]?.start;
  if (runStart === undefined || compare(at, runStart, calendar) <= 0) {
    return { ok: false, reason: { code: 'endNotAfterStart' } };
  }
  const runEnd = effectiveEnd(series.entries, last, calendar);
  if (runEnd !== null && compare(at, runEnd, calendar) >= 0) {
    return { ok: false, reason: { code: 'endBeyondNextEnd' } };
  }
  return { ok: true, interval: { start: at, end: runEnd } };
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

/** 全部の系列のどこかで `featureId` が居る区間（どの系列に書かれた記録も数える。揃った記録では自分の系列だけ）。 */
export function featurePresence(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const intervals: TimeInterval[] = [];
  for (const h of histories) {
    h.series.entries.forEach((entry, i) => {
      if (!entry.anchor.snapshot.features.some((f) => f.id === featureId)) return;
      const end = effectiveEnd(h.series.entries, i, calendar);
      if (end !== null && compare(entry.start, end, calendar) >= 0) return;
      intervals.push({ start: entry.start, end });
    });
  }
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
 * 編集の前 `before` と後 `after` で入れ替わった・増えた・消えた系列（**参照で比べる**。編集が触らなかった系列は同じ参照の
 * まま返る）。`after` にあって `before` に無い系列、続いて `before` にあって `after` に無い系列の順。編集の前後の系列を
 * 比べる所はどこもこれを使う（開発ガイド §5.44）。持ち主の id で引いて比べると、同じ地物の系列が 2 本ある記録で、
 * 触っていない系列まで入れ替わったと数える。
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
