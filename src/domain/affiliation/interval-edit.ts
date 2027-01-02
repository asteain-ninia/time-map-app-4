// 存続期間の編集（開始年を動かす・終わらせる・歴史の錨を消す）を、所属の記録ごと行う。
//
// 地物 F が存在しなくなる区間（編集の前は存在し、後は存在しない区間）を求め、関係する地物の記録を
// 次のように扱う。
//
// - 直接の下位領域の所属は外さない。F の存在しない年は、読む側が最上位と読む。F がまた存在すれば、
//   所属もそのまま効く。所属を外すためだけの歴史の錨を増やさない。
// - F の直轄領の記録は切らない。F が終わった後は、読む側がふつうの最上位の地物と読む
//   （`hierarchy/existence.ts`）。
// - F の上位領域の記録は書き換えない。下位領域を全て失った上位領域の記録も切らず、存在しないことは
//   読む側が決める。F の終わりを外せば、上位領域も戻る。
//
// 予告と確定は、同じ {@link editFeatureInterval} を使う。

import { pointIconOf, pointSizeOf } from '../point-appearance';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import {
  effectiveEnd,
  hasGapAfter,
  normalizeSeries,
  resolveAt,
  withEntrySnapshot,
  withUniqueAnchorId,
  splitOffEntry,
  withEntryEnd,
  withEntryStart,
  type AnchorEntry,
  type AnchorSeries,
  type RejectReason,
  type SeriesResult,
  endTime,
} from '../anchor-series';
import { deriveAnchorId } from '../anchor-id';
import {
  FEATURE_KIND,
  isDirectDomainLeaf,
  isTopLevelByUser,
  withParentId,
  withPointAppearance,
  isAreaFeature,
  type Feature,
} from '../feature';
import { displayedIntervals, soleDirectDomainAt } from '../hierarchy/sole-direct-domain';
import { featureRecordAtIn } from '../editing/containing-history';
import { seriesCarriesOwner } from '../editing/ownerless-history';
import { samePointKey } from '../geo/seam';
import {
  aggregateRecordIntervals,
  directDomainReading,
  endedWithParentIntervals,
  existingChildIntervals,
  existenceIndexOf,
  existenceIntervals,
  keepsRecordedPresence,
  recordedChildrenAt,
  recordedChildrenWithin,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { AnchorId, FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { absorbRepeatedAnchorsAfterEdit } from './absorb-repeated-anchors';
import { copiesFormerChildren, LEAF_PERIOD_SOURCE, leafPeriodMint, makeAggregateLeafPeriod, restoreUnchangedLeafExtension, type LeafPeriod } from './aggregate-leaf-period';
import {
  directDomainIntervalsOf,
  directDomainYearsOf,
  dropDirectDomainRecordsOf,
  releaseDirectDomainWithin,
} from './direct-domain-records';
import { continueDissolvedEdits, continuesPrevious, dissolvedStayIn, endHereAt } from './dissolved-direct-domain';
import { parentCycleByIntervalEdit } from './interval-parent-cycle';
import { lostDirectDomainInputs, type LostDirectDomainInputs } from './direct-domain-inputs';
import { withoutSurfacedRecords } from './ended-records';
import { settleLeafParentsAfterIntervalEdit } from './leaf-parent-settle';
import {
  boundariesOf,
  changedHistoryIds,
  cutSeries,
  endsBefore,
  featurePresence,
  insideAny,
  intersectIntervals,
  mergeIntervals,
  overlapsAny,
  presenceOf,
  splitSeriesAtTimes,
  subtractIntervals,
  type TimeInterval,
} from './series-intervals';
import {
  directDomainYearsDroppedWith,
  dropVacatedDirectDomains,
  keepReleasedDirectDomains,
  settleVacatedAggregates,
  withAncestors,
} from './vacated-aggregates';
import { directDomainParentsIn, syncDirectDomainLooks } from '../promotion/direct-domain-follow';
import { carveLandFromParents, returnLandToParents } from '../promotion/return-land';

/**
 * `intervals` の中で `parentId` を上位領域として指す地物（`parentId` 自身は除く）。その地物自身の
 * 歴史の錨で調べる。
 */
export function directChildrenWithin(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
  include?: (feature: Feature) => boolean,
): readonly FeatureId[] {
  if (intervals.length === 0) return [];
  const out: FeatureId[] = [];
  for (const history of histories) {
    const id = history.featureId;
    if (id === parentId) continue;
    const entries = history.series.entries;
    const hit = entries.some((entry, i) => {
      const self = entry.anchor.snapshot.features.find((f) => f.id === id);
      if (self?.parentId !== parentId || include?.(self) === false) return false;
      return overlapsAny(entry.start, effectiveEnd(entries, i, calendar), intervals, calendar);
    });
    if (hit) out.push(id);
  }
  return out;
}

/**
 * `childIds` の各地物の所属を、`intervals` の中だけ `parentId` から `toParentId`（undefined なら
 * 最上位）へ付け替える。区間の境で歴史の錨を分け、外は元のまま残す。別の上位領域を指す歴史の錨は
 * 変えない。合体（結合）の確定が使う。
 */
export function repointParentWithin(
  histories: readonly FeatureHistory[],
  childIds: readonly FeatureId[],
  parentId: FeatureId,
  toParentId: FeatureId | undefined,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
  include?: (feature: Feature) => boolean,
): readonly FeatureHistory[] {
  if (intervals.length === 0 || childIds.length === 0) return histories;
  const targets = new Set<FeatureId>(childIds);
  return histories.map((history) => {
    const id = history.featureId;
    if (!targets.has(id)) return history;
    const pointsAtParent = (entry: AnchorEntry): boolean => {
      const self = entry.anchor.snapshot.features.find((f) => f.id === id);
      return self?.parentId === parentId && include?.(self) !== false;
    };
    // 区間の境目で分割する（その時刻に有効な歴史の錨が上位領域を指しているときだけ）。
    const series = splitSeriesAtTimes(history.series, id, boundariesOf(intervals), calendar, 'affiliationRewritten', pointsAtParent);
    let changed = false;
    const entries = series.entries.map((entry) => {
      if (!insideAny(entry.start, intervals, calendar) || !pointsAtParent(entry)) return entry;
      changed = true;
      return withEntrySnapshot(
        entry,
        createAnchorSnapshot(
          entry.anchor.snapshot.features.map((f) => (isAreaFeature(f) && f.id === id ? withParentId(f, toParentId) : f)),
          entry.anchor.snapshot.vertices,
        ),
      );
    });
    if (!changed) return history;
    return { featureId: id, series: normalizeSeries(entries, calendar) };
  });
}

/** 下位領域と区間の列 `children` のうち、`t` に効いているものの id（重複なし）。 */
function childrenAt(
  children: ReturnType<typeof existingChildIntervals>,
  t: TimePoint,
  calendar: Calendar,
): readonly FeatureId[] {
  return [...new Set(children.filter(({ interval }) => insideAny(t, [interval], calendar)).map(({ childId }) => childId))];
}

/** 「ここで終了」は全期間の削除ではない。実際に有効な期間が 1 つも残らない集約地物も拒否する。 */
export type EndHereSurvivalRefusal = 'endNotAfterStart' | 'endHereNoSurvivingPeriod';

/**
 * ［この年で終了する］を断る理由。断らないなら null。`at` が、途切れずに続く記録の始まりなら、
 * 終わらせる古い記録が無いので `endNotAfterStart`。より古い歴史の錨から続いているなら断らない
 * （{@link endHereAt} がその歴史の錨を消す）。上位領域がどの年にも存在しなくなるだけなら
 * 断らない。
 */
export function endHereSurvivalRefusal(
  series: AnchorSeries,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  getIndex: () => ExistenceIndex,
  expectedAnchorId?: AnchorId,
): EndHereSurvivalRefusal | null {
  const resolved = resolveAt(series, at, calendar);
  if (resolved.kind !== 'present' || (expectedAnchorId !== undefined && resolved.entry.anchor.id !== expectedAnchorId)) {
    return null;
  }
  const position = series.entries.indexOf(resolved.entry);
  if (compare(at, resolved.entry.start, calendar) <= 0 && !continuesPrevious(series, featureId, position, calendar)) return 'endNotAfterStart';
  const cut: TimeInterval = { start: at, end: effectiveEnd(series.entries, position, calendar) };
  const self = resolved.entry.anchor.snapshot.features.find((f) => f.id === featureId);
  if (self?.kind !== FEATURE_KIND.Aggregate) return null;
  const index = getIndex();
  const periods = existenceIntervals(index, featureId);
  const { start, end } = cut;
  // 下位領域の無い集約地物の歴史の錨は、数えない。切る区間の外に一部でも残ればよい。
  const removesAll = periods.length > 0 && periods.every((period) =>
    compare(start, period.start, calendar) <= 0 &&
    (end === null || (period.end !== null && compare(period.end, end, calendar) <= 0)),
  );
  if (!removesAll) return null;
  // 地物を持たない歴史の錨だけになると、系列ごと消えるので、空の記録は残らない。
  const remaining = cutSeries(series, featureId, [cut], calendar);
  return seriesCarriesOwner(remaining, featureId) ? 'endHereNoSurvivingPeriod' : null;
}

/** 集約地物として実際に下位領域を持つ区間。 */
function childPresenceIntervals(
  index: ExistenceIndex,
  aggId: FeatureId,
  records = aggregateRecordIntervals(index, aggId),
): readonly TimeInterval[] {
  return intersectIntervals(records, existenceIntervals(index, aggId), index.calendar);
}

/** 集約地物として記録がある区間を、実際に下位領域が存在する区間と空の区間に分ける。 */
function childPresenceSplit(
  index: ExistenceIndex,
  aggId: FeatureId,
): { readonly records: readonly TimeInterval[]; readonly empty: readonly TimeInterval[]; readonly withChildren: readonly TimeInterval[] } {
  const records = aggregateRecordIntervals(index, aggId);
  const withChildren = childPresenceIntervals(index, aggId, records);
  return { records, empty: subtractIntervals(records, withChildren, index.calendar), withChildren };
}

/** 系列 `series` で、`featureId` が集約地物として存在する区間（隣り合うものはつなぐ）。 */
function aggregateIntervalsOf(series: AnchorSeries, featureId: FeatureId, calendar: Calendar): readonly TimeInterval[] {
  const out: TimeInterval[] = [];
  series.entries.forEach((entry, i) => {
    if (!entry.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Aggregate)) return;
    const end = effectiveEnd(series.entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) return;
    out.push({ start: entry.start, end });
  });
  return mergeIntervals(out, calendar);
}

/**
 * 存続期間の編集で、集約地物 `featureId` の歴史の錨が、編集の前には集約地物でなかった
 * 年（末端地物の期間や、存在しなかった年）へ広がり、下位領域が 1 つも無い区間。`before` は編集の
 * 前、`after` は延ばした期間を末端地物にした後の記録。
 *
 * 確定すると、末端地物として存在した年が、下位領域の無い集約地物の記録になり、地物が黙って
 * 消える。下位領域の無い年は末端地物、できた年から集約地物、という決まりに合わないので、
 * 編集を断るために使う。
 *
 * - 編集の前に下位領域を一度も持たない集約地物は、直す元の形が無いので対象にしない。
 * - 終了年を消して広がった年 `reopened` は、終わりを取り消しただけなので数えない。
 */
function aggregateWidenedWithoutChildren(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  featureId: FeatureId,
  reopened: readonly TimeInterval[],
  calendar: Calendar,
): readonly TimeInterval[] {
  const ownBefore = before.find((h) => h.featureId === featureId);
  const ownAfter = after.find((h) => h.featureId === featureId);
  if (ownBefore === undefined || ownAfter === undefined) return [];
  if (childPresenceSplit(existenceIndexOf(before, calendar), featureId).withChildren.length === 0) return [];
  const widened = subtractIntervals(
    aggregateIntervalsOf(ownAfter.series, featureId, calendar),
    mergeIntervals([...aggregateIntervalsOf(ownBefore.series, featureId, calendar), ...reopened], calendar),
    calendar,
  );
  if (widened.length === 0) return [];
  return intersectIntervals(widened, childPresenceSplit(existenceIndexOf(after, calendar), featureId).empty, calendar);
}

/** `after` で無くなった、`featureId` の末端地物の歴史の錨と、`before` で効いていた区間。 */
function deletedLeafEntries(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): readonly { readonly entry: AnchorEntry; readonly interval: TimeInterval }[] {
  const entriesIn = (histories: readonly FeatureHistory[]) => histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
  const kept = new Set(entriesIn(after).map((e) => e.anchor.id));
  const entries = entriesIn(before);
  return entries.flatMap((entry, i) =>
    !kept.has(entry.anchor.id) &&
    entry.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Leaf)
      ? [{ entry, interval: { start: entry.start, end: effectiveEnd(entries, i, calendar) } }]
      : []);
}

