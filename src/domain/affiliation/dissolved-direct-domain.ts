// 解散の年（上位領域が終わった後の年）の直轄領を、利用者が選んで直す確定の入口。
//
// 解散の年の直轄領は、記録では直轄領のまま上位領域を指し、読む側（`hierarchy/existence.ts` の決まり 3 の (c)）が、印と
// 所属の無いふつうの最上位の地物と読む。直す確定は、その年から先の記録を、読んでいる姿のとおりふつうの地物にしてから書く。
// 直轄領が後の年にまた直轄領の記録で存在するなら（上位領域が戻る・別の上位領域の直轄領になる・途切れた後に戻る）、
// その年から先は直轄領のままにして、直した中身も持ち込まない（所有者の原則 2026-12-24「触っていない歴史の錨に影響を
// 与えない」）。隣の面情報と共有する境も、その年から直轄領と一緒に元へ戻る。
//
// 直した後の記録は印の無いふつうの地物なので、止まる年は、その年の記録の印からは引かない。同じ地物をもう一度直すときも、
// 1 回目と同じ年で止める（`dissolvedStayIn`）。
//
// 直轄領を選ばない確定（隣の頂点を動かす・重なりの解決で削る・上位領域の編集）は、ここを通らず、記録を直轄領のまま残す。
// 純粋。

