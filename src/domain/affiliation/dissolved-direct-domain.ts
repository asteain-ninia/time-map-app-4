// 上位領域が終わった後の年の直轄領を、利用者が直す確定。
//
// その年の直轄領は、記録では上位領域を指す直轄領のままで、読む側（`hierarchy/existence.ts`）が、
// ふつうの最上位の地物と読む。直す確定は、その年からの記録をふつうの地物にしてから書く。
//
// 後の年にまた直轄領の記録で存在するなら、その年からは直轄領のまま残し、直した中身も入れない。
// 触っていない歴史の錨を変えないため。隣と共有する境も、その年から元へ戻す。
//
// 直した記録には印が無いので、止まる年を、その年の印からは引けない。もう一度直すときも、
// 1 回目と同じ年で止める（{@link dissolvedStayIn}）。
//
// 直轄領を選ばない確定（隣の頂点を動かす・重なりの解決で削る・上位領域の編集）は、
// 直轄領の記録のまま残す。ただし、直した地物が直轄領の戻る年まで続かないとき（分割でできた
// 片など）は、直轄領と共有する角の動きを、戻る年の手前で止める（{@link cornerStayAt}）。

import { effectiveEnd, endMarked, endsWithChildren, endTime, hasGapAfter, normalizeSeries, resolveAt, setEnd, setEndWithChildren, withUniqueAnchorId, withEntryAnchor, withEntryEnd, type AnchorEnd, type AnchorEntry, type AnchorSeries, type SeriesResult } from '../anchor-series';
import type { WriteReason } from '../anchor-write-reason';
import { applyCarryForward, carriedAttributesOf, changedCarriedAttributes } from '../editing/carry-forward';
import { isDirectDomainLeaf, referencedVertexIds, type LeafFeature } from '../feature';
import { directDomainReading, dissolvedIntervalsOf, existenceIndexOf, existenceIntervals, splitTimeOf, type ExistenceIndex } from '../hierarchy/existence';
import type { AnchorId, FeatureId, VertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { appendSnapMarks, nameAfterMark, sameSnapMark, snapMarkApplies, type SnapMark, type TrackedName } from '../snap-mark';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { getVertex } from '../vertex';

import { cutOwnedSeries, releaseDirectDomainWithin } from './direct-domain-records';
import {
  cutSeries,
  insideAny,
  intersectIntervals,
  splitSeriesAt,
} from './series-intervals';

/** `at` に、上位領域の終わった後の地物として存在する直轄領を直すときの、止まる年。 */
export interface DissolvedStay {
  /**
   * `at` より新しい、直轄領の記録でまた存在する最初の年。無ければ null。どの上位領域の直轄領かは
   * 問わない。
   */
  readonly stopsAt: TimePoint | null;
}

/**
 * `at` に、上位領域が終わった後の直轄領か、それを直した地物なら {@link DissolvedStay}。違えば
 * undefined。
 */
export function dissolvedStayAt(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): DissolvedStay | undefined {
  return dissolvedStayIn(existenceIndexOf(histories, calendar), id, at);
}

/**
 * {@link dissolvedStayAt} を、記録の索引から引く。確定と予告の両方が使う。次のどちらかなら返す。
 *
 * - `at` の記録が、上位領域が終わった後の直轄領。
 * - `at` の記録が、それを直したふつうの地物で、後の年にまた直轄領の記録で存在する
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
 * 一緒に動かす地物の間で止まる年が違うときだけ、元の頂点の番号ごとに年を持つ。表に無い頂点は、
 * 動いたまま続く。
 */
export interface CornerStay extends DissolvedStay {
  readonly stopsByVertex?: ReadonlyMap<VertexId, TimePoint>;
}

/**
 * 分割でできた片など、戻る直轄領と角を共有し、その年までに終わる地物の編集を止める。一緒に動かす
 * 地物がその年も続くなら、それと共有する角は動いたままにする。
 */
export function cornerStayAt(
  root: Pick<DomainProject, 'histories' | 'snapMarks'>,
  moved: ReadonlyMap<FeatureId, readonly VertexId[]>,
  at: TimePoint,
  calendar: Calendar,
): CornerStay | undefined {
  return cornerStayReading(root, moved, at, calendar);
}

function cornerStayReading(
  { histories, snapMarks = [] }: Pick<DomainProject, 'histories' | 'snapMarks'>,
  moved: ReadonlyMap<FeatureId, readonly VertexId[]>,
  at: TimePoint,
  calendar: Calendar,
  returning?: (id: FeatureId, at: TimePoint) => void,
): CornerStay | undefined {
  if (moved.size === 0) return undefined;
  const index = existenceIndexOf(histories, calendar);
  const ends = new Map<FeatureId, TimePoint>();
  const holders = new Map<VertexId, FeatureId[]>();
  for (const [id, corners] of moved) {
    const end = existenceIntervals(index, id).find((iv) => insideAny(at, [iv], calendar))?.end;
    if (end == null || corners.length === 0) continue;
    ends.set(id, end);
    for (const v of corners) {
      const list = holders.get(v) ?? [];
      list.push(id);
      holders.set(v, list);
    }
  }
  if (ends.size === 0) return undefined;
  const earliestEnd = [...ends.values()].reduce((a, b) => compare(a, b, calendar) <= 0 ? a : b);
  const stops = new Map<FeatureId, TimePoint>();
  for (const [domainId, spans] of index.spansOf) {
    const owners = new Set(spans.flatMap((s) => (s.directDomainOf === undefined ? [] : [s.directDomainOf])));
    if (![...owners].some((ownerId) => insideAny(at, dissolvedIntervalsOf(index, ownerId), calendar))) continue;
    const { attached, released } = directDomainReading(index, domainId);
    const back = [...attached, ...released].map((iv) => iv.start).filter((start) => compare(start, at, calendar) > 0)
      .reduce<TimePoint | undefined>((a, b) => (a !== undefined && compare(a, b, calendar) <= 0 ? a : b), undefined);
    if (back === undefined || compare(back, earliestEnd, calendar) < 0) continue;
    const cited = new Set<VertexId>();
    for (const { series } of histories) {
      const now = resolveAt(series, back, calendar);
      if (now.kind !== 'present') continue;
      const domain = now.entry.anchor.snapshot.features.find((f) => f.id === domainId);
      if (domain !== undefined) for (const v of referencedVertexIds(domain)) cited.add(v);
    }
    traceCornersBack(cited, snapMarks, at, back, calendar);
    for (const v of cited) {
      for (const id of holders.get(v) ?? []) {
        if (id === domainId || compare(ends.get(id)!, back, calendar) > 0) continue;
        returning?.(domainId, back);
        const stop = stops.get(id);
        if (stop === undefined || compare(back, stop, calendar) < 0) stops.set(id, back);
      }
    }
  }
  if (stops.size === 0) return undefined;
  const first = stops.values().next().value!;
  if (stops.size === moved.size && [...stops.values()].every((t) => compare(t, first, calendar) === 0)) {
    return { stopsAt: first };
  }
  // 共有頂点は、動かす地物のうち最後の 1 つが止まるまで続ける。
  const stopsByVertex = new Map<VertexId, TimePoint>();
  for (const [id, stop] of stops) {
    for (const v of moved.get(id)!) {
      const other = stopsByVertex.get(v);
      if (other === undefined || compare(other, stop, calendar) < 0) stopsByVertex.set(v, stop);
    }
  }
  for (const [id, corners] of moved) {
    if (!stops.has(id)) for (const v of corners) stopsByVertex.delete(v);
  }
  return stopsByVertex.size === 0 ? undefined : { stopsAt: null, stopsByVertex };
}

/** 戻る年の番号から編集年の番号を引く。別の角への吸着は、その年の取り消しだけをたどる。 */
function traceCornersBack(
  cited: Set<VertexId>,
  snapMarks: readonly SnapMark[],
  at: TimePoint,
  back: TimePoint,
  calendar: Calendar,
): void {
  for (let i = snapMarks.length - 1; i >= 0; i -= 1) {
    const mark = snapMarks[i]!;
    if (compare(mark.at, at, calendar) <= 0) break;
    if (!cited.has(mark.to)) continue;
    const when = compare(mark.at, back, calendar);
    if (when > 0) continue;
    if (mark.trackedBefore === null || (mark.undoesSnap && when === 0)) cited.add(mark.from);
  }
}

/**
 * 集約地物の移動で、角の動きを止める年。片の角の年（{@link cornerStayAt}）と、
 * ほかの国へ移してあった直轄領そのものの戻る年の、早いほうを取る。
 *
 * 戻った直轄領は、動かす国の外にある。共有する角も、その年から元の位置に戻す。残る下位領域だけが
 * 使う角は、動いたまま続ける。
 */
export function aggregateMoveStayAt(
  root: Pick<DomainProject, 'histories' | 'snapMarks'>,
  moved: ReadonlyMap<FeatureId, readonly VertexId[]>,
  at: TimePoint,
  calendar: Calendar,
): CornerStay | undefined {
  const sourceStops = new Map<FeatureId, TimePoint>();
  const remember = (id: FeatureId, stop: TimePoint) => {
    const previous = sourceStops.get(id);
    if (previous === undefined || compare(stop, previous, calendar) < 0) sourceStops.set(id, stop);
  };
  const soft = cornerStayReading(root, moved, at, calendar, remember);
  const index = existenceIndexOf(root.histories, calendar);
  const all = new Set([...moved.values()].flat());
  const hard = new Map<VertexId, TimePoint>();
  const stopCorner = (v: VertexId, stop: TimePoint) => {
    if (!all.has(v)) return;
    const previous = hard.get(v);
    if (previous === undefined || compare(stop, previous, calendar) < 0) hard.set(v, stop);
  };
  for (const id of moved.keys()) {
    const stop = dissolvedStayIn(index, id, at)?.stopsAt;
    if (stop != null) remember(id, stop);
  }
  if (sourceStops.size === 0) return soft;
  // 戻った直轄領と、より新しい歴史の錨で初めて共有する角は、その始まりで止める。
  for (const { series } of root.histories) {
    for (const [i, entry] of series.entries.entries()) {
      const end = effectiveEnd(series.entries, i, calendar);
      for (const feature of entry.anchor.snapshot.features) {
        const stop = sourceStops.get(feature.id);
        if (stop === undefined || (end !== null && compare(end, stop, calendar) <= 0)) continue;
        const when = compare(entry.start, stop, calendar) > 0 ? entry.start : stop;
        const cited = new Set(referencedVertexIds(feature));
        traceCornersBack(cited, root.snapMarks ?? [], at, when, calendar);
        for (const v of cited) stopCorner(v, when);
      }
    }
  }
  if (hard.size === 0) return soft;

  const stopsByVertex = new Map<VertexId, TimePoint>();
  for (const v of all) {
    const ownStop = hard.get(v);
    const otherStop = soft?.stopsByVertex?.get(v) ?? soft?.stopsAt;
    const stop = ownStop === undefined || (otherStop != null && compare(otherStop, ownStop, calendar) < 0)
      ? otherStop : ownStop;
    if (stop != null) stopsByVertex.set(v, stop);
  }
  const first = stopsByVertex.values().next().value!;
  // 全部同じ時点で止まる場合以外は、続く角も含めて頂点単位で確定する。
  return stopsByVertex.size === all.size && [...stopsByVertex.values()].every((t) => compare(t, first, calendar) === 0)
    ? { stopsAt: first }
    : { stopsAt: null, stopsByVertex };
}

/**
 * `at` の記録が、上位領域が終わった後の直轄領を直してできたものか。直した記録には印が無いので、
 * 途切れずに古いほうへたどった最初の印の無い記録の年に、この地物の直轄領の記録が指す
 * 上位領域のどれかが終わっているかで見分ける。
 *
 * 上位領域が存在するうちに外へ移した直轄領のように、終わる前から印の無い記録が続くものは
 * 当たらない。その編集は、ほかの地物と同じく後の年へ続く。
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
 * `ids` のうち、`at` に上位領域が終わった後の直轄領であるものを、`at` から止まる年の手前まで、
 * ふつうの最上位の地物にする。無ければ `histories` をそのまま返す。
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
 * 地物 `id` を `at` に編集する確定 `commit` を行う。上位領域が終わった後の直轄領なら、
 * 先にふつうの地物にし（{@link releaseDissolvedAt}）、止まる年からの記録は全部、確定の前へ戻す。
 * 形の編集では、`stay` に {@link cornerStayAt} の結果も渡す。
 */
export function editDissolvedAt(
  root: DomainProject,
  id: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  commit: (root: DomainProject) => DomainProject,
  stay: DissolvedStay | undefined = dissolvedStayAt(root.histories, id, at, calendar),
): DomainProject {
  if (stay === undefined) return commit(root);
  const released: DomainProject = { ...root, histories: releaseDissolvedAt(root.histories, [id], at, calendar) };
  const edited = commit(released);
  if (edited === released) return root;
  return stay.stopsAt === null
    ? edited
    : keptFrom({ ...root, histories: released.histories }, edited, stay.stopsAt, calendar, 'restoredFromStop');
}

/**
 * `from` からの記録を全部、確定の前 `before` のとおりに戻す。確定が足した吸着などの控えも、
 * その年に戻す。
 *
 * 隣と境の頂点を共有させる後の処理は、全部の年の境を調べ、`from` からの変えていない境にも頂点を
 * 入れる。その後にも、もう一度当てる。
 *
 * `reason` は `from` で戻す理由で、`from` で記録を割ってできる新しい側の印を決める。
 */
export function keptFrom(
  before: DomainProject, after: DomainProject, from: TimePoint, calendar: Calendar, reason: WriteReason,
): DomainProject {
  const histories = keepFrom(before.histories, after.histories, from, calendar, reason);
  return after.snapMarks === undefined || after.snapMarks === before.snapMarks
    ? { ...after, histories }
    : { ...after, histories, snapMarks: withUndoneMarks(before.snapMarks ?? [], after.snapMarks, from, calendar) };
}

/**
 * 歴史の錨 `anchorId` の終了年を `newEnd` にする（null なら外す）。終了年の欄と［○年で終了する
 * ］（{@link endHereAt}）が使う。
 *
 * `newEnd` に、上位領域が終わった後の地物として存在する直轄領なら、直轄領に戻る年の手前までを
 * 終わらせ、戻った後は残す。ほかは {@link setEnd} と同じ。
 *
 * 何回入れ直しても、初めからその年を入れたのと同じになるように、前の入力が分けた記録をつなぎ
 * 直してから（{@link rejoinedKept}）終わらせる。`withChildren` は、下位領域ごと終わる印を
 * 付けるか。省略すると、前の印を引き継ぐ。
 */
export function setEndKeepingReturn(
  histories: readonly FeatureHistory[],
  series: AnchorSeries,
  featureId: FeatureId,
  anchorId: AnchorId,
  newEnd: TimePoint | null,
  calendar: Calendar,
  withChildren?: boolean,
): SeriesResult {
  const joined = rejoinedKept(histories, series, featureId, anchorId, newEnd, calendar);
  const ended = setEnd(joined, anchorId, newEnd !== null ? endMarkedAs(series, anchorId, newEnd, withChildren) : joined.entries.find((e) => e.anchor.id === anchorId)?.end ?? null, calendar);
  if (!ended.ok || newEnd === null) return ended;
  const joinedHistories = histories.map((h) => (h.featureId === featureId ? { featureId, series: joined } : h));
  const until = endedUntil(joinedHistories, joined, featureId, anchorId, newEnd, calendar);
  return until.stops ? { ok: true, series: cutSeries(joined, featureId, [{ start: newEnd, end: until.end }], calendar) } : ended;
}

/**
 * 歴史の錨 `anchorId` に、終了年の入力が分けた続きの記録（{@link keptReturnOf}）をつなぎ直した
 * 系列。終了年は外す。
 *
 * 続きの記録に終了年があれば、利用者が書いたものなので、そこでつなぐのを止めて残す。ただし、
 * `newEnd` がその終了年以後か、上位領域の存在する年なら、外してつなぎ続ける。
 */
function rejoinedKept(
  histories: readonly FeatureHistory[],
  series: AnchorSeries,
  featureId: FeatureId,
  anchorId: AnchorId,
  newEnd: TimePoint | null,
  calendar: Calendar,
): AnchorSeries {
  const index = series.entries.findIndex((e) => e.anchor.id === anchorId);
  if (index < 0) return series;
  const withEnd = (entries: readonly AnchorEntry[], end: AnchorEnd | null): readonly AnchorEntry[] =>
    entries.map((e, i) => (i === index ? withEntryEnd(e, end) : e));
  let { entries } = series;
  for (;;) {
    const kept = keptReturnOf(histories, { entries }, featureId, anchorId, calendar);
    if (kept === undefined) return { entries: withEnd(entries, null) };
    entries = withEnd(entries.filter((e) => e !== kept), kept.end);
    const keepsOwnEnd = kept.end !== null && (newEnd === null ||
      (compare(newEnd, kept.end, calendar) < 0 && isParentAwayAt(histories, kept, featureId, newEnd, calendar)));
    if (keepsOwnEnd) return { entries };
  }
}

/** 直轄領の記録 `entry` の上位領域が、`at` に解散しているか。 */
function isParentAwayAt(
  histories: readonly FeatureHistory[],
  entry: AnchorEntry,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): boolean {
  const parentId = entry.anchor.snapshot.features.find((f) => f.id === featureId)?.parentId;
  return parentId !== undefined && insideAny(at, dissolvedIntervalsOf(existenceIndexOf(histories, calendar), parentId), calendar);
}

/**
 * 直轄領 `anchorId` が、上位領域の存在しない間に終わり、上位領域の戻る年に同じ内容で戻るなら、その
 * 戻る記録。終了年の入力が分けた続きは、この形になる。内容が違えば、別の記録なので undefined。
 */
function keptReturnOf(
  histories: readonly FeatureHistory[],
  { entries }: AnchorSeries,
  featureId: FeatureId,
  anchorId: AnchorId,
  calendar: Calendar,
): AnchorEntry | undefined {
  const index = entries.findIndex((e) => e.anchor.id === anchorId);
  const [entry, next] = [entries[index], entries[index + 1]];
  if (entry === undefined || entry.end === null || next === undefined) return undefined;
  const domain = entry.anchor.snapshot.features.find((f) => f.id === featureId);
  if (domain === undefined || !isDirectDomainLeaf(domain) || domain.parentId === undefined) return undefined;
  const away = dissolvedIntervalsOf(existenceIndexOf(histories, calendar), domain.parentId);
  const endedAt = endTime(entry.end);
  const returns = away.some((iv) => insideAny(endedAt, [iv], calendar) && iv.end !== null && compare(iv.end, next.start, calendar) === 0);
  return returns && contentKey(entry) === contentKey(next) ? next : undefined;
}

/** 中身が同じかを比べるキー（地物と頂点）。歴史の錨の年と id は含まない。 */
const contentKey = ({ anchor: { snapshot } }: AnchorEntry): string =>
  JSON.stringify([snapshot.features, [...snapshot.vertices.byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1))]);

