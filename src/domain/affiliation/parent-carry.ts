// 所属変更を、移す地物のより新しい年の記録へ引き継ぐ。引き継がないと、次の記録の年から元の
// 上位領域の下へ戻ってしまう。予告と確定は、同じ {@link planParentCarry} を確定の前の記録に当てる。
//
// 確定の年より新しい記録を順に見て、所属が移す前のままなら書き換え、本当に変わっている記録で
// 止める。
//
// 最上位の記録は、次のように見分ける。
//
// - 利用者が最上位を選んだ印（`topLevelByUser`）が、すぐ前の記録に無く、その記録に付いているなら、
//   利用者の独立なので止める。すぐ前から印が続いているなら、改名などで写した記録なので引き継ぐ。
// - 印が無く、移す前の上位領域がその年に存在しないなら、上位領域が無くなっただけなので引き継ぐ。
//   存在するなら、独立なので止める。実データの独立の記録には印が無いので、この見分けが要る。
//
// ほかに、次の所で止める。
//
// - 途切れの後の記録（{@link hasGapAfter}）。
// - 新しい上位領域が、移す地物の下にある年を含む記録。引き継ぐと循環する。その記録が効いている
//   間の、どの年も調べる。
//
// 確定の年の記録が効いているうちに循環するなら、止める所が無い。その年を
// {@link ParentCarryPlan.cycleAt} に入れ、確定が断る（`parent-cycle-refusal.ts`）。
//
// 新しい上位領域が末端地物でも、集約地物と同じ所まで引き継ぐ。確定が、下位領域を持つ全部の年で
// 作り替える。上位領域の次の記録で止めると、上位領域の記録の有無だけで結果が変わり、
// 利用者には理由が分からない。

