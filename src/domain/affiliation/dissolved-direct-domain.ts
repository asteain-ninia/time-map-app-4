// 解散の年（上位領域が終わった後の年）の直轄領を、利用者が選んで直す確定の入口。
//
// 解散の年の直轄領は、記録では直轄領のまま上位領域を指し、読む側（`hierarchy/existence.ts` の決まり 3 の (c)）が、印と
// 所属の無いふつうの最上位の地物と読む。直す確定は、その年から先の記録を、読んでいる姿のとおりふつうの地物にしてから書く。
// 直轄領が後の年にまた直轄領の記録で存在するなら（上位領域が戻る・別の上位領域の直轄領になる・途切れた後に戻る）、
// その年から先は直轄領のままにして、直した中身も持ち込まない（所有者の原則 2026-12-24「触っていない歴史の錨に影響を
// 与えない」）。隣の面情報と共有する境も、その年から直轄領と一緒に元へ戻る。
//
// 直轄領を選ばない確定（隣の頂点を動かす・重なりの解決で削る・上位領域の編集）は、ここを通らず、記録を直轄領のまま残す。
// 純粋。

import { createAnchorEntry, effectiveEnd, normalizeSeries, withUniqueAnchorId, type AnchorEntry, type AnchorSeries, type SeriesResult } from '../anchor-series';
import { recordInSeriesAt } from '../editing/containing-history';
import { isDirectDomainLeaf } from '../feature';
import { directDomainReading, existenceIndexOf, type ExistenceIndex } from '../hierarchy/existence';
import type { AnchorId, FeatureId, VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { appendSnapMarks, type SnapMark } from '../snap-mark';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { cutOwnedSeries, releaseDirectDomainWithin } from './direct-domain-records';
import {
  cutSeries,
  endRunAt,
  endRunInterval,
  insideAny,
  intersectIntervals,
  splitSeriesAt,
} from './series-intervals';

/** `at` に解散の年の地物として居る直轄領を直すときの、直した中身が止まる年。 */
export interface DissolvedStay {
  /**
   * `at` から途切れずに続く解散の区間より後で、直轄領の記録がまた存在する最初の年（上位領域が戻る・別の上位領域の直轄領に
   * なる・途切れた後に解散の年の地物として戻る）。無ければ null。どの上位領域の直轄領かは問わないので、「上位領域の直轄領に
   * 戻る年」とは別のもの（`interval-edit.ts` の `planEnding`）。
   */
  readonly stopsAt: TimePoint | null;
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
  const starts = [...attached, ...released].map((iv) => iv.start).filter((start) => compare(start, at, index.calendar) > 0);
  return { stopsAt: starts.reduce<TimePoint | null>((a, b) => (a !== null && compare(a, b, index.calendar) <= 0 ? a : b), null) };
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
 * 「この年で終了する」の系列の編集。解散の年の直轄領なら、止まる年（{@link DissolvedStay}）の手前までを終わらせ、その後の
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
  const stopsAt = dissolvedStayAt(histories, featureId, at, calendar)?.stopsAt ?? null;
  if (!run.ok || stopsAt === null || !insideAny(stopsAt, [run.interval], calendar)) {
    return endRunAt(series, featureId, anchorId, at, calendar);
  }
  return { ok: true, series: cutSeries(series, featureId, [{ start: at, end: stopsAt }], calendar) };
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