/**
 * 集約地物 `aggId` に下位領域が 1 つも無い区間。延ばした期間を末端地物にするのに使う。
 * 一度も下位領域を持たない集約地物は、その区間を無くすと地物ごと消えるので、空を返す。
 */
export function emptyAggregateIntervals(
  histories: readonly FeatureHistory[],
  aggId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const split = childPresenceSplit(existenceIndexOf(histories, calendar), aggId);
  return split.withChildren.length > 0 ? split.empty : [];
}

/**
 * 下位領域を全て失って、その年から存在しなくなった別の集約地物（{@link cascadedEnds}）。
 * どの年にも存在しなくなったものだけ、記録ごと消す。
 */
export interface CascadedEnd {
  readonly featureId: FeatureId;
  readonly at: TimePoint;
  /** どの年にも存在しなくなり、記録も全部無くなったか。 */
  readonly whole: boolean;
  /** `whole` のとき、一緒に消えた直轄領の記録の年（古い順。無ければ空）。 */
  readonly droppedDirectDomainYears: readonly TimeInterval[];
  /**
   * どの年にも存在しなくなったか。`whole` が偽でこれが真なら、消すとほかの地物に影響するので、
   * 記録を残してある（{@link settleVacatedAggregates}）。
   */
  readonly existsNowhere: boolean;
  /** 下位領域が戻って、また現れる年。戻らなければ null。 */
  readonly returnsAt: TimePoint | null;
  /** また現れるときに、形を持つ末端地物として現れるか。 */
  readonly returnsAsLeaf: boolean;
  /**
   * `returnsAt` より前のどの年にも存在しないか。終わってまた現れるのではなく、`returnsAt` から
   * 始まる。
   */
  readonly startsLater: boolean;
}

/**
 * 直轄領 `featureId` の、記録はあるが存在しない区間（上位領域がまだ始まっていない年など）を、
 * 指している上位領域ごとに返す。上位領域が 1 枚の面の年は含めない。その年は `leaf-parent-settle.ts`
 * が扱うため、所属を外してはいけない。
 */
function directDomainAbsences(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const out = new Map<FeatureId, readonly TimeInterval[]>();
  const index = existenceIndexOf(histories, calendar);
  for (const { directDomainOf } of index.spansOf.get(featureId) ?? []) {
    if (directDomainOf === undefined || out.has(directDomainOf)) continue;
    const absent = subtractIntervals(
      directDomainReading(index, featureId, directDomainOf).absent, existenceIntervals(index, directDomainOf), calendar,
    );
    if (absent.length > 0) out.set(directDomainOf, absent);
  }
  return out;
}

/**
 * 地物 `featureId` の記録がある区間（{@link featurePresence}）から、直轄領の記録はあるが
 * 存在しない年を除いたもの。集約地物は、下位領域の無い年も、記録があれば入れる。
 */
export function livePresence(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const recorded = featurePresence(histories, featureId, calendar);
  const { absent } = directDomainReading(existenceIndexOf(histories, calendar), featureId);
  return absent.length === 0 ? recorded : subtractIntervals(recorded, absent, calendar);
}

/**
 * 直轄領の系列を `before` から `after` へ編集したとき、記録はあるが存在しない区間
 * `absences`（編集の後。上位領域ごと）のうち、ふつうの地物として存在させる区間。編集と関係の無い
 * 年は、存在しないまま残す。
 *
 * - 開始年を区間の途中へ動かした: 動かした先の年から、区間の終わりまで。
 * - 終了年を区間の途中に書いた: 区間の始まりから、その年まで。
 * - 終了年を外した: その歴史の錨が覆う年の全部。
 * - ほか（隣の歴史の錨を動かしたか消して広がった年など）: 編集で新しくそうなった年だけ。
 *
 * `absentBefore` は、編集の前に存在しなかった区間の全部。
 */
function releasedByOwnEdit(
  before: AnchorSeries,
  after: AnchorSeries,
  absences: ReadonlyMap<FeatureId, readonly TimeInterval[]>,
  absentBefore: readonly TimeInterval[],
  calendar: Calendar,
): { readonly ok: true; readonly intervals: readonly TimeInterval[] } | { readonly ok: false; readonly reason: RejectReason } {
  const gaps = mergeIntervals([...absences.values()].flat(), calendar);
  const present = mergeIntervals(subtractIntervals(presenceOf(after, calendar), gaps, calendar), calendar);
  const intervals: TimeInterval[] = [];
  let cutShort = false;
  for (const gap of gaps) {
    intervals.push(...subtractIntervals([gap], absentBefore, calendar));
    after.entries.forEach(({ anchor, start, end }, j) => {
      const i = before.entries.findIndex((b) => b.anchor.id === anchor.id);
      const was = before.entries[i];
      if (was === undefined) return;
      const own = { start, end: effectiveEnd(after.entries, j, calendar) };
      if (compare(was.start, start, calendar) !== 0 && insideAny(start, [gap], calendar)) intervals.push({ start, end: gap.end });
      if (was.end !== null && end === null) intervals.push(...intersectIntervals([own], [gap], calendar));
      const endsInside = end !== null && compare(gap.start, end, calendar) < 0 &&
        (gap.end === null || compare(end, gap.end, calendar) <= 0);
      const endedAt = effectiveEnd(before.entries, i, calendar);
      if (!endsInside || (endedAt !== null && compare(endedAt, end, calendar) === 0)) return;
      if (!present.some((iv) => iv.end !== null && compare(iv.end, gap.start, calendar) === 0)) cutShort = true;
      intervals.push({ start: gap.start, end: endTime(end) });
    });
  }
  if (cutShort) return { ok: false, reason: { code: 'endNotAfterStart' } };
  return { ok: true, intervals: mergeIntervals(intervals, calendar) };
}