import { createAnchorSnapshot } from '../anchor';
import { effectiveEnd, hasGapAfter, resolveAt, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import { FEATURE_KIND, isTopLevelByUser, withChosenParentId, isAreaFeature } from '../feature';
import {
  aggregateRecordIntervals,
  endingChildrenIntervals,
  existenceIndexOf,
  existenceIntervals,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, compareNormalized, normalize, type Normalized } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { affiliationTimeline, gainingDuringOf } from './affiliation-timeline';
import { dissolvedStayIn, releaseDissolvedAt } from './dissolved-direct-domain';
import {
  insideAny,
  intersectIntervals,
  mergeIntervals,
  splitSeriesAt,
  subtractIntervals,
  type TimeInterval,
} from './series-intervals';
import { PARENT_DECISION, type ParentDecision } from './decision';

/**
 * 新しい上位領域の種類。既にある地物なら、より新しい年に移す地物の下へ入らないかを調べる。
 * 確認の画面では、新しく作る上位領域の終わる年を言うかを決めるのにも使う。
 */
export const CARRY_DESTINATION = {
  /** 最上位へ（独立）。 */
  Top: 'top',
  /** 既存の上位領域の下へ。 */
  Existing: 'existing',
  /** この確定で新しく作る上位領域の下へ（連邦化・自治化）。 */
  Created: 'created',
} as const;

export type CarryDestination =
  | { readonly kind: typeof CARRY_DESTINATION.Top }
  | { readonly kind: typeof CARRY_DESTINATION.Existing; readonly parentId: FeatureId }
  | {
      readonly kind: typeof CARRY_DESTINATION.Created;
      /**
       * 新しく作る上位領域を置く、既にある上位領域。何段も作るなら、いちばん上のものを置く所。
       * 最上位なら無い。より新しい年にこれが移す地物の下にあると、循環する。
       */
      readonly underId?: FeatureId;
    };

/** 既にある上位領域（選んだものか、新しく作る上位領域を置く所）。最上位なら undefined。 */
export function existingDestinationOf(destination: CarryDestination): FeatureId | undefined {
  switch (destination.kind) {
    case CARRY_DESTINATION.Top:
      return undefined;
    case CARRY_DESTINATION.Existing:
      return destination.parentId;
    case CARRY_DESTINATION.Created:
      return destination.underId;
  }
}

/** ダイアログの選択から、新しい上位領域を作る。予告が使う。確定は、案の結果から同じ形を作る。 */
export function carryDestinationOfDecision(decision: ParentDecision): CarryDestination {
  if (decision.kind === PARENT_DECISION.None) return { kind: CARRY_DESTINATION.Top };
  if (decision.kind === PARENT_DECISION.Existing) {
    return { kind: CARRY_DESTINATION.Existing, parentId: decision.parentId };
  }
  let above = decision.above;
  while (above.kind === PARENT_DECISION.Create) above = above.above;
  return above.kind === PARENT_DECISION.Existing
    ? { kind: CARRY_DESTINATION.Created, underId: above.parentId }
    : { kind: CARRY_DESTINATION.Created };
}

/**
 * 記録は続いているが形の無い期間（下位領域が全部終わっている間）の後に、また現れる記録へ、
 * 新しい所属を引き継ぐか。利用者がその場で選ぶ。終わりが書かれた途切れでは、いつも止める。
 * 省略すると引き継ぐ。合体で消える主体の記録をどこまで結果地物へ入れるか（`mergeRunAt`）も、
 * 同じ選択で決める。
 */
export const CARRY_ACROSS_ABSENCE = {
  /** 再び現れた後も新しい所属にする。 */
  Carry: 'carry',
  /** 再び現れる年で止め、その年からは記録どおりの所属にする。 */
  Stop: 'stop',
} as const;

export type CarryAcrossAbsence =
  (typeof CARRY_ACROSS_ABSENCE)[keyof typeof CARRY_ACROSS_ABSENCE];

/** 形だけ無い期間 1 つ。 */
export interface AbsenceCrossing {
  readonly absentFrom: TimePoint;
  readonly reappearsAt: TimePoint;
}

/**
 * `at` より新しい、記録は続いているが形の無い期間（古い順）。`presence` は地物の存在する区間、
 * `stopsAt` は引き継ぎの止まる年（null なら止まらない）。その年からまた現れるものは入れない。
 */
export function absenceCrossingsOf(
  presence: readonly TimeInterval[],
  at: TimePoint,
  stopsAt: TimePoint | null,
  calendar: Calendar,
): readonly AbsenceCrossing[] {
  const out: AbsenceCrossing[] = [];
  for (let i = 1; i < presence.length; i += 1) {
    const absentFrom = presence[i - 1]!.end;
    const reappearsAt = presence[i]!.start;
    if (absentFrom === null || compare(absentFrom, at, calendar) <= 0) continue;
    if (stopsAt !== null && compare(stopsAt, reappearsAt, calendar) <= 0) continue;
    out.push({ absentFrom, reappearsAt });
  }
  return out;
}

/** 移す地物 1 件の引き継ぎの計画。 */
export interface ParentCarryPlan {
  readonly targetId: FeatureId;
  /** 確定の年に効いていた所属（最上位なら undefined）。 */
  readonly oldParentId: FeatureId | undefined;
  /** 新しい所属へ書き換える、後ろの記録の始まり（古い順）。 */
  readonly carried: readonly TimePoint[];
  /** 引き継ぎが止まる記録の始まり（そこから先は記録どおり）。止まらなければ null。 */
  readonly stopsAt: TimePoint | null;
  /**
   * 確定の年の記録が続く間に、新しい上位領域が移す地物の下にある最初の年。無ければ null。
   * 引き継ぎが {@link stopsAt} で止まるなら、その手前まで調べる。あれば循環するので、
   * 確定しない。
   */
  readonly cycleAt: TimePoint | null;
  /** 新しい所属が効く区間。確定の年から止まる所まで、地物が存在する年だけ。 */
  readonly window: readonly TimeInterval[];
  /** 引き継ぎが越える、形の無い期間（古い順）。あれば、越えるか止めるかを確認の画面で選ばせる。 */
  readonly absenceCrossings: readonly AbsenceCrossing[];
  /**
   * 歴史の錨の始まりとは限らない年で止めるときの、その年（{@link stopsAt} と同じ年）。
   * 歴史の錨がその年をまたぐなら、確定がそこで分け、後ろ側を記録のとおりに残す。次のときだけ
   * 入る。
   *
   * - 「止める」を選んだときの、また現れる年。
   * - 新しい上位領域が、上位領域の終わった後の直轄領で、また直轄領の記録で存在する年。
   */
  readonly splitAt: TimePoint | null;
}

/** {@link planParentCarry} の切り替え。 */
export interface PlanParentCarryOptions {
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
  /**
   * 新しい上位領域が、上位領域の終わった後の直轄領のとき、また直轄領の記録で存在する年を越えて
   * 引き継ぐ。省略すると、その年で止める。直轄領は上位領域になれない。合体の後も続く主体だけが
   * 渡す。
   */
  readonly acrossDestinationReturn?: true;
  /**
   * この年に始まる記録の手前で止める（錨編集）。`until` が null なら、止める記録は無い。
   * 省略すると、所属が変わる記録まで引き継ぐ。
   */
  readonly onlyUntil?: { readonly until: TimePoint | null };
}

/** 地物の、自分の系列の記録。 */
function ownEntriesOf(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
): readonly AnchorEntry[] {
  return histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
}

/**
 * 地物 1 つの、指す上位領域の移り変わり。`from[i]` の日から次の `from` の前日まで、上位領域は
 * `parent[i]`。最初の `from` より前は無い。記録の区間が重なるときは、並びで先の記録を使う。
 */
interface ParentTimeline {
  readonly from: readonly Normalized[];
  readonly parent: readonly (FeatureId | undefined)[];
}

/** 区間の索引 1 式ごとの親の移り変わりの覚え（同じ記録で判定を繰り返す側が作り直さない）。 */
const timelinesByIndex = new WeakMap<ExistenceIndex, Map<FeatureId, ParentTimeline>>();

function parentTimelineOf(index: ExistenceIndex, featureId: FeatureId): ParentTimeline {
  let byFeature = timelinesByIndex.get(index);
  if (byFeature === undefined) {
    byFeature = new Map();
    timelinesByIndex.set(index, byFeature);
  }
  const known = byFeature.get(featureId);
  if (known !== undefined) return known;

  const spans = index.spansOf.get(featureId) ?? [];
  // 区間の始まり・終わりごとに、効き始める記録と効かなくなる記録を集める。
  const events = new Map<Normalized, { add: number[]; remove: number[] }>();
  const eventAt = (day: Normalized): { add: number[]; remove: number[] } => {
    let event = events.get(day);
    if (event === undefined) {
      event = { add: [], remove: [] };
      events.set(day, event);
    }
    return event;
  };
  spans.forEach(({ interval }, i) => {
    const start = normalize(interval.start, index.calendar);
    const end = interval.end === null ? null : normalize(interval.end, index.calendar);
    if (end !== null && compareNormalized(end, start) <= 0) return; // 効く日が無い記録
    eventAt(start).add.push(i);
    if (end !== null) eventAt(end).remove.push(i);
  });

  // 日付を古い順にたどり、効いている記録のうち並びで最も先のものの上位領域を使う。最も先の記録は、
  // 番号の最小ヒープで持つ。終わった記録は印だけ付けて、先頭に来たときに捨てる。
  const removed = new Array<boolean>(spans.length).fill(false);
  const heap: number[] = [];
  const heapPush = (value: number): void => {
    heap.push(value);
    for (let i = heap.length - 1; i > 0;) {
      const up = (i - 1) >> 1;
      if (heap[up]! <= heap[i]!) break;
      [heap[up], heap[i]] = [heap[i]!, heap[up]!];
      i = up;
    }
  };
  const heapDropTop = (): void => {
    const last = heap.pop()!;
    if (heap.length === 0) return;
    heap[0] = last;
    for (let i = 0;;) {
      const left = i * 2 + 1;
      const right = left + 1;
      let smallest = i;
      if (left < heap.length && heap[left]! < heap[smallest]!) smallest = left;
      if (right < heap.length && heap[right]! < heap[smallest]!) smallest = right;
      if (smallest === i) break;
      [heap[smallest], heap[i]] = [heap[i]!, heap[smallest]!];
      i = smallest;
    }
  };

  const from: Normalized[] = [];
  const parent: (FeatureId | undefined)[] = [];
  const days = [...events.keys()].sort(compareNormalized);
  for (const day of days) {
    const event = events.get(day)!;
    for (const i of event.remove) removed[i] = true;
    for (const i of event.add) heapPush(i);
    while (heap.length > 0 && removed[heap[0]!]) heapDropTop();
    const current = heap.length === 0 ? undefined : spans[heap[0]!]!.parentId;
    // 親が変わらない日と、最初の「親が無い」は表に残さない（表に無い間は親が無い）。
    if (parent.length === 0 ? current === undefined : current === parent[parent.length - 1]) continue;
    from.push(day);
    parent.push(current);
  }
  const timeline: ParentTimeline = { from, parent };
  byFeature.set(featureId, timeline);
  return timeline;
}

/** `at` の年の記録が指す親。 */
function recordedParentAt(timeline: ParentTimeline, at: Normalized): FeatureId | undefined {
  let lo = 0;
  let hi = timeline.from.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (compareNormalized(timeline.from[mid]!, at) <= 0) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? undefined : timeline.parent[lo - 1];
}

/** 所属の輪の検査は記録をたどる。輪を作った結果、集約地物が存在しなくなる場合も断る。 */
function isUnderAt(
  timelines: ReadonlyMap<FeatureId, ParentTimeline>,
  featureId: FeatureId,
  ancestorId: FeatureId,
  at: Normalized,
): boolean {
  const seen = new Set<FeatureId>([featureId]);
  let parent = recordedParentAt(timelines.get(featureId)!, at);
  while (parent !== undefined && !seen.has(parent)) {
    if (parent === ancestorId) return true;
    seen.add(parent);
    parent = recordedParentAt(timelines.get(parent)!, at);
  }
  return false;
}

/** 全部の系列の記録の始まり（古い順で、同じ日は最初の 1 つにまとめる）と、その暦の日。 */
interface SortedStarts {
  readonly points: readonly TimePoint[];
  readonly days: readonly Normalized[];
}

/**
 * 記録ごとの、開始年の一覧の控え。記録は書き換えずに新しい配列で置き換えるので、配列そのものを
 * キーにできる。
 */
const startsByHistories = new WeakMap<readonly FeatureHistory[], Map<Calendar, SortedStarts>>();

function sortedStartsOf(histories: readonly FeatureHistory[], calendar: Calendar): SortedStarts {
  let byCalendar = startsByHistories.get(histories);
  if (byCalendar === undefined) {
    byCalendar = new Map();
    startsByHistories.set(histories, byCalendar);
  }
  const known = byCalendar.get(calendar);
  if (known !== undefined) return known;
  const sorted = histories
    .flatMap((h) => h.series.entries.map(({ start }) => ({ start, day: normalize(start, calendar) })))
    .sort((a, b) => compareNormalized(a.day, b.day));
  const points: TimePoint[] = [];
  const days: Normalized[] = [];
  for (const t of sorted) {
    if (days.length > 0 && compareNormalized(days[days.length - 1]!, t.day) === 0) continue;
    points.push(t.start);
    days.push(t.day);
  }
  const starts: SortedStarts = { points: Object.freeze(points), days: Object.freeze(days) };
  byCalendar.set(calendar, starts);
  return starts;
}

/** 全部の系列の、記録の始まり（古い順。同じ日は 1 つ）。 */
export function recordStarts(histories: readonly FeatureHistory[], calendar: Calendar): readonly TimePoint[] {
  return sortedStartsOf(histories, calendar).points;
}

/**
 * `from` から `until`（含まない。null なら最後まで）の間で、`featureId` が `ancestorId` の
 * 下（さらにその下も含む）にある最初の年。無ければ null。
 *
 * 調べるのは `from` と、その間の記録の始まりだけ。記録の終わりは所属を外すだけで、
 * 循環を作らない。
 *
 * `starts` を省略すると、全部の系列の記録の始まりを調べる。配列を渡すと、その並びで最初に
 * 当てはまるものを返す。空の配列なら `from` だけを調べる。
 *
 * 所属変更の引き継ぎ・合体の確定・存続期間の編集が、循環を止めるのに使う。
 */
export function firstTimeUnder(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  ancestorId: FeatureId,
  from: TimePoint,
  until: TimePoint | null,
  calendar: Calendar,
  starts?: readonly TimePoint[],
  index: ExistenceIndex = existenceIndexOf(histories, calendar),
): TimePoint | null {
  const fromDay = normalize(from, calendar);
  const untilDay = until === null ? null : normalize(until, calendar);
  const onIndexCalendar = (time: TimePoint, day: Normalized): Normalized =>
    calendar === index.calendar ? day : normalize(time, index.calendar);

  // たどるのは、`featureId` から上へ届く地物だけ。`ancestorId` に届けば下にあると決まるので、
  // その上はたどらない。
  const timelines = new Map<FeatureId, ParentTimeline>();
  const queue: FeatureId[] = [featureId];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (timelines.has(id)) continue;
    timelines.set(id, parentTimelineOf(index, id));
    for (const { parentId } of index.spansOf.get(id) ?? []) {
      if (parentId !== undefined && parentId !== ancestorId && !timelines.has(parentId)) {
        queue.push(parentId);
      }
    }
  }
  // たどる地物の上位領域が変わる日。隣り合う 2 つの日の間では、下にあるかも変わらない。
  const boundaries = [...new Set([...timelines.values()].flatMap((t) => t.from))]
    .sort(compareNormalized);
  /** `day` 以前の、変わる日の数。同じ数なら答えも同じ。 */
  const segmentOf = (day: Normalized): number => {
    let lo = 0;
    let hi = boundaries.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compareNormalized(boundaries[mid]!, day) <= 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const fromIndexDay = onIndexCalendar(from, fromDay);
  if (isUnderAt(timelines, featureId, ancestorId, fromIndexDay)) return from;

  if (starts === undefined && calendar === index.calendar) {
    // 全部の系列の始まりが候補のときは、年を 1 つずつ見ずに、上位領域の変わらない区間を古い順に
    // 調べる。下にある区間が見つかったときだけ、控えてある一覧を二分探索し、その区間に入る最初の
    // 始まりを返す。区間の中に始まりが無ければ、次へ進む。
    let sorted: SortedStarts | undefined;
    for (let segment = segmentOf(fromIndexDay) + 1; segment <= boundaries.length; segment += 1) {
      const start = boundaries[segment - 1]!;
      if (untilDay !== null && compareNormalized(start, untilDay) >= 0) break;
      if (!isUnderAt(timelines, featureId, ancestorId, start)) continue;
      sorted ??= sortedStartsOf(histories, calendar);
      let lo = 0;
      let hi = sorted.days.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (compareNormalized(sorted.days[mid]!, start) < 0) lo = mid + 1;
        else hi = mid;
      }
      const day = sorted.days[lo];
      if (day === undefined) continue;
      const end = boundaries[segment] ?? null;
      if (end !== null && compareNormalized(day, end) >= 0) continue;
      if (untilDay !== null && compareNormalized(day, untilDay) >= 0) continue;
      return sorted.points[lo]!;
    }
    return null;
  }

  // 候補の配列を渡されたとき（索引と暦が違うときも含む）は、渡された順に調べる。答えが同じになる
  // 区間は、最初の 1 つだけ調べる。
  const judged = new Set<number>([segmentOf(fromIndexDay)]);
  for (const time of starts ?? recordStarts(histories, calendar)) {
    if (time === undefined) continue;
    const day = normalize(time, calendar);
    if (compareNormalized(day, fromDay) <= 0 || (untilDay !== null && compareNormalized(day, untilDay) >= 0)) continue;
    const indexDay = onIndexCalendar(time, day);
    const segment = segmentOf(indexDay);
    if (judged.has(segment)) continue;
    judged.add(segment);
    if (isUnderAt(timelines, featureId, ancestorId, indexDay)) return time;
  }
  return null;
}

