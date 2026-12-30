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
// 直轄領を選ばない確定（隣の頂点を動かす・重なりの解決で削る・上位領域の編集）は、記録を直轄領のまま残す。ただし、直した地物が
// 直轄領の戻る年まで続かない（分割でできた片など）なら、直轄領と共有する角の動きは、戻る年の手前で止める（`cornerStayAt`）。
// 純粋。

import { createAnchorEntry, effectiveEnd, endMarked, endsWithChildren, endTime, hasGapAfter, normalizeSeries, resolveAt, setEnd, setEndWithChildren, withUniqueAnchorId, type AnchorEnd, type AnchorEntry, type AnchorSeries, type SeriesResult } from '../anchor-series';
import { applyCarryForward, carriedAttributesOf, changedCarriedAttributes } from '../editing/carry-forward';
import { isDirectDomainLeaf, referencedVertexIds, type LeafFeature } from '../feature';
import { directDomainReading, dissolvedIntervalsOf, existenceIndexOf, existenceIntervals, type ExistenceIndex } from '../hierarchy/existence';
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

/** `at` に解散の年の地物として居る直轄領を直すときの、直した中身が止まる年。 */
export interface DissolvedStay {
  /**
   * `at` より後で、直轄領の記録が再び存在する最初の年（上位領域が戻る、別の上位領域の直轄領になる、または途切れた後に
   * 解散の年の地物として戻る）。無ければ null。どの上位領域の直轄領かは問わないため、「上位領域の直轄領に戻る年」とは
   * 異なる（`interval-edit.ts` の `planEnding`）。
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

/** まとめて動かす地物の間で止まる年が違うときだけ、元の頂点番号ごとに年を持つ。表に無い頂点は移動が続く。 */
export interface CornerStay extends DissolvedStay {
  readonly stopsByVertex?: ReadonlyMap<VertexId, TimePoint>;
}

/**
 * 分割でできた片など、戻る直轄領と角を共有し、その年までに終わる地物の編集を止める。
 * 一緒に動かす地物がその年も続く場合、その地物と共有する角は一緒に動かす。離れた片の角には影響しない。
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
 * 集約地物の移動（B1085）。解散の年に別の国へ移していた直轄領（今は印のない普通の面）そのものを動かすなら、
 * その地物の戻る時点も、単独で動かすときと同じく考慮する。
 *
 * 戻る直轄領自身と、戻る年の番号で見分けられる分割元の角の止まりは、片の角の止まり（`cornerStayAt`）とは別物である。普通の面や分割の片を一緒に
 * 動かす経路の決まりは変えず、その結果と直轄領自身の止まりの早い方を取る。実際に動く角だけを対象とする。
 * 戻った直轄領はその国を動かす対象の外にいるので、共有する角もその年から元の位置に戻す。残る下位領域だけが持つ
 * 角の移動は続ける（所有者の裁定 2026-12-30。集約地物を動かすときの外部共有頂点の扱いと同じ）。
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
  // 戻った直轄領は移動する国の外にある。その後の錨で初めて共有する角は、その錨の始まりで止める。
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
 * 通常の最上位の地物にする。該当するものが無ければ `histories` をそのまま返す。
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
 * 地物 `id` を `at` の年に編集する確定処理 `commit` を実行する。`id` が `at` に解散の年の直轄領なら、記録を通常の
 * 地物にしてから渡し（{@link releaseDissolvedAt}）、止まる年（{@link DissolvedStay}）以降のすべての記録を確定前の
 * 状態に戻す。`stay` は止まる年。形状の編集では、直轄領でない地物の {@link cornerStayAt} も渡す。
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
  return stay.stopsAt === null ? edited : keptFrom({ ...root, histories: released.histories }, edited, stay.stopsAt, calendar);
}

/**
 * 確定後 `after` において、`from` の年以降のすべての記録を確定前 `before` の状態に戻す。確定処理が追加した吸着などの
 * 記録も、その年に戻す。確定の後処理（隣接する面と境界の頂点を共有させる処理）の後にも、もう一度適用する。後処理は
 * 確定で変更された面の境界をすべての年で調べるため、`from` 以降の変更されていない境界にも頂点を
 * 入れてしまうからである。
 */
export function keptFrom(before: DomainProject, after: DomainProject, from: TimePoint, calendar: Calendar): DomainProject {
  const histories = keepFrom(before.histories, after.histories, from, calendar);
  return after.snapMarks === undefined || after.snapMarks === before.snapMarks
    ? { ...after, histories }
    : { ...after, histories, snapMarks: withUndoneMarks(before.snapMarks ?? [], after.snapMarks, from, calendar) };
}

/**
 * 歴史の錨 `anchorId` の終了年を `newEnd` にする（null なら解除する）。終了年の欄も［○年で終了する］（{@link endHereAt}）も、
 * この 1 本を通る。より新しい年の歴史の錨は変わらず、その年から再び存在する。
 *
 * `newEnd` に解散の年の地物として居る直轄領で、その歴史の錨が、直轄領に戻る年（{@link DissolvedStay} の止まる年）をまたいで
 * 続くなら、止まる年の手前までを終わらせ、その後の直轄領は残す（B644）。ほかは {@link setEnd} と同じ。
 *
 * 何回入力し直しても、初めからその年を入力したのと同じ結果にする。先に、残した記録を全部この歴史の錨へつなぎ直し、
 * 前の入力が書いた終了年も外して（{@link rejoinedKept}）、それから `newEnd` で終わらせる。`withChildren` は、下位領域も
 * 一緒に終わる印を付けるか。省くと、前の終わりの印を引き継ぐ。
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
 * 歴史の錨 `anchorId` に、終了年の入力が分けた続きの記録（{@link keptReturnOf}）をつなぎ直した系列。続きの記録には
 * 同じ中身の写ししか無いので、つなぐと 1 本の歴史の錨になる。
 *
 * この歴史の錨の終了年は外す。続きの記録が自分の終了年を持つなら、利用者がその記録に入力したものなので（入力が残す
 * 続きの記録は、終了年を持たない）、そこでつなぐのを止め、その終了年と、その先の記録を残す。ただし `newEnd` がその
 * 終了年以降か、上位領域の居る年（そこから先に直轄領は残らない）なら、その終了年も外して、つなぎ続ける。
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
    entries.map((e, i) => (i === index ? createAnchorEntry(e.anchor, e.start, end) : e));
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
 * 歴史の錨 `anchorId` の直轄領が、上位領域が解散している間に終わり、上位領域が戻る年に同じ内容で戻るなら、その戻る
 * 記録。終了年の入力によって分けられた続きの記録がこの形になる。戻る年から内容が変更されていれば別の記録となるため
 * undefined を返す。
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

/** 中身が同じかを比べる鍵（地物と頂点。歴史の錨の年と id は見ない）。 */
const contentKey = ({ anchor: { snapshot } }: AnchorEntry): string =>
  JSON.stringify([snapshot.features, [...snapshot.vertices.byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1))]);