/**
 * 直轄領の系列を `before` から `after` へ編集したとき、どの年にも存在していなかった歴史の錨が、
 * ほかの歴史の錨を動かしたか消したために、新しく効くようになった区間。残すと、
 * 直轄領の開始年をより新しい年へ動かしても、見えていなかった古い形で元の年から存在し続ける。
 *
 * その歴史の錨自身を編集した分は数えない。存在していたかは、指している上位領域の年
 * `yearsOf` で、歴史の錨ごとに決める。
 */
function surfacedDormantIntervals(
  before: AnchorSeries,
  after: AnchorSeries,
  featureId: FeatureId,
  yearsOf: (parentId: FeatureId) => readonly TimeInterval[],
  calendar: Calendar,
): readonly TimeInterval[] {
  const othersEdited = (id: AnchorId): boolean =>
    before.entries.some((b) => {
      if (b.anchor.id === id) return false;
      const now = after.entries.find((a) => a.anchor.id === b.anchor.id);
      return now === undefined || compare(now.start, b.start, calendar) !== 0;
    });
  return before.entries.flatMap((was, i) => {
    const self = was.anchor.snapshot.features.find((f) => f.id === featureId);
    if (self?.parentId === undefined || !isDirectDomainLeaf(self) || !othersEdited(was.anchor.id)) return [];
    const wasSpan = { start: was.start, end: effectiveEnd(before.entries, i, calendar) };
    if (intersectIntervals([wasSpan], yearsOf(self.parentId), calendar).length > 0) return [];
    const j = after.entries.findIndex((a) => a.anchor.id === was.anchor.id);
    const now = after.entries[j];
    if (now === undefined || compare(now.start, was.start, calendar) !== 0) return [];
    return subtractIntervals([{ start: now.start, end: effectiveEnd(after.entries, j, calendar) }], [wasSpan], calendar);
  });
}

/**
 * 上位領域 `parentId` の集約地物の記録が、元の終了年より新しい年へ延びたとき、その年で一緒に
 * 終わっていた直轄領の記録を、延びた先まで延ばす。直轄領により新しい記録があれば、その手前まで。
 * 終わりのある国の中に描いてできた直轄領は、国と同じ年に終わるので、延ばさないと土地が欠ける。
 * 利用者が同じ年に終わらせた直轄領も、記録からは見分けられないので延びる。
 */
function continueDirectDomainsWithParent(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  before: AnchorSeries,
  after: AnchorSeries,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const recorded = featurePresence([{ featureId: parentId, series: before }], parentId, calendar);
  const longer = aggregateIntervalsOf(after, parentId, calendar);
  const continued = aggregateIntervalsOf(before, parentId, calendar).flatMap(({ end }) =>
    end === null
      ? []
      : subtractIntervals(intersectIntervals(longer, [{ start: end, end: null }], calendar), recorded, calendar)
        .filter((iv) => compare(iv.start, end, calendar) === 0));
  if (continued.length === 0) return histories;
  return histories.map((h) => {
    let changed = false;
    const entries = h.series.entries.map((entry, i) => {
      const { end } = entry;
      const on = end === null ? undefined : continued.find((iv) => compare(iv.start, end, calendar) === 0);
      if (on === undefined || end === null || !entry.anchor.snapshot.features.some(
        (f) => f.id === h.featureId && f.parentId === parentId && isDirectDomainLeaf(f))) return entry;
      const next = h.series.entries[i + 1]?.start ?? null;
      if (next !== null && compare(next, end, calendar) <= 0) return entry;
      changed = true;
      const reachesNext = next !== null && (on.end === null || compare(next, on.end, calendar) <= 0);
      return withEntryEnd(entry, reachesNext ? null : on.end);
    });
    return changed ? { featureId: h.featureId, series: { entries } } : h;
  });
}

/**
 * 上位領域の開始年をより古い年へ動かしたとき、増えた区間のうち、すでに州がある年にも、元の開始年の
 * 直轄領の土地を持たせる。州の無い年は、別の処理が 1 枚の面にする。写すのは元の開始年から始まる
 * 直轄領だけで、記録のある期間は書き換えない。
 */
function continueDirectDomainsBeforeParent(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  parentId: FeatureId,
  lead: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const parent = before.find((h) => h.featureId === parentId);
  if (parent === undefined || lead.length === 0) return after;
  const index = existenceIndexOf(after, calendar);
  const pointing = index.pointingAt.get(parentId) ?? [];
  const ordinary = mergeIntervals(pointing.flatMap(({ childId, span }) =>
    span.directDomainOf === undefined
      ? intersectIntervals([span.interval], existenceIntervals(index, childId), calendar)
      : []), calendar);
  if (ordinary.length === 0) return after;
  const recordedDomains = mergeIntervals(pointing.flatMap(({ span }) =>
    span.directDomainOf === parentId ? [span.interval] : []), calendar);
  const aggregate = aggregateRecordIntervals(index, parentId);
  let current = after;
  for (const added of lead) {
    const end = added.end;
    if (end === null || !parent.series.entries.some((entry) =>
      compare(entry.start, end, calendar) === 0 && entry.anchor.snapshot.features.some(
        (f) => f.id === parentId && f.kind === FEATURE_KIND.Aggregate))) continue;
    // 元の開始と一緒に始まる直轄領は一意に決まる場合だけ続ける。
    const sources = before.flatMap((h) => h.series.entries.flatMap((entry) =>
      compare(entry.start, end, calendar) === 0 && entry.anchor.snapshot.features.some(
        (f) => f.id === h.featureId && f.parentId === parentId && isDirectDomainLeaf(f))
        ? [{ id: h.featureId, entry }] : []));
    const source = sources.length === 1 ? sources[0] : undefined;
    const own = source === undefined ? undefined : current.find((h) => h.featureId === source.id);
    if (source === undefined || own === undefined) continue;
    const wanted = intersectIntervals(intersectIntervals([added], aggregate, calendar), ordinary, calendar);
    const uncovered = subtractIntervals(subtractIntervals(wanted, recordedDomains, calendar), presenceOf(own.series, calendar), calendar);
    if (uncovered.length === 0) continue;
    const entries = [...own.series.entries];
    for (const period of uncovered) {
      const original = entries.findIndex((e) => e.anchor.id === source.entry.anchor.id);
      // 直轄領の元の開始までつながるなら、元の歴史の錨の番号を保って開始だけ動かす。
      if (original >= 0 && period.end !== null && compare(period.end, entries[original]!.start, calendar) === 0) {
        const entry = entries[original]!;
        entries[original] = withEntryStart(entry, period.start);
      } else {
        const anchor = withUniqueAnchorId(entries, createAnchor(deriveAnchorId(own.featureId, period.start), source.entry.anchor.snapshot));
        entries.push(splitOffEntry('directDomainRecord', source.entry, anchor, period.start, period.end));
      }
    }
    const updated = { featureId: own.featureId, series: normalizeSeries(entries, calendar) };
    current = current.map((h) => h === own ? updated : h);
  }
  return current;
}

/** 終わりを外すか、より新しい年へ延ばした期間で、元の上位領域の下へ戻る下位領域。 */
export interface RestoredChild {
  readonly featureId: FeatureId;
  /** 戻した最初の年（延ばした期間の始まり）。 */
  readonly from: TimePoint;
  /** 延ばした期間のうち、この地物の下に戻る区間。延ばす前から所属していた区間は含まない。 */
  readonly intervals: readonly TimeInterval[];
}

/** 確定後に、実際に元の所属へ戻った最初の時点を知らせる。 */
export function visibleRestoredChildren(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  restored: readonly RestoredChild[],
  calendar: Calendar,
): readonly { readonly featureId: FeatureId; readonly from: TimePoint }[] {
  if (restored.length === 0) return [];
  const index = existenceIndexOf(histories, calendar);
  const parentPeriods = existenceIntervals(index, parentId);
  const byChild = new Map<FeatureId, TimeInterval[]>();
  for (const { childId, interval } of existingChildIntervals(index, parentId)) {
    const spans = byChild.get(childId);
    if (spans === undefined) byChild.set(childId, [interval]);
    else spans.push(interval);
  }
  return restored.flatMap(({ featureId, intervals }) => {
    const linked = intersectIntervals(intervals, byChild.get(featureId) ?? [], calendar);
    const from = intersectIntervals(linked, parentPeriods, calendar)[0]?.start;
    return from === undefined ? [] : [{ featureId, from }];
  });
}