/**
 * ［○年で終了する］の編集。`at` に効いている歴史の錨 `anchorId` の終了年を
 * `at` にする（{@link setEndKeepingReturn}）。
 *
 * `at` が `anchorId` の始まりちょうどで、すぐ前から途切れずに続いているとき
 * （{@link continuesPrevious}）は、`anchorId` を消し、1 つ古い歴史の錨を `at` で終わらせる。
 */
export function endHereAt(
  histories: readonly FeatureHistory[],
  series: AnchorSeries,
  featureId: FeatureId,
  anchorId: AnchorId,
  at: TimePoint,
  calendar: Calendar,
  withChildren?: boolean,
): SeriesResult {
  const index = series.entries.findIndex((e) => e.anchor.id === anchorId);
  const removes = index >= 0 && compare(series.entries[index]!.start, at, calendar) === 0 && continuesPrevious(series, featureId, index, calendar);
  if (!removes) return setEndKeepingReturn(histories, series, featureId, anchorId, at, calendar, withChildren);
  const { end } = endedUntil(histories, series, featureId, anchorId, at, calendar);
  const cut = cutSeries(series, featureId, [{ start: at, end }], calendar);
  const marked = endsWithChildren(endMarkedAs(series, anchorId, at, withChildren));
  return { ok: true, series: marked ? setEndWithChildren(cut, at, true, calendar) : cut };
}