/**
 * 「この年で終了する」の系列の編集。`at` に効いている歴史の錨 `anchorId` の終了年を `at` にする（{@link setEndKeepingReturn}）。
 *
 * 終了年の欄と違うのは、`at` が `anchorId` の始まりちょうどで、すぐ前の歴史の錨から途切れずに続いているとき
 * （{@link continuesPrevious}）だけ。`anchorId` を削除し、1 つ古い歴史の錨を `at` で終わらせる。`withChildren` も同じ。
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

/** `at` の終わりに、下位領域ごと終わる印を `withChildren` のとおりに付けたもの。省くと、`anchorId` の今の終わりと同じにする。 */
function endMarkedAs(series: AnchorSeries, anchorId: AnchorId, at: TimePoint, withChildren?: boolean): AnchorEnd {
  return endMarked(at, withChildren ?? endsWithChildren(series.entries.find((e) => e.anchor.id === anchorId)?.end ?? null));
}

/** `anchorId` を `at` で終わらせるとき、居なくなる区間の終わり。`stops` は、直轄領に戻る年で止まるか。 */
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
 * `index` 番目の歴史の錨が、地物 `featureId` が記録されている直前の歴史の錨から途切れずに続いているかどうか。直前が、
 * 形状を失って地物が記録されていない歴史の錨であれば、続いていない（`index` 番目の年に再び現れる）。
 */
export function continuesPrevious(series: AnchorSeries, featureId: FeatureId, index: number, calendar: Calendar): boolean {
  return series.entries[index - 1]?.anchor.snapshot.features.some((f) => f.id === featureId) === true &&
    !hasGapAfter(series.entries, index - 1, calendar);
}