/** {@link editFeatureInterval} の結果。 */
export type FeatureIntervalEditResult =
  | {
      readonly ok: true;
      readonly histories: readonly FeatureHistory[];
      /**
       * 土地の受け渡しや作り替えで記録が書き換えられた地物。編集した地物の上位領域とその直轄領が
       * 対象で、作成した地物と削除した地物も含む。
       */
      readonly landRewritten: readonly FeatureId[];
      /**
       * 存在しなくなる区間でこの地物を指す直接の下位領域。所属は指したままで、その区間では
       * 最上位として扱う。
       */
      readonly promoted: readonly FeatureId[];
      /** 存在しなくなる区間（編集の前は存在し、後は存在しない）。空なら、何も失われない。 */
      readonly lost: readonly TimeInterval[];
      /** 下位領域を全て失って、その年から存在しなくなった集約地物（1-1）。 */
      readonly cascaded: readonly CascadedEnd[];
      /** 終わりを外すか、より新しい年へ延ばした期間で、元の所属へ戻る直接の下位領域。 */
      readonly restored: readonly RestoredChild[];
      /**
       * 編集した集約地物の、延ばした期間のうち下位領域の無い区間を末端地物にしたもの（古い順）。
       * 開始年を動かした期間は区間の終わりの年の形（`following`）、終了年を延ばした期間は直前の
       * 年の形（`preceding`）を写す。終了年を消した期間は写さない。
       *
       * 画面の知らせに使うので、後の作り替えで直轄領を持つ集約地物に戻った分は入れない。
       */
      readonly leafPeriods: readonly LeafPeriod[];
      /**
       * 編集した集約地物の、延ばした期間（終了年を消した分は除く）のうち下位領域が無く、形を
       * 持たせた区間（古い順）。`leafPeriods` と違い、作り替えで直轄領を持つ集約地物に戻った分も
       * 入る。どちらの場合もその年から土地が地図に現れるので、確定処理では、この区間の始まりから
       * 重なりと自動配色を調べる。`leafPeriods` で調べると、直轄領を持って続く年の重なりを
       * 見落とす。
       */
      readonly landGained: readonly TimeInterval[];
    }
  /** `reason` が `null` なら、自分の系列が無い。呼び手が歴史の錨の id を添えて断る。 */
  | { readonly ok: false; readonly reason: RejectReason | null };

/** 終了年を書き入れた・書き換えた・消した歴史の錨 1 本。 */
interface EndEdit {
  /** その歴史の錨の始まり（編集で動かない）。 */
  readonly start: TimePoint;
  /** 編集の前に、その歴史の錨が覆っていた年の終わり（null は「ずっと先まで」）。 */
  readonly previousEnd: TimePoint | null;
  /** 編集の後に覆う年の終わり。 */
  readonly end: TimePoint | null;
  /** 編集の前に、終了年が書かれていたか。 */
  readonly hadWrittenEnd: boolean;
  /** 書かれていた終了年を消したか。 */
  readonly cleared: boolean;
}

/**
 * 編集の前後の系列 `was`・`now` から、終了年だけが変わった歴史の錨を取り出す（{@link EndEdit}）。
 * 開始年を動かしたり、歴史の錨を消したりした編集では、隣の終了年が変わっても取り出さない。
 */
function endEditsOf(was: AnchorSeries, now: AnchorSeries, featureId: FeatureId, calendar: Calendar): readonly EndEdit[] {
  const out: EndEdit[] = [];
  const previous = new Map(was.entries.map((entry, i) => [entry.anchor.id, { entry, end: effectiveEnd(was.entries, i, calendar) }] as const));
  const sameStart = (entry: AnchorEntry): boolean => {
    const old = previous.get(entry.anchor.id)?.entry;
    return old !== undefined && compare(old.start, entry.start, calendar) === 0;
  };
  if (was.entries.length === now.entries.length && now.entries.every(sameStart)) {
    now.entries.forEach((entry, i) => {
      const old = previous.get(entry.anchor.id)!;
      const same = old.entry.end === null || entry.end === null
        ? old.entry.end === entry.end
        : compare(old.entry.end, entry.end, calendar) === 0;
      if (same) return;
      out.push({ start: entry.start, previousEnd: old.end, end: effectiveEnd(now.entries, i, calendar), hadWrittenEnd: old.entry.end !== null, cleared: entry.end === null });
    });
  }
  // 延ばした歴史の錨を元の終了年で分け、新しい側の所属だけを書き換えた形も、終了年を延ばした
  // 編集とみなす。みなさないと、下位領域が戻らない。より新しい記録の開始年を動かした形とは、
  // {@link isSplitContinuation} で見分ける。
  if (now.entries.length === was.entries.length + 1) {
    now.entries.forEach((entry, i) => {
      if (previous.has(entry.anchor.id)) return;
      const old = was.entries.find((e) => e.end !== null && compare(e.end, entry.start, calendar) === 0);
      if (old === undefined || old.end === null) return;
      const head = now.entries.find((e) => e.anchor.id === old.anchor.id);
      if (head === undefined || compare(head.start, old.start, calendar) !== 0) return;
      if (!isSplitContinuation(old, entry, featureId)) return;
      out.push({ start: old.start, previousEnd: endTime(old.end), end: effectiveEnd(now.entries, i, calendar), hadWrittenEnd: true, cleared: entry.end === null });
    });
  }
  return out;
}

/**
 * 終了年の編集 `edits` の後にその歴史の錨が覆う年のうち、編集の前 `before` に最後に存在した
 * 年より新しい年。下位領域が全部終わった後も続けたいときは、利用者が終了年に年を書き入れる。
 *
 * - 最後に存在した年は、編集した歴史の錨を含む、途切れずに続く記録の中で探す。
 *   一度も存在しなければ、延ばした分だけを数える。
 * - その間の歴史の錨も、記録が続いている限り入れる。
 * - 途中の年だけ下位領域が無く、その後にまた存在する区間は入れない。
 * - 終了年を消した編集は数えない。終わりを取り消すだけで、下位領域の無い年は存在しないまま残る。
 */
function yearsPastLastExistence(
  before: readonly FeatureHistory[],
  featureId: FeatureId,
  edits: readonly EndEdit[],
  calendar: Calendar,
): readonly TimeInterval[] {
  const own = before.find((h) => h.featureId === featureId);
  if (own === undefined || edits.length === 0) return [];
  const existed = existenceIntervals(existenceIndexOf(before, calendar), featureId);
  const covered = presenceOf(own.series, calendar);
  return edits.flatMap(({ start, previousEnd, end, cleared }): TimeInterval[] => {
    if (cleared) return [];
    const run = covered.find((iv) => insideAny(start, [iv], calendar));
    if (run === undefined) return [];
    const last = intersectIntervals(existed, [run], calendar).at(-1);
    const from = last === undefined ? previousEnd : last.end;
    if (from === null) return [];
    const begin = compare(run.start, from, calendar) > 0 ? run.start : from;
    return endsBefore(begin, end, calendar) ? [{ start: begin, end }] : [];
  });
}

interface CoreEdit {
  readonly histories: readonly FeatureHistory[];
  readonly promoted: readonly FeatureId[];
  readonly lost: readonly TimeInterval[];
  /** 終わりを外すか、より新しい年へ延ばした期間で、元の所属へ戻る直接の下位領域。 */
  readonly restored: readonly RestoredChild[];
  /** 終了年を書き入れた・書き換えた・消した歴史の錨。 */
  readonly endEdits: readonly EndEdit[];
  /**
   * より古い記録の終わりに続けて延ばした期間（終了年を外したか、より新しい年へ延ばした分）。
   * 開始年を動かした分は入らない。
   */
  readonly extended: readonly TimeInterval[];
  /**
   * 編集で新しく覆うようになった区間（`extended` と、開始年を動かした分など）。`lost` と同じく、
   * 歴史の錨が覆う区間の差で数える。形を無くした年の、地物の載っていない歴史の錨が覆う年は、
   * 前後とも覆う側に入るので、そこに地物がまた載っても、ここには入らない。
   */
  readonly gained: readonly TimeInterval[];
}

type CoreResult =
  | { readonly ok: true; readonly value: CoreEdit }
  | { readonly ok: false; readonly reason: RejectReason | null };

/**
 * `tail` が、`was` を分けた新しい側か。延ばした期間の所属だけを書き換えるために、元の終了年で
 * 分けることがある。編集した地物の所属と、直轄領・最上位の印のほかは、
 * 中身が同じでなければならない。より新しい記録の開始年を動かした形と、ここで見分ける。
 */
function isSplitContinuation(was: AnchorEntry, tail: AnchorEntry, featureId: FeatureId): boolean {
  const before = was.anchor.snapshot;
  const after = tail.anchor.snapshot;
  if (before.features.length !== after.features.length) return false;
  if (before.vertices !== after.vertices) {
    if (before.vertices.byId.size !== after.vertices.byId.size) return false;
    for (const [id, vertex] of before.vertices.byId) {
      if (after.vertices.byId.get(id) !== vertex) return false;
    }
  }
  const ignored = new Set(['parentId', 'topLevelByUser', 'directDomain', 'directDomainNamedByUser', 'directDomainColorByUser']);
  return after.features.every((f) => {
    const counterpart = before.features.find((g) => g.id === f.id);
    if (counterpart === undefined) return false;
    if (f.id !== featureId) return f === counterpart;
    const keys = new Set([...Object.keys(f), ...Object.keys(counterpart)]);
    return [...keys].every(
      (key) =>
        ignored.has(key) ||
        (f as unknown as Record<string, unknown>)[key] ===
          (counterpart as unknown as Record<string, unknown>)[key],
    );
  });
}