/**
 * `at` の終了時点にある、下位領域ごと終わる印を `withChildren` のとおりにする。省略すると、
 * `anchorId` の現在の終わりに合わせる。
 */
function endMarkedAs(series: AnchorSeries, anchorId: AnchorId, at: TimePoint, withChildren?: boolean): AnchorEnd {
  return endMarked(at, withChildren ?? endsWithChildren(series.entries.find((e) => e.anchor.id === anchorId)?.end ?? null));
}

/**
 * `anchorId` を `at` で終わらせるとき、存在しなくなる区間の終わり。`stops` は、直轄領に戻る年で
 * 止まるか。
 */
function endedUntil(
  histories: readonly FeatureHistory[],
  series: AnchorSeries,
  featureId: FeatureId,
  anchorId: AnchorId,
  at: TimePoint,
  calendar: Calendar,
): { readonly end: TimePoint | null; readonly stops: boolean } {
  const covered = effectiveEnd(series.entries, series.entries.findIndex((e) => e.anchor.id === anchorId), calendar);
  const stopsAt = dissolvedStayAt(histories, featureId, at, calendar)?.stopsAt ?? null;
  const stops = stopsAt !== null && insideAny(stopsAt, [{ start: at, end: covered }], calendar);
  return stops ? { end: stopsAt, stops } : { end: covered, stops };
}