import { createAnchorEntry, effectiveEnd, hasGapAfter, normalizeSeries, setEnd, withUniqueAnchorId, type AnchorEntry, type AnchorSeries, type SeriesResult } from '../anchor-series';
import { directDomainReading, dissolvedIntervalsOf, existenceIndexOf, type ExistenceIndex } from '../hierarchy/existence';
import type { AnchorId, FeatureId, VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { appendSnapMarks, type SnapMark } from '../snap-mark';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { cutOwnedSeries, releaseDirectDomainWithin } from './direct-domain-records';
import {
  cutSeries,
  insideAny,
  intersectIntervals,
  splitSeriesAt,
} from './series-intervals';

/** `at` に解散の年の地物として居る直轄領を直すときの、直した中身が止まる年。 */
export interface DissolvedStay {
  /**
   * `at` より後で、直轄領の記録がまた存在する最初の年（上位領域が戻る・別の上位領域の直轄領になる・途切れた後に解散の年の
   * 地物として戻る）。無ければ null。どの上位領域の直轄領かは問わないので、「上位領域の直轄領に戻る年」とは別のもの
   * （`interval-edit.ts` の `planEnding`）。
   */
  readonly stopsAt: TimePoint | null;
}

/** 地物 `id` が `at` に解散の年の直轄領か、それを直した後の地物なら {@link DissolvedStay}、そうでなければ undefined。 */
export function dissolvedStayAt(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): DissolvedStay | undefined {
  return dissolvedStayIn(existenceIndexOf(histories, calendar), id, at);
}

/**
 * {@link dissolvedStayAt} を、記録の索引から引く（確定も画面の予告も、この 1 本で答える）。答えるのは次の 2 つ。
 * - `at` の記録が、解散の年の直轄領（印のある記録）。
 * - `at` の記録が、解散の年の直轄領を直した後のふつうの地物で、後の年にまた直轄領の記録で存在する
 *   （{@link editedWhileDissolved}）。
 */
export function dissolvedStayIn(index: ExistenceIndex, id: FeatureId, at: TimePoint): DissolvedStay | undefined {
  const { calendar } = index;
  const { attached, released } = directDomainReading(index, id);
  const starts = [...attached, ...released].map((iv) => iv.start).filter((start) => compare(start, at, calendar) > 0);
  const stopsAt = starts.reduce<TimePoint | null>((a, b) => (a !== null && compare(a, b, calendar) <= 0 ? a : b), null);
  if (insideAny(at, released, calendar)) return { stopsAt };
  return stopsAt !== null && editedWhileDissolved(index, id, at) ? { stopsAt } : undefined;
}

/**
 * `at` の記録が、解散の年の直轄領を直してできた記録か。直した後の記録には印が無いので、次の形で見分ける: `at` の記録が印の
 * 無い記録で、そこから古いほうへ途切れずに続く印の無い記録の、最初の年に、地物 `id` の直轄領の記録が指す上位領域のどれかが
 * 解散している（直す確定は、解散の年から印の無い記録を書き始める）。
 *
 * 印の無い記録の後の年に直轄領の記録があるだけの地物には答えない。印の無い記録が解散より前の年から続いている地物（上位領域の
 * 居る年に外へ移した直轄領など）は、解散の年に直したものではないので、編集はほかの地物と同じく後の年へ続く。
 */
function editedWhileDissolved(index: ExistenceIndex, id: FeatureId, at: TimePoint): boolean {
  const { calendar } = index;
  const spans = [...(index.spansOf.get(id) ?? [])].sort((a, b) => compare(a.interval.start, b.interval.start, calendar));
  let first = spans.findIndex((s) => insideAny(at, [s.interval], calendar));
  if (first < 0 || spans[first]!.directDomainOf !== undefined) return false;
  for (; first > 0; first -= 1) {
    const older = spans[first - 1]!;
    const follows = older.interval.end !== null && compare(older.interval.end, spans[first]!.interval.start, calendar) === 0;
    if (!follows || older.directDomainOf !== undefined) break;
  }
  const began = spans[first]!.interval.start;
  const owners = new Set(spans.flatMap((s) => (s.directDomainOf === undefined ? [] : [s.directDomainOf])));
  return [...owners].some((ownerId) => insideAny(began, dissolvedIntervalsOf(index, ownerId), calendar));
}

/**
 * 地物 `ids` のうち `at` に解散の年の直轄領であるものの記録を、`at` から止まる年（{@link DissolvedStay}）の手前まで、
 * ふつうの最上位の地物にする。当てはまるものが無ければ `histories` をそのまま返す。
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
    const within = intersectIntervals(released, [{ start: at, end: stay.stopsAt }], calendar);
    return releaseDirectDomainWithin(state, id, within, calendar);
  }, histories);
}

/**
 * 地物 `id` を `at` の年に直す確定 `commit` を通す。`id` が `at` に解散の年の直轄領なら、記録をふつうの地物にしてから
 * 渡し（{@link releaseDissolvedAt}）、止まる年（{@link DissolvedStay}）から先の全部の記録を確定の前のままに戻す。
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
  if (stay.stopsAt === null) return edited;
  const histories = keepFrom(released.histories, edited.histories, stay.stopsAt, calendar);
  return edited.snapMarks === undefined || edited.snapMarks === root.snapMarks
    ? { ...edited, histories }
    : { ...edited, histories, snapMarks: withUndoneRenames(root.snapMarks ?? [], edited.snapMarks, stay.stopsAt, calendar) };
}

/**
 * 「この年で終了する」の系列の編集。`at` に効いている歴史の錨 `anchorId` の終了年を `at` にする。終了年の欄で保存するのと
 * 同じ {@link setEnd} なので、より新しい年の歴史の錨は変わらず、その年から再び存在する。
 *
 * 終了年の欄と違うのは次の 2 つ。
 * - `at` が `anchorId` の始まりちょうどで、すぐ前の歴史の錨から途切れずに続いている（{@link continuesPrevious}）: `anchorId` を
 *   削除し、1 つ古い歴史の錨を `at` で終わらせる。
 * - 解散の年の直轄領で、その歴史の錨が、直轄領に戻る年（{@link DissolvedStay} の止まる年）をまたいで続く: 止まる年の手前までを
 *   終わらせ、その後の直轄領は残す（終了年の欄は残さない。どちらに揃えるかは `docs/現状.md` の B644）。
 */
export function endHereAt(
  histories: readonly FeatureHistory[],
  series: AnchorSeries,
  featureId: FeatureId,
  anchorId: AnchorId,
  at: TimePoint,
  calendar: Calendar,
): SeriesResult {
  const index = series.entries.findIndex((e) => e.anchor.id === anchorId);
  const removes = index >= 0 && compare(series.entries[index]!.start, at, calendar) === 0 && continuesPrevious(series, featureId, index, calendar);
  const ended = removes ? null : setEnd(series, anchorId, at, calendar);
  if (ended?.ok === false) return ended;
  const covered = effectiveEnd(series.entries, index, calendar);
  const stopsAt = dissolvedStayAt(histories, featureId, at, calendar)?.stopsAt ?? null;
  const stops = stopsAt !== null && insideAny(stopsAt, [{ start: at, end: covered }], calendar);
  if (ended !== null && !stops) return ended;
  return { ok: true, series: cutSeries(series, featureId, [{ start: at, end: stops ? stopsAt : covered }], calendar) };
}

/**
 * `index` 番目の歴史の錨が、地物 `featureId` の載っているすぐ前の歴史の錨から途切れずに続いているか。すぐ前が、形を無くして
 * 地物の載っていない歴史の錨なら、続いていない（`index` 番目の年に再び現れる）。
 */
export function continuesPrevious(series: AnchorSeries, featureId: FeatureId, index: number, calendar: Calendar): boolean {
  return series.entries[index - 1]?.anchor.snapshot.features.some((f) => f.id === featureId) === true &&
    !hasGapAfter(series.entries, index - 1, calendar);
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

/**
 * 頂点の番号の付け替えの書き置きを、`from` の年に確定の前の番号へ戻す。確定は、同じ角を何度も付け替える・元の番号へ戻す・
 * 前からあった書き置きの番号を揃えることがあるので、書き置きを 1 つずつ裏返さず、`from` の直前の番号を確定の前後で比べて、
 * 違う角だけを戻す。戻す書き置きは、`from` の年に前からある書き置きより先に置く（その書き置きは、前の番号から始まる）。
 */
function withUndoneRenames(
  before: readonly SnapMark[],
  after: readonly SnapMark[],
  from: TimePoint,
  calendar: Calendar,
): readonly SnapMark[] {
  const earlier = (marks: readonly SnapMark[]): readonly SnapMark[] => marks.filter((m) => compare(m.at, from, calendar) < 0);
  const [was, now] = [earlier(before), earlier(after)];
  const known = new Set(before.flatMap((m) => [m.from, m.to]));
  const [namesWas, namesNow] = [renamedBy(was, known), renamedBy(now, known)];
  // 前の番号のままでよい角があれば、同じ番号になったほかの角（結合で 1 つになった角）のために、その番号は替えない。
  const kept = new Set([...namesNow].filter(([id, name]) => (namesWas.get(id) ?? id) === name).map(([, name]) => name));
  const undone = new Map<VertexId, SnapMark>();
  for (const [id, name] of namesNow) {
    const old = namesWas.get(id) ?? id;
    if (!kept.has(name)) undone.set(name, { at: from, from: name, to: old, trackedBefore: null });
  }
  return [...appendSnapMarks(now, [...undone.values()], calendar), ...before.slice(was.length)];
}

/**
 * 番号の付け替えの書き置き `marks`（年の昇順）を全部たどった後の、角の番号。角は最初の番号で引く。書き置きが新しく作った
 * 番号（`known` に無く、付け替えの先として初めて出る番号）は、元の番号の角として数える。
 */
function renamedBy(marks: readonly SnapMark[], known: ReadonlySet<VertexId>): ReadonlyMap<VertexId, VertexId> {
  const names = new Map<VertexId, VertexId>();
  const holding = new Map<VertexId, VertexId[]>();
  const made = new Set<VertexId>();
  for (const { from, to, trackedBefore } of marks) {
    if (trackedBefore !== null) continue;
    if (!names.has(from) && !made.has(from)) {
      names.set(from, from);
      holding.set(from, [...(holding.get(from) ?? []), from]);
    }
    if (!known.has(to) && !names.has(to)) made.add(to);
    const moved = holding.get(from) ?? [];
    holding.delete(from);
    for (const id of moved) names.set(id, to);
    holding.set(to, [...(holding.get(to) ?? []), ...moved]);
  }
  return names;
}