function coreEdit(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  op: (series: AnchorSeries) => SeriesResult,
  calendar: Calendar,
): CoreResult {
  const own = histories.find((h) => h.featureId === featureId);
  if (own === undefined) return { ok: false, reason: null };
  // 地物の載る歴史の錨が 1 つも残らない編集では、系列ごと消す（`editing/ownerless-history.ts`）。
  // 形を無くした年の、空の歴史の錨だけが残る形。空の系列として扱えば、存在しなくなる区間が、
  // 地物の存在した年の全部になる。
  const yearsBefore = (parentId: FeatureId) => directDomainYearsOf(existenceIndexOf(histories, calendar), parentId);
  const carrying = (series: AnchorSeries): SeriesResult => {
    const result = op(series);
    if (!result.ok) return result;
    if (!seriesCarriesOwner(result.series, featureId)) return { ok: true, series: { entries: [] } };
    const surfaced = surfacedDormantIntervals(series, result.series, featureId, yearsBefore, calendar);
    return { ok: true, series: surfaced.length === 0 ? result.series : cutSeries(result.series, featureId, surfaced, calendar) };
  };
  const trial = carrying(own.series);
  if (!trial.ok) return { ok: false, reason: trial.reason };
  // 存在しなくなるのは、覆わなくなった区間のうち、編集の前に地物が載っていた部分だけ。覆う
  // 区間だけで数えると、空の歴史の錨を短くしたときに、もともと最上位として扱っていた下位領域まで
  // 「最上位になる」と数えてしまう。
  const loadedBefore = featurePresence(histories, featureId, calendar);
  const lost = intersectIntervals(
    subtractIntervals(presenceOf(own.series, calendar), presenceOf(trial.series, calendar), calendar),
    loadedBefore,
    calendar,
  );

  let base: readonly FeatureHistory[] = histories;
  const index = base.findIndex((h) => h.featureId === featureId);
  const history = index >= 0 ? base[index] : undefined;
  if (history === undefined) return { ok: false, reason: null };
  const run = carrying(history.series);
  if (!run.ok) return { ok: false, reason: run.reason };
  // 地物の載る歴史の錨が残らない系列は消す。
  base =
    run.series.entries.length === 0
      ? base.filter((_, i) => i !== index)
      : base.map((h, i) => (i === index ? { featureId, series: run.series } : h));

  base = continueDirectDomainsWithParent(base, featureId, own.series, run.series, calendar);

  const children = directChildrenWithin(base, featureId, lost, calendar);
  // 直轄領の記録は、F が存在しなくなる区間でも書き換えない。F が終わった後はふつうの最上位の地物と
  // 読まれ、F がまた存在すれば直轄領に戻るので、「最上位になる下位領域」には数えない。
  //
  // 数えるのは、存在しなくなる区間の中で、ふつうの下位領域として F を指すものだけ。より古い年に
  // 直轄領だったものも、その区間にふつうの下位領域なら数える。
  const promoted = children.filter((id) => {
    const own = base.find((h) => h.featureId === id);
    return own?.series.entries.some((entry, i) => {
      const self = entry.anchor.snapshot.features.find((f) => f.id === id);
      return self?.parentId === featureId && !isDirectDomainLeaf(self) &&
        overlapsAny(entry.start, effectiveEnd(own.series.entries, i, calendar), lost, calendar);
    }) ?? false;
  });

  // 終わりを外すか後ろへ延ばした期間では、下位領域が元の所属へ戻る。終わらせるときに所属を
  // 外さないので、下位領域の歴史の錨は書き換えない。最上位や別の上位領域の下にある記録は、
  // その所属のまま残る。
  //
  // 延ばした区間は、同じ歴史の錨（id も開始も同じ）の終わりが後ろへ動いた分で求める。
  // 覆う区間の差だけで見ると、後の歴史の錨の開始を、前の終わりまで動かした形も拾ってしまう。
  // 歴史の錨を消す編集も対象にしない。
  const gained = subtractIntervals(presenceOf(run.series, calendar), presenceOf(own.series, calendar), calendar);
  const endEdits = endEditsOf(own.series, run.series, featureId, calendar);
  const grown = endEdits.flatMap(({ start, previousEnd, end, hadWrittenEnd }): { before: TimeInterval; added: TimeInterval }[] =>
    hadWrittenEnd && previousEnd !== null && endsBefore(previousEnd, end, calendar)
      ? [{ before: { start, end: previousEnd }, added: { start: previousEnd, end } }]
      : []);
  const extended = intersectIntervals(grown.map((g) => g.added), gained, calendar);
  const restored: RestoredChild[] = [];
  if (extended.length > 0) {
    const indexBefore = existenceIndexOf(histories, calendar);
    const yearsBeforeEnd = grown.flatMap(({ before, added }) => (overlapsAny(added.start, added.end, extended, calendar) ? [before] : []));
    const trace = recordedChildrenWithin(
      indexBefore,
      featureId,
      intersectIntervals(aggregateRecordIntervals(indexBefore, featureId), yearsBeforeEnd, calendar),
    );
    // 戻る下位領域は、実際の所属で数える。延ばした区間のうち F が存在する年に存在し、F を指すもの
    // （直轄領を除く）。終了させた年より新しい年に加わったものも入る。
    const returning = new Map<FeatureId, TimeInterval[]>();
    const indexAfter = existenceIndexOf(base, calendar);
    const parentPresent = intersectIntervals(extended, existenceIntervals(indexAfter, featureId), calendar);
    for (const { childId, interval } of existingChildIntervals(indexAfter, featureId)) {
      if (childId === featureId) continue;
      const intervals = subtractIntervals(
        intersectIntervals([interval], parentPresent, calendar),
        directDomainIntervalsOf(base, childId, featureId, calendar),
        calendar,
      );
      if (intervals.length > 0) returning.set(childId, [...(returning.get(childId) ?? []), ...intervals]);
    }
    // 並びは、終わらせる前からいた下位領域を先にし、後に加わった下位領域は戻る年の順に後ろへ置く。
    const traceOrder = new Map(trace.map((id, i) => [id, i] as const));
    for (const [childId, intervals] of returning) {
      const merged = mergeIntervals(intervals, calendar);
      restored.push({ featureId: childId, from: merged[0]!.start, intervals: merged });
    }
    restored.sort((a, b) => {
      const byTrace = (traceOrder.get(a.featureId) ?? trace.length) - (traceOrder.get(b.featureId) ?? trace.length);
      return byTrace !== 0 ? byTrace : compare(a.from, b.from, calendar);
    });
  }

  // 編集した地物自身の所属も、上位領域が存在しない年のために外さない。最上位と読まれるので、
  // 歴史の錨は増えない。上位領域が末端地物の年は、`leaf-parent-settle.ts` に任せる。
  //
  // 例外は、上位領域がまだ始まっていない年など、直轄領が存在しないと読まれる年。指したままだと、
  // 開始年をその年へ動かしても地図に出ない。この編集で存在させる区間だけ、所属と印を外して、
  // ふつうの最上位の地物にする。編集と関係の無い区間は変えない。
  const absences = directDomainAbsences(base, featureId, calendar);
  const absentBefore = mergeIntervals([...directDomainAbsences(histories, featureId, calendar).values()].flat(), calendar);
  const existed = (all: readonly FeatureHistory[]): boolean => livePresence(all, featureId, calendar).length > 0;
  if (absences.size > 0) {
    const released = releasedByOwnEdit(own.series, run.series, absences, absentBefore, calendar);
    if (!released.ok) return { ok: false, reason: released.reason };
    base = releaseDirectDomainWithin(base, featureId, released.intervals, calendar);
    // 存在する年の歴史の錨が 1 つも残らず、存在しない年の記録だけが残る（歴史の錨の削除）。
    if (existed(histories) && !existed(base)) return { ok: false, reason: { code: 'wouldBeEmpty' } };
  }

  return { ok: true, value: { histories: base, promoted, lost, restored, endEdits, extended, gained } };
}

/** {@link editFeatureInterval} の省略できる入力。 */
export interface EditFeatureIntervalOptions {
  /**
   * 末端地物にする区間の新しい id で、記録には無いが避けるもの（吸着の控えが指す頂点）。
   * 記録の中の id は、いつも避ける。
   */
  readonly avoidIds?: ReadonlySet<string>;
  /** 同じ保存の後続操作で実際に属性を直す年。その年に及ぶ写しは、解除だけで消さない。 */
  readonly pendingAttributeAt?: TimePoint;
}

