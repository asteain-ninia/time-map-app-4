// 解散の年（上位領域が終わった後の年）の直轄領を、利用者が選んで直す確定の入口。
//
// 解散の年の直轄領は、記録では直轄領のまま上位領域を指し、読む側（`hierarchy/existence.ts` の決まり 3 の (c)）が、印と
// 所属の無いふつうの最上位の地物と読む。直す確定は、その年から先の記録を、読んでいる姿のとおりふつうの地物にしてから書く。
// 上位領域が後の年に戻るなら、戻る年から先は直轄領のままにして、直した中身も持ち込まない（所有者の原則 2026-12-24
// 「触っていない歴史の錨に影響を与えない」）。隣の面情報と共有する境も、戻る年から直轄領と一緒に元へ戻る。
//
// 直轄領を選ばない確定（隣の頂点を動かす・重なりの解決で削る・上位領域の編集）は、ここを通らず、記録を直轄領のまま残す。
// 純粋。

import { createAnchorEntry, effectiveEnd, normalizeSeries, withUniqueAnchorId, type AnchorEntry, type AnchorSeries, type SeriesResult } from '../anchor-series';
import { recordInSeriesAt } from '../editing/containing-history';
import { isDirectDomainLeaf } from '../feature';
import { directDomainReading, existenceIndexOf, type ExistenceIndex } from '../hierarchy/existence';
import type { AnchorId, FeatureId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { appendSnapMarks, sameSnapMark, type SnapMark } from '../snap-mark';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { cutOwnedSeries, cutSeries, endRunAt, endRunInterval, insideAny, intersectIntervals, releaseDirectDomainWithin, splitSeriesAt } from './interval-edit';

/** `at` に解散の年の地物として居る直轄領の、上位領域が戻って直轄領に戻る年（戻らなければ `returnsAt` は null）。 */
export interface DissolvedStay {
  readonly returnsAt: TimePoint | null;
}

/** 地物 `id` が `at` に解散の年の直轄領なら {@link DissolvedStay}、そうでなければ undefined。 */
export function dissolvedStayAt(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): DissolvedStay | undefined {
  const own = histories.find((h) => h.featureId === id);
  const record = own === undefined ? undefined : recordInSeriesAt(own.series, id, at, calendar)?.feature;
  if (record === undefined || !isDirectDomainLeaf(record)) return undefined;
  return dissolvedStayIn(existenceIndexOf(histories, calendar), id, at);
}

/** {@link dissolvedStayAt} を、記録の索引から引く（画面の予告が使う）。 */
export function dissolvedStayIn(index: ExistenceIndex, id: FeatureId, at: TimePoint): DissolvedStay | undefined {
  const { attached, released } = directDomainReading(index, id);
  if (!insideAny(at, released, index.calendar)) return undefined;
  return { returnsAt: attached.find((iv) => compare(iv.start, at, index.calendar) > 0)?.start ?? null };
}

/**
 * 地物 `ids` のうち `at` に解散の年の直轄領であるものの記録を、`at` から上位領域が戻る年の手前まで、ふつうの最上位の
 * 地物にする。当てはまるものが無ければ `histories` をそのまま返す。
 */
export function releaseDissolvedAt(
  histories: readonly FeatureHistory[],
  ids: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  return ids.reduce((state, id) => {
    const stay = dissolvedStayAt(state, id, at, calendar);
    if (stay === undefined) return state;
    const { released } = directDomainReading(existenceIndexOf(state, calendar), id);
    const within = intersectIntervals(released, [{ start: at, end: stay.returnsAt }], calendar);
    return releaseDirectDomainWithin(state, id, within, calendar);
  }, histories);
}

/**
 * 地物 `id` を `at` の年に直す確定 `commit` を通す。`id` が `at` に解散の年の直轄領なら、記録をふつうの地物にしてから
 * 渡し（{@link releaseDissolvedAt}）、上位領域が戻る年から先の全部の記録を確定の前のままに戻す。
 */
export function editDissolvedAt(
  root: DomainProject,
  id: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  commit: (root: DomainProject) => DomainProject,
): DomainProject {
  const stay = dissolvedStayAt(root.histories, id, at, calendar);
  if (stay === undefined) return commit(root);
  const released: DomainProject = { ...root, histories: releaseDissolvedAt(root.histories, [id], at, calendar) };
  const edited = commit(released);
  if (edited === released) return root;
  if (stay.returnsAt === null) return edited;
  const histories = keepFrom(released.histories, edited.histories, stay.returnsAt, calendar);
  return edited.snapMarks === undefined || edited.snapMarks === root.snapMarks
    ? { ...edited, histories }
    : { ...edited, histories, snapMarks: withUndoneRenames(root.snapMarks ?? [], edited.snapMarks, stay.returnsAt, calendar) };
}

/**
 * 「この年で終了する」の系列の編集。解散の年の直轄領なら、上位領域が戻って直轄領に戻る年の手前までを終わらせ、戻った後の
 * 直轄領は残す。ほかは {@link endRunAt} と同じ（途切れずに続く記録をまとめて終わらせる）。
 */
export function endHereAt(
  histories: readonly FeatureHistory[],
  series: AnchorSeries,
  featureId: FeatureId,
  anchorId: AnchorId,
  at: TimePoint,
  calendar: Calendar,
): SeriesResult {
  const run = endRunInterval(series, anchorId, at, calendar);
  const returnsAt = dissolvedStayAt(histories, featureId, at, calendar)?.returnsAt ?? null;
  if (!run.ok || returnsAt === null || !insideAny(returnsAt, [run.interval], calendar)) {
    return endRunAt(series, featureId, anchorId, at, calendar);
  }
  return { ok: true, series: cutSeries(series, featureId, [{ start: at, end: returnsAt }], calendar) };
}

/** `from` から先の記録を `before` のとおりに、それより前を `after` のとおりにした記録。 */
function keepFrom(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  from: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const tailOf = (h: FeatureHistory): readonly AnchorEntry[] =>
    splitSeriesAt(h.series, h.featureId, from, calendar).entries.filter((e) => compare(e.start, from, calendar) >= 0);
  const was = new Map(before.map((h) => [h.featureId, h] as const));
  const out: FeatureHistory[] = [];
  for (const h of after) {
    const old = was.get(h.featureId);
    was.delete(h.featureId);
    if (old === h || (old !== undefined && sameRecords(tailOf(old), tailOf(h), calendar))) {
      out.push(h);
      continue;
    }
    const head = cutOwnedSeries(h.series, h.featureId, [{ start: from, end: null }], calendar)?.entries ?? [];
    const entries = [...head];
    for (const e of old === undefined ? [] : tailOf(old)) {
      entries.push(createAnchorEntry(withUniqueAnchorId(entries, e.anchor), e.start, e.end));
    }
    if (entries.length > 0) out.push({ featureId: h.featureId, series: joined(entries, calendar) });
  }
  for (const old of was.values()) {
    const tail = tailOf(old);
    if (tail.length > 0) out.push({ featureId: old.featureId, series: { entries: tail } });
  }
  return out;
}

/** 次の歴史の錨の始まりで終わる記録には、終わりを書かない（ほかの確定と同じ形）。 */
function joined(entries: readonly AnchorEntry[], calendar: Calendar): AnchorSeries {
  const next = (i: number): AnchorEntry | undefined => entries[i + 1];
  return normalizeSeries(entries.map((e, i) => {
    const following = next(i);
    return e.end !== null && following !== undefined && compare(e.end, following.start, calendar) === 0
      ? createAnchorEntry(e.anchor, e.start, null)
      : e;
  }), calendar);
}

/** 2 つの記録の並びが同じ年に同じ中身を持つか（中身は同じ物かで比べる。違うと答えても、前のとおりに書くだけで済む）。 */
function sameRecords(a: readonly AnchorEntry[], b: readonly AnchorEntry[], calendar: Calendar): boolean {
  return a.length === b.length && a.every((x, i) => {
    const y = b[i]!;
    const [p, q] = [effectiveEnd(a, i, calendar), effectiveEnd(b, i, calendar)];
    if (compare(x.start, y.start, calendar) !== 0) return false;
    if (p === null || q === null ? p !== q : compare(p, q, calendar) !== 0) return false;
    const [s, t] = [x.anchor.snapshot, y.anchor.snapshot];
    return s === t || (s.features.length === t.features.length && s.features.every((f, k) => f === t.features[k]) &&
      s.vertices.byId.size === t.vertices.byId.size &&
      [...s.vertices.byId].every(([id, v]) => t.vertices.byId.get(id) === v));
  });
}

/** 確定が `from` より前の年に残した頂点の番号の付け替えを、`from` の年に元の番号へ戻す書き置きの列。`from` からは前のまま。 */
function withUndoneRenames(
  before: readonly SnapMark[],
  after: readonly SnapMark[],
  from: TimePoint,
  calendar: Calendar,
): readonly SnapMark[] {
  const earlier = (m: SnapMark): boolean => compare(m.at, from, calendar) < 0;
  const undone = after
    .filter((m) => earlier(m) && m.trackedBefore === null && !before.some((b) => sameSnapMark(b, m, calendar)))
    .map((m): SnapMark => ({ at: from, from: m.to, to: m.from, trackedBefore: null }));
  return appendSnapMarks([...after.filter(earlier), ...before.filter((m) => !earlier(m))], undone, calendar);
}