/**
 * `index` 番目の歴史の錨が、すぐ前から途切れずに続いているか。すぐ前が地物の載っていない歴史の
 * 錨なら、続いていない。
 */
export function continuesPrevious(series: AnchorSeries, featureId: FeatureId, index: number, calendar: Calendar): boolean {
  return series.entries[index - 1]?.anchor.snapshot.features.some((f) => f.id === featureId) === true &&
    !hasGapAfter(series.entries, index - 1, calendar);
}

/**
 * 上位領域 `parentId` の存続期間の編集で、上位領域の戻る年が無くなるか新しくなったとき、
 * 終わった後に直した直轄領の名前・色・種別などを、新しい戻る年の手前まで続ける。先に戻る年を
 * 変えてから直したのと、同じ結果にするため。その間に終わっていた直轄領は、新しい戻る年の手前まで
 * 存在しないままにする。
 *
 * - 戻った後に利用者が書いた歴史の錨があれば、その年からは残す。
 * - 値は、直す前の値のままの間だけ書き換える（`editing/carry-forward.ts`）。
 * - 形か所属も直してあれば、何も続けない。形を直した確定は、隣の記録も止まる年で元へ戻している。
 *   直轄領の形だけを続けると、隣との間に隙間か重なりができる。
 */
export function continueDissolvedEdits(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  parentId: FeatureId,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const [was, now] = [existenceIndexOf(before, calendar), existenceIndexOf(after, calendar)];
  let out = after;
  for (const { featureId: id, series } of before) {
    const attached = directDomainReading(was, id, parentId).attached;
    if (attached.length === 0) continue;
    const released = directDomainReading(now, id, parentId).released;
    for (const { start: stopsAt } of attached) {
      const span = released.find((iv) => insideAny(stopsAt, [iv], calendar));
      if (span === undefined) continue;
      const within = [{ start: stopsAt, end: span.end }];
      const edited = looksEditedUntil(was, series, id, stopsAt);
      if (edited !== undefined) out = releaseDirectDomainWithin(out, id, within, calendar).map((h) => {
        if (h.featureId !== id) return h;
        const inside = h.series.entries.filter((e) => insideAny(e.start, within, calendar));
        const carried = applyCarryForward(
          { entries: inside }, edited.lastAt, id, carriedAttributesOf(edited.original), carriedAttributesOf(edited.last), calendar,
        ).entries;
        return { featureId: id, series: { entries: h.series.entries.map((e) => carried[inside.indexOf(e)] ?? e) } };
      });
      const ended = endedWhileDissolved(was, series, id, parentId, stopsAt);
      if (ended === undefined) continue;
      const cut = intersectIntervals(within, [{ start: stopsAt, end: ended.keptFrom }], calendar);
      out = out.map((h) => (h.featureId === id ? { featureId: id, series: cutSeries(h.series, id, cut, calendar) } : h));
    }
  }
  return out;
}