/**
 * 地物 `featureId` の存続期間を `op` で編集し、所属の記録も合わせて直す。自分の系列が無ければ
 * `reason: null`。次の順に行う。
 *
 * 1. 編集を当て、直轄領の記録を直す。
 * 2. 集約地物の、延ばした期間に下位領域の無い区間があれば、末端地物にする
 *    （`aggregate-leaf-period.ts`）。写せなければ断る。
 * 3. 集約地物の歴史の錨が、同じ地物が末端地物だった年へ広がり、下位領域が無いなら断る
 *    （`aggregateWithoutChildren`）。終了年を書いて延ばした期間の歴史の錨を消したときは、
 *    元の「存在しない」に戻るので通す。形を直してあれば断る（`extendedShapeDiffers`）。
 * 4. 所属の変わった年に、上位領域が編集した地物の下にあるなら断る（`parentBelowSelf`）。
 * 5. 下位領域が、古い側の年に上位領域の下から無くなったら、その土地を上位領域へ返す
 *    （`promotion/return-land.ts`）。
 * 6. 末端地物の年に下位領域を持つことになった上位領域を、直轄領を持つ集約地物に作り替える
 *    （`leaf-parent-settle.ts`）。できなければ断る（`parentLeafWithChildren`）。
 * 7. すぐ前と中身が同じになった歴史の錨を消す（`absorb-repeated-anchors.ts`）。
 *
 * 下位領域を全て失った集約地物の記録は切らない。どの年にも存在しなくなったものだけ、記録ごと消す
 * （`settleVacatedAggregates`）。
 */
export function editFeatureInterval(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  op: (series: AnchorSeries) => SeriesResult,
  calendar: Calendar,
  options: EditFeatureIntervalOptions = {},
): FeatureIntervalEditResult {
  const first = coreEdit(histories, featureId, op, calendar);
  if (!first.ok) return first;
  // 編集した集約地物の記録が全部無くなったら、その直轄領の記録も消す。残すと、印が外れてふつうの
  // 面として現れる。上位領域が終わった後の年の分は、前からふつうの面だったので残す。
  let base = first.value.histories.some((h) => h.featureId === featureId)
    ? first.value.histories
    : dropDirectDomainRecordsOf(histories, first.value.histories, featureId, calendar);
  const ownAfter = base.find((h) => h.featureId === featureId);
  const isAggregate =
    ownAfter?.series.entries.some((e) =>
      e.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Aggregate),
    ) === true;
  const leafPeriods: LeafPeriod[] = [];
  const { gained, extended, endEdits } = first.value;
  const lead = subtractIntervals(gained, extended, calendar);
  const trail = yearsPastLastExistence(histories, featureId, endEdits, calendar);
  // 州が先に開始を早めていた場合も、上位領域を早めるとその土地を失わない。
  const beforeDirectContinuation = base;
  if (isAggregate && lead.length > 0) base = continueDirectDomainsBeforeParent(histories, base, featureId, lead, calendar);
  const continuedDirectDomains = changedHistoryIds(beforeDirectContinuation, base);
  if (isAggregate && lead.length + trail.length > 0) {
    // 下位領域の無い区間を、隣の年の下位領域を合わせた形の末端地物にする。元の下位領域がその
    // 期間にすでに存在するときなど、写せなければ編集ごと断る。ほかの地物との重なりは、確定処理で
    // 調べる。
    const empty = emptyAggregateIntervals(base, featureId, calendar);
    const requests = [
      ...intersectIntervals(empty, lead, calendar).map((interval) => ({ interval, source: LEAF_PERIOD_SOURCE.Following })),
      ...intersectIntervals(empty, trail, calendar).map((interval) => ({ interval, source: LEAF_PERIOD_SOURCE.Preceding })),
    ].sort((a, b) => compare(a.interval.start, b.interval.start, calendar));
    const mint = requests.length > 0 ? leafPeriodMint(base, options.avoidIds) : undefined;
    for (const { interval, source } of requests) {
      const made = makeAggregateLeafPeriod(base, featureId, interval, source, calendar, mint!);
      if (!made.ok) return { ok: false, reason: made.reason };
      base = made.histories;
      leafPeriods.push(made.leafPeriod);
    }
  }
  // 同じ地物が末端地物だった年へ、集約地物の歴史の錨を広げる編集は断り、最初の年を返す
  // （{@link aggregateWidenedWithoutChildren}）。存在する区間は増えないので、上の段では止まらない。
  if (isAggregate) {
    const bare = aggregateWidenedWithoutChildren(
      histories, base, featureId, endEdits.filter((e) => e.cleared).map(({ start, end }) => ({ start, end })), calendar,
    );
    // 延ばした期間の末端地物の歴史の錨を消したら、その年は元の「存在しない」に戻る。写したときの
    // 形から変わっていれば、利用者の直した形が黙って消えるので断る。
    if (bare.length > 0) {
      const deleted = deletedLeafEntries(histories, base, featureId, calendar);
      const edited = deleted.find(({ entry, interval }) =>
        intersectIntervals([interval], bare, calendar).length > 0 && !copiesFormerChildren(histories, featureId, entry, calendar));
      if (edited !== undefined) return { ok: false, reason: { code: 'extendedShapeDiffers', at: edited.entry.start } };
      const left = subtractIntervals(bare, mergeIntervals(deleted.map((d) => d.interval), calendar), calendar);
      if (left[0] !== undefined) return { ok: false, reason: { code: 'aggregateWithoutChildren', from: left[0].start } };
    }
  }
  // 終了年を消した期間が写しただけの面と確かに言える場合に限り、国を元の不在へ戻す。
  if (isAggregate && endEdits.length === 1 && endEdits[0]!.cleared) {
    base = restoreUnchangedLeafExtension(histories, base, featureId, endEdits[0]!.start, calendar, options.pendingAttributeAt);
  }
  // どの年にも存在しなくなった集約地物と直轄領は、残った空の記録も消す。編集した地物の年ごとの
  // 名前と色が変わるので、直轄領を合わせる。編集した地物が直轄領なら、延びた記録を上位領域に
  // 合わせる。利用者が付けた名前と色は変えない（`promotion/direct-domain-follow.ts`）。
  const ownBefore = histories.find((h) => h.featureId === featureId)?.series;
  const settled = syncDirectDomainLooks(
    settleVacatedAggregates(histories, base, calendar),
    [featureId, ...(ownBefore === undefined ? [] : directDomainParentsIn(ownBefore, featureId))],
    histories,
    calendar,
  );
  // 互いに上位領域とし合う記録ができる編集は断る。別の年に書かれた所属がその年を覆い、上位領域が
  // 編集した地物の下にあることがある。最後の記録で調べる。
  const cycle = parentCycleByIntervalEdit(histories, settled, featureId, calendar);
  if (cycle !== null) return { ok: false, reason: { code: 'parentBelowSelf', ...cycle } };
  // 下位領域が古い側の年に上位領域の下から無くなったら、その年の土地を上位領域へ返し、
  // 下位領域が直轄領だけになる年は 1 枚の面に戻す。最初から後の年に描いたのと、同じ記録にするため。
  // 新しい側（終わりを早める）は、空いた所を残す。
  //
  // 次の作り替えの前に行う。延ばした期間の末端地物の形は、作り替えで直轄領を引く材料になる。
  // 循環の検査の後に行うのは、循環のある記録で森を作らないため。
  //
  // 上位領域の終わりまでを 1 枚の面に戻すと、終わった後の年の直轄領の記録は、ふつうの地物と
  // 読まれなくなる。編集の前に存在していた分は、そのとおりに書く。
  const returned = keepReleasedDirectDomains(
    histories,
    withoutSurfacedRecords(histories, returnLandToParents(histories, settled, calendar, options.avoidIds), featureId, calendar),
    calendar,
  );
  // 下位領域がより古い年へ延びた年は、その土地を上位領域の直轄領から引く。面の中に描いたときと同じ
  // 扱い。上位領域が 1 枚の面の年は、次の作り替えで直轄領を作る。
  const carved = carveLandFromParents(histories, returned, calendar, options.avoidIds);
  const leafParents = settleLeafParentsAfterIntervalEdit(histories, carved, calendar, options.avoidIds);
  if (!leafParents.ok) return leafParents;
  // 上位領域が戻る年が無くなるか、より新しい年になったら、残った直轄領の編集内容と、終わっている
  // 状態を、新しい戻る年まで続ける。
  const continued = continueDissolvedEdits(histories, leafParents.histories, featureId, calendar);
  const finalHistories = dropVacatedDirectDomains(
    histories, absorbRepeatedAnchorsAfterEdit(histories, continued, calendar), calendar,
  );
  // 知らせるのは、処理の後の記録でも末端地物の区間だけ。下位領域の無い集約地物が上位領域を
  // 指していると、作り替えがその期間を集約地物と直轄領に戻すので、計画の区間をそのまま知らせると、
  // 記録と食い違う。
  const leafPeriodsInFinal = leafPeriods.flatMap((period) => {
    const own = finalHistories.find((h) => h.featureId === period.featureId);
    if (own === undefined) return [];
    const leafIntervals: TimeInterval[] = [];
    own.series.entries.forEach((entry, i) => {
      const self = entry.anchor.snapshot.features.find((f) => f.id === period.featureId);
      if (self?.kind !== FEATURE_KIND.Leaf) return;
      const end = effectiveEnd(own.series.entries, i, calendar);
      if (end !== null && compare(entry.start, end, calendar) >= 0) return;
      leafIntervals.push({ start: entry.start, end });
    });
    return intersectIntervals([period.interval], mergeIntervals(leafIntervals, calendar), calendar).map(
      (interval) => ({ ...period, interval }),
    );
  });
  return {
    ok: true,
    // 直前と内容が同じになった歴史の錨を消す。上の段が分けたものも、編集の前からあったものも、
    // 最後にまとめて調べる。
    histories: finalHistories,
    landRewritten: [...new Set([...continuedDirectDomains, ...changedHistoryIds(settled, continued)])],
    promoted: stillPresentChildren(histories, finalHistories, featureId, first.value.lost, first.value.promoted, calendar),
    lost: first.value.lost,
    // 一緒に終わるのは、編集した地物のほかの集約地物だけ。
    cascaded: cascadedEnds(histories, finalHistories, featureId, calendar),
    restored: first.value.restored,
    leafPeriods: leafPeriodsInFinal,
    landGained: leafPeriods.map((period) => period.interval),
  };
}