/**
 * `at` で `targetIds` の所属を `destination` へ変えるとき、各地物のどの記録まで引き継ぐか。
 * 確定の前の記録に当てる。`at` に存在しない地物は、引き継ぎも区間も空になる。
 */
export function planParentCarry(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  destination: CarryDestination,
  at: TimePoint,
  calendar: Calendar,
  existence: ExistenceIndex = existenceIndexOf(histories, calendar),
  options: PlanParentCarryOptions = {},
): readonly ParentCarryPlan[] {
  // より新しい年に、移す地物の下にあってはならない、既にある上位領域。
  const destinationId = existingDestinationOf(destination);
  const destinationReturnsAt =
    destinationId === undefined || options.acrossDestinationReturn === true
      ? null
      : (dissolvedStayIn(existence, destinationId, at)?.stopsAt ?? null);
  /**
   * `entries[i]` が効いている間（`from` から。`stopsAt` を渡せばその手前まで）に、
   * 新しい上位領域が `targetId` の下にある最初の年。無ければ null。下位領域を持てるのは
   * 集約地物だけなので、移す地物が集約地物の記録だけを調べる。
   */
  const destinationUnderTarget = (
    targetId: FeatureId,
    entries: readonly AnchorEntry[],
    i: number,
    from: TimePoint,
    stopsAt: TimePoint | null = null,
  ): TimePoint | null => {
    if (destinationId === undefined) return null;
    const entry = entries[i]!;
    const selfHere = entry.anchor.snapshot.features.find((f) => f.id === targetId);
    if (selfHere?.kind !== FEATURE_KIND.Aggregate) return null;
    const end = effectiveEnd(entries, i, calendar);
    const until = stopsAt !== null && (end === null || compare(stopsAt, end, calendar) < 0) ? stopsAt : end;
    return firstTimeUnder(histories, destinationId, targetId, from, until, calendar, undefined, existence);
  };

  const plans: ParentCarryPlan[] = [];
  const seen = new Set<FeatureId>();
  for (const targetId of targetIds) {
    if (seen.has(targetId)) continue;
    seen.add(targetId);
    // 上位領域の終わった後の直轄領は、確定と同じく、戻る年の手前までをふつうの最上位の地物として
    // 扱う。
    const entries = ownEntriesOf(releaseDissolvedAt(histories, [targetId], at, calendar), targetId);
    const resolved = resolveAt({ entries }, at, calendar);
    const index = resolved.kind === 'present' ? entries.indexOf(resolved.entry) : -1;
    const current = index >= 0 ? entries[index] : undefined;
    const self = current?.anchor.snapshot.features.find((f) => f.id === targetId);
    const presence = existenceIntervals(existence, targetId);
    if (current === undefined || self === undefined || !insideAny(at, presence, calendar)) {
      plans.push({
        targetId,
        oldParentId: undefined,
        carried: [],
        stopsAt: null,
        cycleAt: null,
        window: [],
        absenceCrossings: [],
        splitAt: null,
      });
      continue;
    }
    const oldParentId = self.parentId;
    let previousTopLevelByUser = isTopLevelByUser(self);
    const carried: TimePoint[] = [];
    let stopsAt: TimePoint | null = null;
    const until = options.onlyUntil?.until ?? null;
    for (let i = index + 1; i < entries.length; i += 1) {
      const entry = entries[i]!;
      if (hasGapAfter(entries, i - 1, calendar) || (until !== null && compare(entry.start, until, calendar) >= 0)) {
        stopsAt ??= entry.start;
        break;
      }
      const selfHere = entry.anchor.snapshot.features.find((f) => f.id === targetId);
      // 空の歴史の錨には所属が無い。同じ所属の記録が続けば越え、続かなければ最初の空の歴史の錨で
      // 止まる。
      if (selfHere === undefined) {
        stopsAt ??= entry.start;
        continue;
      }
      const parentId = selfHere.parentId;
      const topLevelByUserHere = isTopLevelByUser(selfHere);
      const choseTopLevel = topLevelByUserHere && !previousTopLevelByUser;
      previousTopLevelByUser = topLevelByUserHere;
      const unchanged =
        !choseTopLevel &&
        (parentId === oldParentId ||
          // 移す前の上位領域がその年に存在しないので最上位の記録は、所属の続きとみなす。
          (parentId === undefined &&
            oldParentId !== undefined &&
            !insideAny(entry.start, existenceIntervals(existence, oldParentId), calendar)));
      if (!unchanged || destinationUnderTarget(targetId, entries, i, entry.start) !== null) {
        stopsAt ??= entry.start;
        break;
      }
      stopsAt = null;
      // 存在しない年の記録（下位領域の無い間の国など）にも書く。書かないと、
      // 下位領域が戻ったときに、その年だけ元の上位領域の下に現れる。
      carried.push(entry.start);
    }
    let splitAt: TimePoint | null = null;
    let effectiveCarried: readonly TimePoint[] = carried;
    if (destinationReturnsAt !== null && (stopsAt === null || compare(destinationReturnsAt, stopsAt, calendar) < 0)) {
      splitAt = destinationReturnsAt;
      stopsAt = destinationReturnsAt;
      effectiveCarried = carried.filter((t) => compare(t, destinationReturnsAt, calendar) < 0);
    }
    // 形だけ無い期間を越えて、再び現れる年より先まで引き継ぎが届く所。
    const absenceCrossings = absenceCrossingsOf(presence, at, stopsAt, calendar);
    let effectiveStopsAt = stopsAt;
    if (
      options.carryAcrossAbsence === CARRY_ACROSS_ABSENCE.Stop &&
      absenceCrossings.length > 0
    ) {
      const reappearsAt = absenceCrossings[0]!.reappearsAt;
      splitAt = reappearsAt;
      effectiveCarried = carried.filter((t) => compare(t, reappearsAt, calendar) < 0);
      effectiveStopsAt = reappearsAt;
    }
    const window = intersectIntervals(
      [{ start: at, end: effectiveStopsAt }],
      presence,
      calendar,
    );
    const cycleAt = destinationUnderTarget(targetId, entries, index, at, effectiveStopsAt);
    plans.push({
      targetId,
      oldParentId,
      carried: effectiveCarried,
      stopsAt: effectiveStopsAt,
      cycleAt,
      window,
      absenceCrossings,
      splitAt,
    });
  }
  return plans;
}