/**
 * 直轄領の記録 `series` が、上位領域 `parentId` の存在しない間に終わり、戻る年 `stopsAt` に前と
 * 同じ内容でまた始まるなら、その次の歴史の錨の年（`keptFrom`。無ければ null）。内容が違えば、
 * 利用者がその年に書いたものなので undefined。
 */
function endedWhileDissolved(
  index: ExistenceIndex,
  { entries }: AnchorSeries,
  id: FeatureId,
  parentId: FeatureId,
  stopsAt: TimePoint,
): { readonly keptFrom: TimePoint | null } | undefined {
  const { calendar } = index;
  const next = entries.findIndex((e) => compare(e.start, stopsAt, calendar) === 0);
  if (next <= 0 || !hasGapAfter(entries, next - 1, calendar)) return undefined;
  const end = effectiveEnd(entries, next - 1, calendar);
  const endsInside = end !== null && dissolvedIntervalsOf(index, parentId).some((iv) =>
    iv.end !== null && compare(iv.end, stopsAt, calendar) === 0 && insideAny(end, [iv], calendar));
  if (!endsInside) return undefined;
  // 解散の年に直した記録には印が無い。終わらせる前の内容は、その前の直轄領の記録にある。
  const original = lastDirectDomainBefore(entries, next, id);
  if (original === undefined || contentKey(original) !== contentKey(entries[next]!)) return undefined;
  return { keptFrom: entries[next + 1]?.start ?? null };
}