/**
 * 存在しなくなる区間 `lost` で編集した地物 `parentId` を指す下位領域のうち、編集後も存在するもの
 * （最上位になる下位領域）。下位領域をすべて失うなどして、その年に自身も存在しないものは数えない。
 */
function stillPresentChildren(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  parentId: FeatureId,
  lost: readonly TimeInterval[],
  children: readonly FeatureId[],
  calendar: Calendar,
): readonly FeatureId[] {
  if (children.length === 0) return children;
  const was = existenceIndexOf(before, calendar);
  const now = existenceIndexOf(after, calendar);
  const years = intersectIntervals(lost, existenceIntervals(was, parentId), calendar);
  return children.filter((id) => {
    const pointing = (was.spansOf.get(id) ?? []).filter((span) => span.parentId === parentId).map((span) => span.interval);
    return intersectIntervals(intersectIntervals(pointing, years, calendar), existenceIntervals(now, id), calendar).length > 0;
  });
}

/**
 * 確定前の `before` では集約地物として存在し、確定後の `after` では存在しなくなった年を、地物ごとに
 * 返す（`targetId` は除く）。書き換えた地物と、その上位のすべてを調べる。確定前から下位領域の無い
 * 年は数えない。戻るまでの間は、1 度だけ返す。
 */
export function cascadedEnds(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  targetId: FeatureId | null,
  calendar: Calendar,
): readonly CascadedEnd[] {
  if (keepsRecordedPresence(before, after, calendar)) return [];
  const beforeIndex = existenceIndexOf(before, calendar);
  const ids = new Set(withAncestors(beforeIndex, changedHistoryIds(before, after)));
  if (targetId !== null) ids.delete(targetId);
  const afterIndex = existenceIndexOf(after, calendar);
  return [...ids].flatMap((id) => {
    const wasAggregate = childPresenceIntervals(beforeIndex, id);
    if (wasAggregate.length === 0) return [];
    // 直轄領として記録が戻っても、国と一枚の間は地図には戻らない。
    const visible = displayedIntervals(afterIndex, id);
    const result: CascadedEnd[] = [];
    // 記録を残したものがあれば、どの年にも存在しなくても「記録も消えた」とは言わない。
    const whole = visible.length === 0 && featurePresence(after, id, calendar).length === 0;
    const droppedDirectDomainYears = whole ? directDomainYearsDroppedWith(beforeIndex, after, id) : [];
    let next = 0;
    let lastReported = -1;
    // 上位領域と一緒に終わる集約地物は、下位領域がなくなって終わるのではない。
    const gone = subtractIntervals(subtractIntervals(wasAggregate, visible, calendar), endedWithParentIntervals(afterIndex, id), calendar);
    for (const { start } of gone) {
      while (next < visible.length) {
        const end = visible[next]!.end;
        if (end === null || compare(end, start, calendar) > 0) break;
        next += 1;
      }
      const back = visible[next];
      if (back !== undefined && compare(back.start, start, calendar) <= 0) continue;
      // 次に現れる区間が同じなら、その手前は途切れず存在していない。
      if (lastReported === next) continue;
      lastReported = next;
      const returnsAt = back?.start ?? null;
      result.push({
        featureId: id,
        at: start,
        whole,
        droppedDirectDomainYears,
        existsNowhere: visible.length === 0,
        returnsAt,
        returnsAsLeaf: returnsAt !== null && (
          featureRecordAtIn(after, id, returnsAt, calendar)?.kind === FEATURE_KIND.Leaf ||
          soleDirectDomainAt(after, id, returnsAt, calendar) !== undefined
        ),
        startsLater: returnsAt !== null && next === 0,
      });
    }
    return result;
  });
}

/**
 * 確定の前後の記録を比べて、どの年にも存在しなくなった集約地物（`targetId` は除く）。
 * 重なりの解決で初めて消えた上位領域も入る。
 */
export function aggregatesGoneBetween(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  targetId: FeatureId | null,
  calendar: Calendar,
): readonly CascadedEnd[] {
  return cascadedEnds(before, after, targetId, calendar).filter((c) => c.existsNowhere);
}

/** {@link planEnding} の結果。確認とステータスバーの文に使う。 */
export interface EndingPlan {
  /** 確定後の記録。 */
  readonly after: readonly FeatureHistory[];
  /** 終わらせた地物の歴史が、確定後に全く残らない。 */
  readonly targetHistoryRemoved: boolean;
  /**
   * その年から最上位と読まれる直接の下位領域。その年に、この地物を上位領域にしているものだけを
   * 入れ、直轄領は除く。後の年に加わるものと、もう離れているものは、その年には変わらないので
   * 入れない。
   */
  readonly promoted: readonly FeatureId[];
  /** その年にこの地物の直轄領で、通常の最上位の地物として残るもの。 */
  readonly releasedDirectDomains: readonly ReleasedDirectDomain[];
  /** 消える、ちょうどその年から始まる歴史の錨と、終わらせる 1 つ古い歴史の錨。無ければ null。 */
  readonly removedAnchor: { readonly entry: AnchorEntry; readonly previous: AnchorEntry } | null;
  /** より新しい年の歴史の錨で再び存在する年。無いなら null。 */
  readonly reappearsAt: TimePoint | null;
  /** 最上位になる下位領域のうち、地物が戻る時点で元の所属へ実際に戻る件数。 */
  readonly returningPromotedCount: number;
  /** 下位領域を全て失って、その年から存在しなくなる集約地物（1-1）。 */
  readonly cascaded: readonly CascadedEnd[];
  /** 上位領域が 1 枚の面に戻る年に無くなる、利用者が直轄領に付けた名前・色など。 */
  readonly lostDirectDomainInputs: readonly LostDirectDomainInputs[];
  /**
   * その年より後に下位領域になるはずが、この地物が存在しないので最上位と読まれる地物（年の古い
   * 順）。一度離れて戻るものも入る。`from` は、下位領域になるはずだった年。一緒に無くなる
   * 直轄領は入らない。
   */
  readonly laterChildren: readonly LaterChild[];
  /**
   * {@link laterChildren} のうち、この地物が戻る年（`reappearsAt`）に、記録のとおり
   * 下位領域になるものの数。`promoted` にもあるものは除く。
   */
  readonly returningLaterChildCount: number;
}

/** {@link EndingPlan.releasedDirectDomains} の 1 件。 */
export interface ReleasedDirectDomain {
  readonly featureId: FeatureId;
  /** この地物が後の年に戻り、直轄領に戻る年（戻らなければ null）。 */
  readonly returnsAt: TimePoint | null;
}

/** {@link EndingPlan.laterChildren} の 1 件。 */
export interface LaterChild {
  readonly featureId: FeatureId;
  readonly from: TimePoint;
}

/**
 * `at` より後に `parentId` の下位領域になる地物のうち、確定の後は最上位と読まれるもの
 * （{@link EndingPlan.laterChildren}）。`children` は確定の前の下位領域の区間、
 * `before`・`getAfter` は確定の前後の索引。
 */
function laterChildrenLeftTopLevel(
  children: ReturnType<typeof existingChildIntervals>,
  parentId: FeatureId,
  at: TimePoint,
  before: ExistenceIndex,
  getAfter: () => ExistenceIndex,
  calendar: Calendar,
): readonly LaterChild[] {
  const byChild = new Map<FeatureId, TimeInterval[]>();
  for (const { childId, interval } of children) {
    const intervals = byChild.get(childId);
    if (intervals === undefined) byChild.set(childId, [interval]);
    else intervals.push(interval);
  }
  const out: LaterChild[] = [];
  if (byChild.size === 0) return out;
  const after = getAfter();
  const parentGone = subtractIntervals(existenceIntervals(before, parentId), existenceIntervals(after, parentId), calendar);
  for (const [featureId, intervals] of byChild) {
    // 所属が続く記録でも、一緒に終了した州だけが再び存在することがある。
    const under = intersectIntervals(mergeIntervals(intervals, calendar), parentGone, calendar);
    for (const { start } of intersectIntervals(under, existenceIntervals(after, featureId), calendar)) {
      if (compare(start, at, calendar) > 0) out.push({ featureId, from: start });
    }
  }
  return out.sort((a, b) => compare(a.from, b.from, calendar));
}

/**
 * 歴史の錨 `entry` の中の、地物 `featureId` の中身を表す文字列。載っていなければ空。
 *
 * - 下位領域は、渡された `children` で比べる（順は問わない）。
 * - 頂点は、id ではなく座標で比べる（`samePointKey`）。経度 180 と -180 や末尾の桁の違いは、
 *   同じ点とみなす。分割・結合が新しい歴史の錨へ引き継ぐと、動かしていない頂点でも、
 *   この書き方だけが変わる。
 * - 所属は `parentId` で渡す。
 * - `besidesShape` が真なら、形と下位領域を入れない。
 */