/**
 * 引き継ぎの計画のうち、循環する（{@link ParentCarryPlan.cycleAt} がある）最初の 1 件。無ければ
 * null。確定と、確定の前のダイアログが使う。
 */
export function firstParentCycle(
  plans: readonly ParentCarryPlan[],
): { readonly targetId: FeatureId; readonly at: TimePoint } | null {
  for (const plan of plans) if (plan.cycleAt !== null) return { targetId: plan.targetId, at: plan.cycleAt };
  return null;
}

/**
 * 計画のとおりに、移す地物のより新しい記録の所属を書き換える。書き換えるのは所属だけ。
 * 利用者が選んだ所属なので `withChosenParentId` で書く。何も変わらなければ、入力をそのまま返す。
 */
export function applyParentCarry(
  histories: readonly FeatureHistory[],
  plans: readonly ParentCarryPlan[],
  newParentOf: (targetId: FeatureId) => FeatureId | undefined,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let current = histories;
  for (const plan of plans) {
    if (plan.carried.length === 0 && plan.splitAt === null) continue;
    const index = current.findIndex((h) => h.featureId === plan.targetId);
    const history = index >= 0 ? current[index] : undefined;
    if (history === undefined) continue;
    const newParentId = newParentOf(plan.targetId);
    // 歴史の錨の途中で止めるときは、その年で分け、後ろ側を記録のとおりに残す。書き換える前に
    // 分けるので、後ろ側は元の所属を持つ。
    const baseSeries =
      plan.splitAt === null
        ? history.series
        : splitSeriesAt(history.series, plan.targetId, plan.splitAt, calendar);
    let changed = baseSeries !== history.series;
    const entries = baseSeries.entries.map((entry) => {
      if (!plan.carried.some((t) => compare(t, entry.start, calendar) === 0)) return entry;
      const features = entry.anchor.snapshot.features.map((f) => {
        if (!isAreaFeature(f) || f.id !== plan.targetId) return f;
        const alreadyChosen =
          f.parentId === newParentId && (newParentId !== undefined || isTopLevelByUser(f));
        return alreadyChosen ? f : withChosenParentId(f, newParentId);
      });
      if (features.every((f, k) => f === entry.anchor.snapshot.features[k])) return entry;
      changed = true;
      return withEntrySnapshot(entry, createAnchorSnapshot(features, entry.anchor.snapshot.vertices));
    });
    if (!changed) continue;
    const updated: FeatureHistory = { featureId: plan.targetId, series: { entries } };
    current = current.map((h, i) => (i === index ? updated : h));
  }
  return current;
}