/**
 * 上位領域が終わった後に直した直轄領 `id` の、`stopsAt` より古い最も新しい記録（`last`。始まりは
 * `lastAt`）と、直す前の直轄領の記録（`original`）。直したのが名前・色・種別などだけのときに返し、
 * 形か所属が変わっていれば undefined。
 */
function looksEditedUntil(
  index: ExistenceIndex,
  series: AnchorSeries,
  id: FeatureId,
  stopsAt: TimePoint,
): { readonly original: LeafFeature; readonly last: LeafFeature; readonly lastAt: TimePoint } | undefined {
  const { calendar } = index;
  const { entries } = series;
  const leafOf = (entry: AnchorEntry | undefined): LeafFeature | undefined => {
    const f = entry?.anchor.snapshot.features.find((x) => x.id === id);
    return f?.kind === 'leaf' ? f : undefined;
  };
  const i = entries.findIndex((e) => compare(e.start, stopsAt, calendar) === 0) - 1;
  const lastEntry = entries[i];
  const last = leafOf(lastEntry);
  if (lastEntry === undefined || last === undefined || isDirectDomainLeaf(last) || last.parentId !== undefined) return undefined;
  const stay = dissolvedStayIn(index, id, lastEntry.start)?.stopsAt;
  if (stay === undefined || stay === null || compare(stay, stopsAt, calendar) !== 0) return undefined;
  const originalEntry = lastDirectDomainBefore(entries, i, id);
  const original = leafOf(originalEntry);
  if (originalEntry === undefined || original === undefined || outlineKey(originalEntry, original) !== outlineKey(lastEntry, last)) return undefined;
  if (changedCarriedAttributes(carriedAttributesOf(original), carriedAttributesOf(last)).length === 0) return undefined;
  return { original, last, lastAt: lastEntry.start };
}