function recordContentKey(
  entry: AnchorEntry,
  featureId: FeatureId,
  parentId: FeatureId | undefined,
  children: readonly FeatureId[],
  besidesShape: boolean,
): string {
  const self = entry.anchor.snapshot.features.find((f) => f.id === featureId);
  if (self === undefined) return '';
  const coordOf = (value: unknown): string => {
    const c = entry.anchor.snapshot.vertices.byId.get(value as VertexId)?.coordinate;
    return c === undefined ? '' : samePointKey(c);
  };
  // 所属は地物から外し、下位領域と一緒に先頭に置く。読み替えた所属や、プロパティの並びの違いで食い
  // 違わないようにする。
  const comparable = self.kind === FEATURE_KIND.Point
    ? withPointAppearance(self, pointIconOf(self), pointSizeOf(self))
    : self;
  return JSON.stringify([parentId ?? null, besidesShape ? [] : children.map(String).sort(), comparable], (key, value: unknown) => {
    if (key === 'parentId') return undefined;
    if (besidesShape && (key === 'shape' || key === 'vertexIds' || key === 'vertexId')) return undefined;
    if (key === 'vertexIds' && Array.isArray(value)) return value.map(coordOf);
    if (key === 'vertexId') return coordOf(value);
    return value;
  });
}

/**
 * 地物 `featureId` の記録の並び `entries` の各歴史の錨で、中身が変わるか。偽になるのは、
 * アプリがほかの操作のために分けただけのもの。
 *
 * 真にするのは、最初のもの、時間的飛び地の後のもの、前と中身が違うもの。下位領域の出入りだけの
 * 違いも真にする。次は偽にする。
 *
 * - 地物の載っていないもの。形を無くした年を表すだけで、結合のダイアログの一覧に出すと、
 *   地物の存在しない年を言うことになる。
 * - 集約地物が一度も存在しないもの（下位領域が全部終わった後など）で、前との違いが
 *   下位領域だけのもの。
 *
 * 所属は、最上位を選んだ印（`topLevelByUser`）が無い最上位で、前の上位領域がその年に
 * 存在しなければ、前の所属のままとみなす。
 *
 * `besidesShape` が真なら、形のほか（名前・種別・色・作業メモ・所属など）が変わるものだけを
 * 真にする。結合のダイアログが、形の変化だけを引き継ぐ年を見分けるのに使う。下位領域の出入りは
 * 引き継がれるので、それだけの違いは偽にする。
 */
export function recordChangeFlags(
  entries: readonly AnchorEntry[],
  featureId: FeatureId,
  histories: readonly FeatureHistory[],
  calendar: Calendar,
  besidesShape = false,
): readonly boolean[] {
  const presenceCache = new Map<FeatureId, readonly TimeInterval[]>();
  const presenceOfParent = (id: FeatureId): readonly TimeInterval[] => {
    let p = presenceCache.get(id);
    if (p === undefined) {
      p = featurePresence(histories, id, calendar);
      presenceCache.set(id, p);
    }
    return p;
  };
  let index: ExistenceIndex | undefined;
  const getIndex = (): ExistenceIndex => (index ??= existenceIndexOf(histories, calendar));
  const existsWithin = (entry: AnchorEntry, i: number): boolean =>
    intersectIntervals(
      existenceIntervals(getIndex(), featureId),
      [{ start: entry.start, end: effectiveEnd(entries, i, calendar) }],
      calendar,
    ).length > 0;
  let previousParent: FeatureId | undefined;
  let previousKey: string | undefined;
  /** 前の錨の、下位領域を除いた中身（集約地物だけ）。 */
  let previousBesides: string | undefined;
  return entries.map((entry, i) => {
    const self = entry.anchor.snapshot.features.find((f) => f.id === featureId);
    const afterGap = i > 0 && hasGapAfter(entries, i - 1, calendar);
    let parentId = self?.parentId;
    if (
      self !== undefined &&
      parentId === undefined &&
      !isTopLevelByUser(self) &&
      previousParent !== undefined &&
      i > 0 &&
      !afterGap &&
      !insideAny(entry.start, presenceOfParent(previousParent), calendar)
    ) {
      parentId = previousParent;
    }
    const isAggregate = self?.kind === FEATURE_KIND.Aggregate;
    const children = isAggregate && !besidesShape ? recordedChildrenAt(getIndex(), featureId, entry.start) : [];
    const key = recordContentKey(entry, featureId, parentId, children, besidesShape);
    const besides = isAggregate ? recordContentKey(entry, featureId, parentId, [], true) : undefined;
    // 集約地物で下位領域だけが違うなら、存在する年のある歴史の錨だけを数える。
    const changed = self !== undefined && (i === 0 || afterGap || (
      key !== previousKey && (besides === undefined || besides !== previousBesides || existsWithin(entry, i))
    ));
    previousParent = parentId;
    previousKey = key;
    previousBesides = besides;
    return changed;
  });
}

export function planEnding(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  withChildren?: boolean,
): EndingPlan | null {
  const own = histories.find((h) => h.featureId === featureId);
  if (own === undefined) return null;
  const r = resolveAt(own.series, at, calendar);
  if (r.kind !== 'present') return null;
  const anchorId = r.entry.anchor.id;
  let index: ExistenceIndex | undefined;
  const getIndex = () => (index ??= existenceIndexOf(histories, calendar));
  if (endHereSurvivalRefusal(own.series, featureId, at, calendar, getIndex) !== null) return null;
  const result = editFeatureInterval(
    histories,
    featureId,
    (series) => endHereAt(histories, series, featureId, anchorId, at, calendar, withChildren),
    calendar,
  );
  if (!result.ok) return null;
  const after = result.histories.find((h) => h.featureId === featureId);
  // 後の年に記録があっても、下位領域の無い年には戻らない。
  let finalIndex: ExistenceIndex | undefined;
  const getFinalIndex = () => (finalIndex ??= existenceIndexOf(result.histories, calendar));
  const hasLaterRecord = after !== undefined &&
    featurePresence([after], featureId, calendar).some((iv) => compare(iv.start, at, calendar) > 0);
  const reappears = hasLaterRecord
    ? existenceIntervals(getFinalIndex(), featureId).find((iv) => compare(iv.start, at, calendar) > 0)
    : undefined;
  const previous = own.series.entries[own.series.entries.indexOf(r.entry) - 1];
  const removes = compare(r.entry.start, at, calendar) === 0 && after?.series.entries.some((e) => e.anchor.id === anchorId) !== true;
  const removedAnchor = removes && previous !== undefined ? { entry: r.entry, previous } : null;
  const childrenBefore = existingChildIntervals(getIndex(), featureId);
  const childrenThen = new Set(childrenAt(childrenBefore, at, calendar));
  // 一緒に終わる下位領域は、より新しい年に戻るものも、この年には最上位にならない。
  const promoted = result.promoted.filter((id) =>
    childrenThen.has(id) && !insideAny(at, endedWithParentIntervals(getFinalIndex(), id), calendar));
  const laterChildren = laterChildrenLeftTopLevel(childrenBefore, featureId, at, getIndex(), getFinalIndex, calendar);
  const laterOnly = new Set(laterChildren.map((c) => c.featureId).filter((id) => !promoted.includes(id)));
  const returning = reappears === undefined || promoted.length + laterOnly.size === 0 ? new Set<FeatureId>() : new Set(
    childrenAt(existingChildIntervals(getFinalIndex(), featureId), reappears.start, calendar),
  );
  const directDomains = new Set((getIndex().pointingAt.get(featureId) ?? [])
    .filter(({ span }) => span.directDomainOf === featureId).map(({ childId }) => childId));
  const releasedDirectDomains = [...directDomains].flatMap((id): ReleasedDirectDomain[] => {
    if (!insideAny(at, directDomainReading(getIndex(), id, featureId).attached, calendar)) return [];
    if (dissolvedStayIn(getFinalIndex(), id, at) === undefined) return [];
    // 直轄領に戻る年は、この地物の直轄領になる年だけ。先に別の上位領域の直轄領になるなら、
    // 戻るとはみなさない。
    const next = (parentId?: FeatureId): TimePoint | null =>
      directDomainReading(getFinalIndex(), id, parentId).attached.find((iv) => compare(iv.start, at, calendar) > 0)?.start ?? null;
    const [mine, any] = [next(featureId), next()];
    return [{ featureId: id, returnsAt: mine !== null && any !== null && compare(mine, any, calendar) === 0 ? mine : null }];
  });
  return {
    after: result.histories,
    targetHistoryRemoved: after === undefined,
    promoted,
    releasedDirectDomains,
    returningPromotedCount: promoted.filter((id) => returning.has(id)).length,
    removedAnchor,
    reappearsAt: reappears === undefined ? null : reappears.start,
    cascaded: result.cascaded,
    lostDirectDomainInputs: lostDirectDomainInputs(histories, result.histories, calendar),
    laterChildren,
    returningLaterChildCount: [...laterOnly].filter((id) => returning.has(id)).length,
  };
}