/** 新しい所属が効く区間の和（どれかの地物に効いている区間）。 */
function carriedWindows(
  plans: readonly ParentCarryPlan[],
  calendar: Calendar,
): readonly TimeInterval[] {
  return mergeIntervals(
    plans.flatMap((p) => p.window),
    calendar,
  );
}

/**
 * この確定で新しく作る上位領域が、下位領域を全て失って存在しなくなる年。下位領域は移す
 * 地物だけなので、所属の止まる年か、地物の終わる年のうち、最も新しい年になる。1 つでも続くなら
 * null。記録には終わりを書かない。
 */
export function createdAggregateEndsAt(
  plans: readonly ParentCarryPlan[],
  calendar: Calendar,
): TimePoint | null {
  const windows = carriedWindows(plans, calendar);
  if (windows.length === 0) return null;
  const last = windows[windows.length - 1]!;
  return last.end;
}

/** 上位領域が存在しなくなる年と、また現れる年（{@link upcomingParentAbsence}）。 */
export interface ParentAbsence {
  /** 上位領域が存在しなくなる最初の年。その年も指している地物は、最上位と読む。 */
  readonly from: TimePoint;
  /**
   * 上位領域がまた現れる年。その年もこの上位領域を指す地物は、下位領域と読む。現れなければ
   * null。
   */
  readonly reappearsAt: TimePoint | null;
}