/** `index` 番目より古い、最も新しい直轄領の記録。間が途切れていてもよい。 */
const lastDirectDomainBefore = (entries: readonly AnchorEntry[], index: number, id: FeatureId): AnchorEntry | undefined =>
  entries.slice(0, index).reverse().find((e) => e.anchor.snapshot.features.some((f) => f.id === id && isDirectDomainLeaf(f)));

/** 形が同じかを比べるキー（輪と、頂点の番号・座標）。 */
function outlineKey(entry: AnchorEntry, leaf: LeafFeature): string {
  const { vertices } = entry.anchor.snapshot;
  return JSON.stringify(leaf.shape.rings.map((ring) => [ring, ring.vertexIds.map((v) => getVertex(vertices, v)?.coordinate)]));
}

/**
 * `from` からは `before`、それより前は `after` のとおりにした記録。`from` の時点で上位領域と一緒に
 * 終わったままの地物は、再び存在する年から戻す。
 */
function keepFrom(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  from: TimePoint,
  calendar: Calendar,
  reason: WriteReason,
): readonly FeatureHistory[] {
  const tailOf = (h: FeatureHistory, since: TimePoint): readonly AnchorEntry[] =>
    splitSeriesAt(h.series, h.featureId, since, calendar, reason).entries.filter((e) => compare(e.start, since, calendar) >= 0);
  const was = new Map(before.map((h) => [h.featureId, h] as const));
  const out: FeatureHistory[] = [];
  for (const h of after) {
    const old = was.get(h.featureId);
    was.delete(h.featureId);
    const since = splitTimeOf(before, h.featureId, from, calendar);
    if (old === h || since === null || (old !== undefined && sameRecords(tailOf(old, since), tailOf(h, since), calendar))) {
      out.push(h);
      continue;
    }
    const head = cutOwnedSeries(h.series, h.featureId, [{ start: since, end: null }], calendar)?.entries ?? [];
    const entries = [...head];
    for (const e of old === undefined ? [] : tailOf(old, since)) {
      entries.push(withEntryAnchor(e, withUniqueAnchorId(entries, e.anchor)));
    }
    if (entries.length > 0) out.push({ featureId: h.featureId, series: joined(entries, calendar) });
  }
  for (const old of was.values()) {
    const since = splitTimeOf(before, old.featureId, from, calendar);
    const tail = since === null ? [] : tailOf(old, since);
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
      ? withEntryEnd(e, null)
      : e;
  }), calendar);
}

/**
 * 2 つの記録の並びが、同じ年に同じ内容と二次錨の印を持つか。内容は参照で比べる。違うと判定しても、
 * 同じ内容を書き直すだけで済む。
 */
function sameRecords(a: readonly AnchorEntry[], b: readonly AnchorEntry[], calendar: Calendar): boolean {
  return a.length === b.length && a.every((x, i) => {
    const y = b[i]!;
    const [p, q] = [effectiveEnd(a, i, calendar), effectiveEnd(b, i, calendar)];
    if (compare(x.start, y.start, calendar) !== 0 || x.secondary !== y.secondary) return false;
    if (p === null || q === null ? p !== q : compare(p, q, calendar) !== 0) return false;
    const [s, t] = [x.anchor.snapshot, y.anchor.snapshot];
    return s === t || (s.features.length === t.features.length && s.features.every((f, k) => f === t.features[k]) &&
      s.vertices.byId.size === t.vertices.byId.size &&
      [...s.vertices.byId].every(([id, v]) => t.vertices.byId.get(id) === v));
  });
}

/**
 * 確定が残した吸着と番号の付け替えの控えを、`from` の年に確定の前へ戻す。吸着は
 * {@link snapsUndone}、付け替えは {@link renamesUndone} で戻す。
 *
 * - 戻す控えは、`from` の年に前からある控えより先に置く。前からあるものは、元の番号から始まる。
 * - 吸着を先に戻す。吸着先の番号も変わったとき、後にすると、吸着した頂点を番号で見分けられない。
 */
function withUndoneMarks(
  before: readonly SnapMark[],
  after: readonly SnapMark[],
  from: TimePoint,
  calendar: Calendar,
): readonly SnapMark[] {
  const now = after.filter((m) => compare(m.at, from, calendar) < 0);
  const held = before.filter((m) => compare(m.at, from, calendar) >= 0);
  const undone = [...snapsUndone(before, now, from, calendar), ...renamesUndone(before, now, from, calendar)];
  return [...appendSnapMarks(now, undone.filter((m) => !held.some((h) => sameSnapMark(h, m, calendar))), calendar), ...held];
}