/**
 * 上位領域 `parentId` の存続期間の編集で、上位領域が戻る年が無くなった・新しくなったとき、解散の年に直した直轄領の名前・色・
 * 種別などを、新しい戻る年の手前まで続ける（B647。先に戻る年を替えてから直したのと同じ結果にする）。解散の年に終わっていた
 * 直轄領は、新しい戻る年の手前まで存在しないままにする（戻る年が無くなれば、もう存在しない）。戻った後の
 * 年に利用者が書いた直轄領の歴史の錨があれば、その年からは残す。`before` は編集の前、
 * `after` は編集の後の記録。値の引き継ぎ方は右サイドバーの保存と同じで、直す前の値の写しのままの間だけ書き換える
 * （`editing/carry-forward.ts`）。
 *
 * **形か所属も直してあれば、何も続けない。** 形を直した確定は、隣の地物の記録と書き置きも止まる年で元へ戻している。直轄領の
 * 形だけを続けると、隣との間に隙間か重なりができる。どの隣の記録が、その確定で戻されたものかは、記録からは分からない。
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
 * 直轄領 `id` の記録 `series` が、上位領域 `parentId` が解散している間に終わり、戻る年 `stopsAt` に終わる前と同じ
 * 内容で再び始まっているなら、その次の歴史の錨の年（`keptFrom`。無ければ null）。戻る年からの内容が異なれば、
 * 利用者がその年に作成した記録なので undefined を返す。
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
  // 解散の年に直した記録には印が無い。終わらせる前の中身は、その前の直轄領の記録にある。
  const original = lastDirectDomainBefore(entries, next, id);
  if (original === undefined || contentKey(original) !== contentKey(entries[next]!)) return undefined;
  return { keptFrom: entries[next + 1]?.start ?? null };
}

/**
 * 解散の年に編集した直轄領 `id` の、`stopsAt` より古い中で最も新しい記録（`last`。開始年は `lastAt`。`stopsAt` より
 * 前に終わっていてもよい）と、編集前の直轄領の記録（`original`）。編集内容が名前・色・種別などだけの場合に限る
 * （形状・所属が変わっていれば undefined を返す）。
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

/** 地物 `id` の、`index` 番目より古い、最も新しい直轄領の記録。間が途切れていてもよい。 */
const lastDirectDomainBefore = (entries: readonly AnchorEntry[], index: number, id: FeatureId): AnchorEntry | undefined =>
  entries.slice(0, index).reverse().find((e) => e.anchor.snapshot.features.some((f) => f.id === id && isDirectDomainLeaf(f)));

/** 形が同じかを比べる鍵（輪と頂点の番号・座標）。 */
function outlineKey(entry: AnchorEntry, leaf: LeafFeature): string {
  const { vertices } = entry.anchor.snapshot;
  return JSON.stringify(leaf.shape.rings.map((ring) => [ring, ring.vertexIds.map((v) => getVertex(vertices, v)?.coordinate)]));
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

/**
 * 2 つの記録の並びが同じ年に同じ内容を持つかどうか（内容は同一かどうかで比較する。異なると判定しても、以前と同じ
 * 内容を書き直すだけで済む）。
 */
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
 * 確定処理が残した吸着・番号付け替えの記録を、`from` の年に確定前の状態へ戻す。別の頂点への吸着は、吸着した頂点だけを
 * 戻し（{@link snapsUndone}）、頂点番号の付け替えは番号ごと戻す（{@link renamesUndone}）。戻す記録は、`from` の年に
 * 前からある記録より先に置く（既存の記録は前の番号から始まるため）。吸着を先に戻すのは、吸着先の番号も
 * 変わったときに、吸着した頂点を識別できる番号のうちに戻すためである。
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
 * 確定処理が追加した別の頂点への吸着を、`from` の年に戻す記録。吸着した頂点は、`from` の直前に持つ番号から吸着前の
 * 番号へ戻る（{@link SnapMark.undoesSnap}）。確定前の記録がその番号をより新しい年に変更していれば、変更後の番号まで
 * 進める。
 */
function snapsUndone(
  before: readonly SnapMark[],
  now: readonly SnapMark[],
  from: TimePoint,
  calendar: Calendar,
): readonly SnapMark[] {
  const added = now.filter((m) => !before.some((b) => sameSnapMark(b, m, calendar)));
  // 吸着先の番号が変わると、前からある吸着の記録も新しい番号へ書き換わる。吸着し直したわけではないため、戻さない。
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
 * `since` の年に番号 `id` の頂点が、記録 `marks` を順にたどった後に持つ番号と、番号の付け替えだけで変わったかどうか。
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
 * 頂点番号の付け替えの記録を、`from` の年に確定前の番号へ戻す。確定処理は、同じ頂点を何度も付け替えたり、元の番号へ
 * 戻したり、既存の記録の番号を揃えたりすることがある。そのため、記録を 1 つずつ反転させず、`from` の直前の番号を
 * 確定の前後で比較して、異なる頂点だけを戻す。`now` は、確定後の記録のうち `from` より古いものである。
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
  // 前の番号のままでよい頂点があれば、同じ番号になったほかの頂点（結合で 1 つになった頂点）のために、その番号は
  // 変えない。
  const kept = new Set([...namesNow].filter(([id, name]) => (namesWas.get(id) ?? id) === name).map(([, name]) => name));
  const undone = new Map<VertexId, SnapMark>();
  for (const [id, name] of namesNow) {
    const old = namesWas.get(id) ?? id;
    if (!kept.has(name)) undone.set(name, { at: from, from: name, to: old, trackedBefore: null });
  }
  return [...undone.values()];
}

/**
 * 番号の付け替えの記録 `marks`（年の昇順）をすべてたどった後の、頂点の番号。頂点は最初の番号で参照する。記録が新しく
 * 作成した番号（`known` に無く、付け替え先として初めて現れる番号）は、元の番号の頂点として扱う。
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