/**
 * 確認の画面の予告。`at` に `targetIds` を `parentId` の下へ移すと、その上位領域がより新しい年に
 * 存在しなくなるか。確定の後の所属の並び（{@link affiliationTimeline}）から求める。
 *
 * - 終わる年: 記録は指しているのに、上位領域が存在せず最上位と読む、最初の区間の始まり。
 * - また現れる年: その後で、下位領域と読めるようになる最初の年。
 *
 * 存在しない区間が、引き継ぎの止まる年以後に始まるなら言わない。確定で変えない記録が、
 * 元から指している範囲になる。移す地物がその年に存在しないときも、最上位になるものが無いので
 * 言わない。
 *
 * `index` は確定の前の記録の索引、`carryAcrossAbsence` は形の無い期間の扱いの選択。
 */
export function upcomingParentAbsence(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  at: TimePoint,
  targetIds: readonly FeatureId[],
  calendar: Calendar,
  index: ExistenceIndex = existenceIndexOf(histories, calendar),
  carryAcrossAbsence?: CarryAcrossAbsence,
): ParentAbsence | null {
  const plans = planParentCarry(
    histories,
    targetIds,
    { kind: CARRY_DESTINATION.Existing, parentId },
    at,
    calendar,
    index,
    carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence },
  );
  const gainingDuring = gainingDuringOf(index, plans);
  const endingWithChildren = endingChildrenIntervals(index, parentId);
  let from: TimePoint | null = null;
  const reappearCandidates: TimePoint[] = [];
  for (const plan of plans) {
    const timeline = affiliationTimeline({
      histories,
      index,
      targetId: plan.targetId,
      destinationParentId: parentId,
      at,
      stopsAt: plan.stopsAt,
      gainingDuring,
    });
    // 引き継ぎが止まる年より前に始まる区間だけを、今回の確定が影響する区間として扱う。
    const startsBeforeStop = (start: TimePoint): boolean =>
      plan.stopsAt === null || compare(start, plan.stopsAt, calendar) < 0;
    let previous: (typeof timeline)[number] | undefined;
    // 「親を指しているのに最上位とみなす区間」が隣り合って続いている間の、最初の区間の始まり。
    let absentFrom: TimePoint | null = null;
    for (const segment of timeline) {
      const pointing = segment.countedAsChild && segment.recordedAfterParentId === parentId;
      // 上位領域と一緒に終わったままの年は、最上位にはならない（決まり 6）。
      const absent = pointing && segment.afterParentId === undefined && !insideAny(segment.interval.start, endingWithChildren, calendar);
      // 直前の区間が、隣り合う「親を指すのに最上位と読む区間」かどうか。
      const previousAbsentAdjacent =
        previous !== undefined &&
        previous.countedAsChild &&
        previous.recordedAfterParentId === parentId &&
        previous.afterParentId === undefined &&
        previous.interval.end !== null &&
        compare(previous.interval.end, segment.interval.start, calendar) === 0;
      if (absent && !previousAbsentAdjacent) absentFrom = segment.interval.start;
      if (absent && startsBeforeStop(segment.interval.start)) {
        if (from === null || compare(segment.interval.start, from, calendar) < 0) {
          from = segment.interval.start;
        }
      }
      // また現れる年に数えるのは、同じ地物で「指しているのに最上位と読む区間」から「下位領域と読む
      // 区間」へ移る境だけ。上位領域が戻った後に指し始めた年は数えない。
      if (
        pointing &&
        segment.afterParentId === parentId &&
        previousAbsentAdjacent &&
        // 止まる年以後に始まる、存在しない区間の終わりは言わない。
        absentFrom !== null &&
        startsBeforeStop(absentFrom)
      ) {
        reappearCandidates.push(segment.interval.start);
      }
      if (!absent) absentFrom = null;
      previous = segment;
    }
  }
  if (from === null) return null;
  // 終わる年より新しい、最も早い年を選ぶ。地物ごとに調べるので、別の地物の早い区間を
  // 拾わないように、最後に選ぶ。
  const after = reappearCandidates
    .filter((t) => compare(t, from!, calendar) > 0)
    .sort((a, b) => compare(a, b, calendar));
  return { from, reappearsAt: after[0] ?? null };
}