/**
 * 確定が足した吸着を、`from` の年に戻す控え。`from` の直前の番号から、吸着の前の番号へ戻す
 * （{@link SnapMark.undoesSnap}）。確定の前の記録がより新しい年にその番号を変えていれば、
 * 変えた後の番号まで進める。
 */
function snapsUndone(
  before: readonly SnapMark[],
  now: readonly SnapMark[],
  from: TimePoint,
  calendar: Calendar,
): readonly SnapMark[] {
  const added = now.filter((m) => !before.some((b) => sameSnapMark(b, m, calendar)));
  // 吸着先の番号が変わると、前からある吸着の控えも書き換わる。吸着し直したわけではないので、
  // 戻さない。
  const replaced = before.filter((b) => isSnap(b) && !now.some((m) => sameSnapMark(b, m, calendar)));
  const rewritten = (snap: SnapMark): boolean =>
    replaced.some((b) => b.from === snap.from && compare(b.at, snap.at, calendar) === 0);
  const out: SnapMark[] = [];
  for (const snap of added) {
    if (!isSnap(snap) || rewritten(snap)) continue;
    // 同じ確定が吸着の前に番号も替えていれば、替える前の番号まで戻す。
    const root = added.slice(0, added.indexOf(snap)).reduceRight((id, m) => (m.trackedBefore === null && m.to === id ? m.from : id), snap.from);
    const later = before.filter(
      (m) => compare(m.at, snap.at, calendar) > 0 && (compare(m.at, from, calendar) < 0 || (m.undoesSnap && compare(m.at, from, calendar) === 0)),
    );
    const was = nameAlong(later, root, new Set(), snap.at, calendar);
    const left = nameAlong(now.slice(now.indexOf(snap) + 1), snap.to, new Set([root, snap.from]), snap.at, calendar);
    if (left.id === root || left.id === was.id) continue;
    out.push({ at: from, from: left.id, to: root, undoesSnap: true });
    if (was.id !== root && was.renamedOnly) out.push({ at: from, from: root, to: was.id, trackedBefore: null });
  }
  return out;
}

/** 別の頂点への吸着の書き置きか（番号の付け替えと、吸着を戻す書き置きは違う）。 */
function isSnap(mark: SnapMark): boolean {
  return mark.trackedBefore === undefined && !mark.undoesSnap;
}

/**
 * `since` の年に番号 `id` だった頂点が、控え `marks` を順にたどった後に持つ番号と、変わったのが
 * 番号の付け替えだけか。
 */
function nameAlong(
  marks: readonly SnapMark[],
  id: VertexId,
  passed: ReadonlySet<VertexId>,
  since: TimePoint,
  calendar: Calendar,
): { readonly id: VertexId; readonly renamedOnly: boolean } {
  let current = id;
  let renamedOnly = true;
  let name: TrackedName = { since, former: new Set(), passed };
  for (const mark of marks) {
    if (mark.from !== current || !snapMarkApplies(mark, name, calendar)) continue;
    name = nameAfterMark(mark, name);
    current = mark.to;
    renamedOnly &&= mark.trackedBefore !== undefined;
  }
  return { id: current, renamedOnly };
}

/**
 * 頂点の番号の付け替えを、`from` の年に確定の前へ戻す控え。確定は、同じ頂点を何度も付け
 * 替えたり、元へ戻したりすることがある。控えを 1 つずつ逆にせず、`from` の直前の番号を確定の
 * 前後で比べて、違う頂点だけを戻す。`now` は、確定の後の控えのうち `from` より古いもの。
 */
function renamesUndone(
  before: readonly SnapMark[],
  now: readonly SnapMark[],
  from: TimePoint,
  calendar: Calendar,
): readonly SnapMark[] {
  const was = before.filter((m) => compare(m.at, from, calendar) < 0);
  const known = new Set(before.flatMap((m) => [m.from, m.to]));
  const [namesWas, namesNow] = [renamedBy(was, known), renamedBy(now, known)];
  // 前の番号のままでよい頂点があれば、結合で同じ番号になったほかの頂点のために、
  // その番号は変えない。
  const kept = new Set([...namesNow].filter(([id, name]) => (namesWas.get(id) ?? id) === name).map(([, name]) => name));
  const undone = new Map<VertexId, SnapMark>();
  for (const [id, name] of namesNow) {
    const old = namesWas.get(id) ?? id;
    if (!kept.has(name)) undone.set(name, { at: from, from: name, to: old, trackedBefore: null });
  }
  return [...undone.values()];
}

/**
 * 付け替えの控え `marks`（年の古い順）をすべてたどった後の頂点の番号を、最初の番号から引く表。
 * 控えが新しく作った番号（`known` に無く、付け替え先として初めて現れるもの）は、元の番号の
 * 頂点として扱う。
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