/**
 * 区間 `window` の間 `parentId` の下にある地物から見て、移した後に、上位領域が存在しない最初の
 * 区間。無ければ null。
 *
 * 確定の前の存在する区間を、そのまま使ってはいけない。下位領域の無い集約地物は、移した地物を得た
 * 年から存在する。上位領域の存在する区間は、確定の前からの分と、移した地物が下位領域と数えられる
 * 分の和にする。`index` は確定の前の記録の索引。
 */
export function parentAbsenceWithin(
  index: ExistenceIndex,
  parentId: FeatureId,
  window: readonly TimeInterval[],
): ParentAbsence | null {
  const { calendar } = index;
  const parentExists = mergeIntervals(
    [
      ...existenceIntervals(index, parentId),
      ...intersectIntervals(aggregateRecordIntervals(index, parentId), window, calendar),
    ],
    calendar,
  );
  const missing = subtractIntervals(window, parentExists, calendar);
  const first = [...missing].sort((a, b) => compare(a.start, b.start, calendar))[0];
  if (first === undefined) return null;
  // また現れる年は、上位領域が存在する次の区間の始まり。存在しない区間の終わりは、移した地物が
  // 終わる年や、引き継ぎの止まる年のこともあるので使わない。その年に今回の所属がまだ
  // 効いているときだけ言う。
  const back = parentExists.find((iv) => compare(iv.start, first.start, calendar) > 0);
  const reappears = back !== undefined && insideAny(back.start, window, calendar) ? back.start : null;
  return { from: first.start, reappearsAt: reappears };
}
