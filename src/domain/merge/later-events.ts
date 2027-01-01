// 集約地物を含む合体（結合）で、より新しい年に起きることを、結合のダイアログが確定の前に言うための
// 計画。
//
// 確定と同じ計画（`result-direct-domain.ts`・`later-anchors.ts`）を確定の前の記録に当て、
// 記録の所属を重ねて読む。確定は、主体の終わりや戻りを記録には書かず、読む側が決める。ここで読んだ
// 結果が確定の後と同じになることは、`later-anchors.adoption.property.test.ts` と
// `merge-result-direct-domain.property.test.tsx` が確かめる。
//
// - 形: 結果地物の直轄領の形が変わる年と、その元の主体。
// - 終わり: 主体が結果地物の中に存在しなくなる年。記録は続いていても、下位領域が全部無くなる年も
//   入る。主体の土地がどれも結果地物から外れないなら言わない。
// - 結果地物の終わり: どの主体も存在しなくなる年。その年の主体の終わりは言わない。
// - 戻り: 主体が元の地物としてまた存在する最初の年。その年の下位領域が、一緒に合体した地物だけなら
//   戻らないので除く。

import { CARRY_ACROSS_ABSENCE, type AbsenceCrossing, type CarryAcrossAbsence } from '../affiliation/parent-carry';
import { sourceReturnsUnder } from '../affiliation/return-anchors';
import {
  insideAny,
  intersectIntervals,
  mergeIntervals,
  subtractIntervals,
  type TimeInterval,
} from '../affiliation/series-intervals';
import { FEATURE_KIND } from '../feature';
import {
  aggregateRecordIntervals,
  existenceIndexOf,
  existenceIntervals,
  existingChildIntervals,
  sameIntervals,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, isWithin } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { planMergeLater, type MergeLaterPlan, type MergeTargetFate } from './later-anchors';
import { directDomainTargetRuns, previewMergeDirectDomain, type DirectDomainChange, type MergeDirectDomainPlan } from './result-direct-domain';
import { mergeRunAbsences } from './result-period';

/** 結合で移された、直轄領ではない下位領域の、その後の変化。 */
export type MergeChildChange =
  | { readonly kind: 'added' | 'ended' | 'topLevel'; readonly featureId: FeatureId }
  | { readonly kind: 'moved'; readonly featureId: FeatureId; readonly destinationId: FeatureId };

/** 合体した年より新しい 1 つの時点に起きること。 */
export interface MergeLaterEvent {
  readonly at: TimePoint;
  /** 結果地物の直轄領の形の変化の元の主体。 */
  readonly changed: readonly DirectDomainChange[];
  /** 終わって、結果地物からその部分が外れる主体。 */
  readonly ended: readonly FeatureId[];
  readonly children: readonly MergeChildChange[];
}

export type MergeLaterEvents =
  | {
      readonly kind: 'ok';
      /** 古い順。結果地物の終わりは入らない。 */
      readonly events: readonly MergeLaterEvent[];
      /** 結果地物の終わり（null は終わり無し）。 */
      readonly end: TimePoint | null;
      /** 元の地物としてまた現れる主体と、その最初の時点。 */
      readonly returns: readonly { readonly featureId: FeatureId; readonly at: TimePoint }[];
      /** 結合で消える地物の行く末。 */
      readonly fates: readonly MergeTargetFate[];
    }
  | Extract<MergeDirectDomainPlan, { readonly kind: 'refused' }>;

/**
 * 主体と下位領域が結果地物の中にあるかを記録から読み取る関数を作る。`memberIn` は、主体ごとの
 * 結果地物に含まれている期間。
 */
function createResultReader(
  index: ExistenceIndex,
  memberIn: ReadonlyMap<FeatureId, readonly TimeInterval[]>,
  endingIds: ReadonlySet<FeatureId>,
) {
  const { calendar } = index;
  const holdsAt = ({ start, end }: TimeInterval, t: TimePoint): boolean => isWithin(t, start, end, calendar);
  /** 区間が `t` の直前まで続いているか。 */
  const justBefore = ({ start, end }: TimeInterval, t: TimePoint): boolean =>
    compare(start, t, calendar) < 0 && (end === null || compare(end, t, calendar) >= 0);

  /**
   * 地物 `id` が、`t` に結果地物の中（主体そのものか、主体の下）にあるか。`holds` が
   * {@link justBefore} なら、`t` の直前で調べる。
   */
  const inResult = (
    id: FeatureId, t: TimePoint, holds: (iv: TimeInterval, t: TimePoint) => boolean, adoptedChildrenOnly = false,
  ): boolean => {
    const walked = new Set<FeatureId>();
    let current: FeatureId | undefined = id;
    let child: FeatureId | undefined;
    while (current !== undefined && !walked.has(current)) {
      walked.add(current);
      const spans: readonly { readonly interval: TimeInterval; readonly parentId: FeatureId | undefined }[] =
        index.spansOf.get(current) ?? [];
      const span = spans.find((s) => holds(s.interval, t));
      if (span === undefined) return false;
      if ((memberIn.get(current) ?? []).some((iv) => holds(iv, t))) {
        // 戻った主体自身の記録は、他方の消える主体の下を指していても付け替えない（adoptions）。
        // 州の所在を読むときは、その主体を通って結果地物へ入ったとは数えない。
        return !adoptedChildrenOnly || child === undefined || !endingIds.has(current) || !endingIds.has(child);
      }
      child = current;
      current = span.parentId;
    }
    return false;
  };

  /**
   * `t` の直前に、主体 `targetId` の下にあった土地。`ownLand` は、結果地物の直轄領に入る自分の
   * 土地があったか。`children` は、ほかの地物。途中に別の主体を挟むものは、その主体の分とする。
   */
  const landsBefore = (targetId: FeatureId, t: TimePoint): { readonly ownLand: boolean; readonly children: readonly FeatureId[] } => {
    const ending = endingIds.has(targetId);
    const children: FeatureId[] = [];
    let ownLand = false;
    if (index.spansOf.get(targetId)?.some((s) => s.kind !== FEATURE_KIND.Aggregate && justBefore(s.interval, t)) === true) {
      if (ending) ownLand = true;
      else children.push(targetId);
    }
    const walked = new Set<FeatureId>([targetId]);
    const queue: FeatureId[] = [targetId];
    for (let parentId = queue.pop(); parentId !== undefined; parentId = queue.pop()) {
      for (const { childId, span } of index.pointingAt.get(parentId) ?? []) {
        if (walked.has(childId) || !justBefore(span.interval, t)) continue;
        // 下位領域として続く末端地物の終了は、その地物の分として扱う（別の主体の下へ移った後も）。
        const member = memberIn.get(childId);
        if (member !== undefined && (!endingIds.has(childId) || member.some((iv) => justBefore(iv, t)))) continue;
        walked.add(childId);
        if (ending && span.directDomainOf === targetId) ownLand = true;
        else if (span.kind === FEATURE_KIND.Aggregate) queue.push(childId);
        else children.push(childId);
      }
    }
    return { ownLand, children };
  };
  return {
    landsBefore,
    inResultAt: (id: FeatureId, t: TimePoint): boolean => inResult(id, t, holdsAt),
    inResultBefore: (id: FeatureId, t: TimePoint): boolean => inResult(id, t, justBefore),
    childInResultAt: (id: FeatureId, t: TimePoint): boolean => inResult(id, t, holdsAt, true),
    childInResultBefore: (id: FeatureId, t: TimePoint): boolean => inResult(id, t, justBefore, true),
  };
}

/**
 * 確定が所属を書き換える区間（adoptions）のうち、直轄領でない下位領域の存在区間の変化。書き換える
 * 区間に一度も存在しない下位領域は扱わない。
 * 国 A から国 B への移動があっても、両方が結合結果に入る区間は一つにつないでから調べる。
 * 結合の対象そのものの変化は別の予告なので、ここでは扱わない。
 *
 * 存在は合体の後の存在で見る（`existenceAfter`）。合体で下位領域を失う集約地物は、合体の前より
 * 存在が短くなり、再び存在する年も遅れる。合体の前の存在で見ると、起きない追加を言ったり、
 * 起きる終わりを言わなかったり、追加の年を早く言ったりする。調べる年にも、合体の後の存在区間の
 * 始まりと終わりを入れる。
 */
function adoptedChildChanges(
  index: ExistenceIndex,
  later: MergeLaterPlan,
  targets: readonly FeatureId[],
  at: TimePoint,
  reader: ReturnType<typeof createResultReader>,
  existenceAfter: (id: FeatureId) => readonly TimeInterval[],
): readonly { readonly at: TimePoint; readonly change: MergeChildChange; readonly formerParent?: FeatureId }[] {
  const { calendar } = index;
  const afterCache = new Map<FeatureId, readonly TimeInterval[]>();
  const afterOf = (id: FeatureId): readonly TimeInterval[] => {
    let intervals = afterCache.get(id);
    if (intervals === undefined) afterCache.set(id, (intervals = existenceAfter(id)));
    return intervals;
  };
  const targetIds = new Set(targets);
  const adopted = new Map<FeatureId, TimeInterval[]>();
  for (const { fromId, childIds, during } of later.adoptions) {
    const children = new Set(childIds);
    for (const { childId, span } of index.pointingAt.get(fromId) ?? []) {
      if (!children.has(childId) || targetIds.has(childId) || span.directDomainOf !== undefined) continue;
      const intervals = intersectIntervals(
        intersectIntervals([span.interval], [during], calendar), afterOf(childId), calendar,
      );
      if (intervals.length === 0) continue;
      const list = adopted.get(childId);
      if (list === undefined) adopted.set(childId, [...intervals]);
      else list.push(...intervals);
    }
  }
  const before = (iv: TimeInterval, time: TimePoint): boolean =>
    compare(iv.start, time, calendar) < 0 && (iv.end === null || compare(iv.end, time, calendar) >= 0);
  const spanAt = (id: FeatureId, time: TimePoint) =>
    index.spansOf.get(id)?.find((span) => insideAny(time, [span.interval], calendar));
  const spanBefore = (id: FeatureId, time: TimePoint) =>
    index.spansOf.get(id)?.find((span) => before(span.interval, time));
  const existsAt = (id: FeatureId, time: TimePoint): boolean => insideAny(time, afterOf(id), calendar);
  const existsBefore = (id: FeatureId, time: TimePoint): boolean =>
    afterOf(id).some((iv) => before(iv, time));
  const changes: { at: TimePoint; change: MergeChildChange; formerParent?: FeatureId }[] = [];

  for (const [featureId, intervals] of adopted) {
    // 直接の所属だけを見ると、州が結果地物の中の別の下位領域へ移り、そこから外へ出る年を落とす。
    // 州自身の記録と存在、直接移された区間の境で、結果地物の中にいるかを前後比較する。
    const spans = index.spansOf.get(featureId) ?? [];
    const boundaries = [
      ...intervals,
      ...spans.map((span) => span.interval),
      ...existenceIntervals(index, featureId),
      ...afterOf(featureId),
    ].flatMap(({ start, end }) => end === null ? [start] : [start, end])
      .filter((time) => compare(time, at, calendar) > 0)
      .sort((a, b) => compare(a, b, calendar));
    let previous: TimePoint | undefined;
    for (const time of boundaries) {
      if (previous !== undefined && compare(previous, time, calendar) === 0) continue;
      previous = time;
      const old = spanBefore(featureId, time);
      const live = spanAt(featureId, time);
      const was = existsBefore(featureId, time);
      const exists = existsAt(featureId, time);
      const wasIn = was && reader.childInResultBefore(featureId, time);
      const inResult = exists && reader.childInResultAt(featureId, time);
      if (wasIn === inResult) continue;
      if (inResult) {
        // 直轄領の変化は別に知らせる。上位領域だけが戻って所属に変化がない年もその予告に任せる。
        if (live?.directDomainOf !== undefined || (was && old?.parentId === live?.parentId)) continue;
        changes.push({ at: time, change: { kind: 'added', featureId } });
        continue;
      }
      const oldParent = old?.parentId;
      if (old?.directDomainOf !== undefined || (exists && oldParent === live?.parentId)) continue;
      let change: MergeChildChange;
      if (!exists) change = { kind: 'ended', featureId };
      else {
        const parentId = live?.parentId;
        change = parentId !== undefined && existsAt(parentId, time) && spanAt(parentId, time)?.kind === FEATURE_KIND.Aggregate
          ? { kind: 'moved', featureId, destinationId: parentId }
          : { kind: 'topLevel', featureId };
      }
      changes.push({ at: time, change, ...(oldParent === undefined ? {} : { formerParent: oldParent }) });
    }
  }
  return changes;
}

/**
 * 合体の後も存在として数える中身（自分の面か、存在する下位領域）を、記録が持つ期間を読む関数を
 * 作る。
 *
 * 下位領域が主体なら、`inside` のときは、それが結果地物に入っている間だけ数え、そうでなければ、
 * 入っていない間だけ数える。間に挟まる集約地物も、同じ決まりで下までたどる。
 */
function createOccupiedReader(
  index: ExistenceIndex,
  memberIn: ReadonlyMap<FeatureId, readonly TimeInterval[]>,
  endingIds: ReadonlySet<FeatureId>,
  inside: boolean,
): (id: FeatureId) => readonly TimeInterval[] {
  const { calendar } = index;
  const known = new Map<FeatureId, readonly TimeInterval[]>();
  /** `id` から下へたどれる、まだ求めていない地物の区間をまとめて求め、`known` に入れる。 */
  const solveBelow = (id: FeatureId): void => {
    const current = new Map<FeatureId, readonly TimeInterval[]>();
    const childrenOf = new Map<FeatureId, ReturnType<typeof existingChildIntervals>>();
    const read = (featureId: FeatureId): readonly TimeInterval[] => known.get(featureId) ?? current.get(featureId) ?? [];
    const step = (featureId: FeatureId): readonly TimeInterval[] => {
      const asOneLand = (index.spansOf.get(featureId) ?? []).filter((s) => s.kind !== FEATURE_KIND.Aggregate).map((s) => s.interval);
      const withChildren = (childrenOf.get(featureId) ?? []).flatMap(({ childId, interval }) => {
        const counted = intersectIntervals([interval], read(childId), calendar);
        const member = memberIn.get(childId);
        if (member === undefined || (inside && !endingIds.has(childId))) return counted;
        return (inside ? intersectIntervals : subtractIntervals)(counted, member, calendar);
      });
      return mergeIntervals(
        [...asOneLand, ...intersectIntervals(mergeIntervals(withChildren, calendar), aggregateRecordIntervals(index, featureId), calendar)],
        calendar,
      );
    };
    let looped = false;
    const visit = (featureId: FeatureId): void => {
      if (known.has(featureId) || current.has(featureId)) return;
      if (childrenOf.has(featureId)) {
        looped = true;
        return;
      }
      const children = existingChildIntervals(index, featureId);
      childrenOf.set(featureId, children);
      for (const { childId } of children) visit(childId);
      current.set(featureId, step(featureId));
    };
    visit(id);
    // 2 つの地物の上下は年によって入れ替わることがあるので、正しい記録でも、たどっている途中の地物に
    // 戻る。そのときは、変わらなくなるまで繰り返す。地物ごとにたどり直すと、上位領域がいくつもある
    // 地物を道の数だけ計算し、段が増えるごとに倍々に遅くなる。
    for (let changed = looped; changed; ) {
      changed = false;
      for (const [featureId, before] of current) {
        const next = step(featureId);
        if (sameIntervals(next, before, calendar)) continue;
        current.set(featureId, next);
        changed = true;
      }
    }
    for (const [featureId, intervals] of current) known.set(featureId, intervals);
  };
  const occupied = (id: FeatureId): readonly TimeInterval[] => {
    if (!known.has(id)) solveBelow(id);
    return known.get(id) ?? [];
  };
  return occupied;
}

/** 形だけ無い期間を挟んで再び存在する主体 1 つ。 */
export interface MergeAbsenceCrossing extends AbsenceCrossing {
  readonly featureId: FeatureId;
}

/**
 * 記録は続いているが形の無い期間を挟んで、また存在する主体と、その期間。空でなければ、
 * また存在する年からも結果地物に含めるかを、ダイアログで選ばせる。どちらを選んでも結果が同じ
 * 期間は除く。
 */
export function planMergeAbsenceCrossings(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  endingIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
): readonly MergeAbsenceCrossing[] {
  const targets = [...new Set(targetIds)];
  const ending = new Set<FeatureId>(endingIds);
  const { carryPlans } = planMergeLater(histories, targets, endingIds, undefined, at, calendar);
  const found = targets.flatMap((featureId): MergeAbsenceCrossing[] =>
    (ending.has(featureId)
      ? mergeRunAbsences(histories, featureId, at, calendar)
      : (carryPlans.find((plan) => plan.targetId === featureId)?.absenceCrossings ?? [])
    ).map((crossing) => ({ featureId, ...crossing })),
  );
  if (found.length === 0) return found;
  const index = existenceIndexOf(histories, calendar);
  const stopped = planMergeLater(histories, targets, endingIds, undefined, at, calendar, CARRY_ACROSS_ABSENCE.Stop);
  const occupied = createOccupiedReader(index, stopped.leaving, ending, false);
  return found.flatMap((crossing) => {
    const again = existenceIntervals(index, crossing.featureId).filter((iv) => compare(iv.start, crossing.reappearsAt, calendar) === 0);
    const [back] = intersectIntervals(occupied(crossing.featureId), again, calendar);
    return back === undefined ? [] : [{ ...crossing, reappearsAt: back.start }];
  });
}

/** 結合で消える主体は土地を引き継ぐ間、下位領域として続く主体は所属を引き継ぐ間だけ数える。 */
function resultStays(
  index: ExistenceIndex,
  leaving: ReadonlyMap<FeatureId, readonly TimeInterval[]>,
  ending: ReadonlySet<FeatureId>,
) {
  const occupiedInside = createOccupiedReader(index, leaving, ending, true);
  const occupiedOutside = createOccupiedReader(index, leaving, ending, false);
  const intervalsOf = (id: FeatureId) => intersectIntervals(
    (ending.has(id) ? occupiedInside : occupiedOutside)(id),
    leaving.get(id) ?? [],
    index.calendar,
  );
  return { intervalsOf, occupiedOutside };
}

/** 上位領域が存在しないことを知らせるのは、結果地物に土地がある年だけ。 */
export function mergeResultWindow(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  endingIds: readonly FeatureId[],
  parentId: FeatureId,
  at: TimePoint,
  index: ExistenceIndex,
  carryAcrossAbsence?: CarryAcrossAbsence,
): readonly TimeInterval[] {
  const { leaving } = planMergeLater(histories, targetIds, endingIds, parentId, at, index.calendar, carryAcrossAbsence);
  const { intervalsOf } = resultStays(index, leaving, new Set(endingIds));
  const waits = sourceReturnsUnder(histories, parentId, targetIds, at, index.calendar)?.waits ?? [];
  return subtractIntervals(mergeIntervals(targetIds.flatMap(intervalsOf), index.calendar), waits, index.calendar);
}

/**
 * 集約地物を含む `targetIds` を `at` に合体するとき、より新しい年に起きること。`endingIds` は
 * 合体で消える主体。結果地物の直轄領の形を作れない年があれば、その理由を返す。
 */
export function planMergeLaterEvents(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  endingIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): MergeLaterEvents {
  const targets = [...new Set(targetIds)];
  const later = planMergeLater(histories, targets, endingIds, undefined, at, calendar, carryAcrossAbsence);
  const chosen = directDomainTargetRuns(histories, later.carryPlans, at, calendar);
  const directDomain = previewMergeDirectDomain(histories, endingIds, chosen, at, calendar, carryAcrossAbsence);
  if (directDomain.kind === 'refused') return directDomain;

  const index = existenceIndexOf(histories, calendar);
  const ending = new Set<FeatureId>(endingIds);
  const reader = createResultReader(index, later.leaving, ending);

  const existsAt = (id: FeatureId, t: TimePoint): boolean => insideAny(t, existenceIntervals(index, id), calendar);
  const { intervalsOf, occupiedOutside } = resultStays(index, later.leaving, ending);
  // 合体の後の存在区間。合体の前の存在のうち、自分の面か、合体の後も自分の下に残る下位領域が
  // ある年だけが残る（`occupiedOutside` は、主体である下位領域を、結果地物へ移る区間の外でだけ
  // 数える）。消える主体自身は、存在しなくなる区間も除く。
  const existenceAfter = (id: FeatureId): readonly TimeInterval[] => {
    const kept = intersectIntervals(existenceIntervals(index, id), occupiedOutside(id), calendar);
    return ending.has(id) ? subtractIntervals(kept, later.leaving.get(id) ?? [], calendar) : kept;
  };
  // 主体ごとの、結果地物の中に存在する区間の終わり。
  const stays = targets.map((featureId) => ({
    featureId,
    ends: intervalsOf(featureId).map((iv) => iv.end),
  }));
  // 下位領域として続く末端地物が、結果地物の中で終わる時点。ほかの下位領域の下へ移ってから
  // 終わることもある。
  const endsBelow = (featureId: FeatureId): readonly TimePoint[] =>
    occupiedOutside(featureId).flatMap(({ end: t }) =>
      t !== null && compare(t, at, calendar) > 0 && reader.inResultBefore(featureId, t) ? [t] : [],
    );
  // 主体ごとの最後の終わりのうち、最も遅いもの。記録に書かれた終わり（`mergeResultEndAt`）は
  // 使わない。下位領域として続く末端地物は、途切れた後でまた結果地物の下に入ることがある。
  const lastEnds = stays.flatMap(({ ends }) => ends.slice(-1));
  const end = lastEnds.reduce<TimePoint | null>(
    (a, b) => (a === null || b === null ? null : compare(a, b, calendar) >= 0 ? a : b),
    lastEnds[0] ?? null,
  );

  const events: { at: TimePoint; changed: readonly DirectDomainChange[]; ended: FeatureId[]; children: MergeChildChange[] }[] = [];
  const eventAt = (t: TimePoint) => {
    let event = events.find((e) => compare(e.at, t, calendar) === 0);
    if (event === undefined) events.push((event = { at: t, changed: [], ended: [], children: [] }));
    return event;
  };
  for (const step of directDomain.steps) {
    eventAt(step.at).changed = step.changed.filter(({ featureId }) => existsAt(featureId, step.at));
  }
  for (const { featureId, ends } of stays) {
    for (const t of ending.has(featureId) ? ends : endsBelow(featureId)) {
      if (t === null || existsAt(featureId, t)) continue;
      const { ownLand, children } = reader.landsBefore(featureId, t);
      const landChanges = directDomain.steps.some((step) => compare(step.at, t, calendar) === 0);
      if ((ownLand && landChanges) || children.some((id) => !existsAt(id, t) || !reader.inResultAt(id, t))) eventAt(t).ended.push(featureId);
    }
  }

  for (const { at: time, change, formerParent } of adoptedChildChanges(index, later, targets, at, reader, existenceAfter)) {
    const event = eventAt(time);
    // 主体の終了でその部分が外れることはすでに言っている。同じ内容を州ごとに繰り返さない。
    if (formerParent === undefined || !event.ended.includes(formerParent)) event.children.push(change);
  }

  const returns = targets.flatMap((featureId) => {
    const stints = occupiedOutside(featureId);
    if (!ending.has(featureId)) {
      // 下位領域として続く末端地物が、結果地物の中で終わった後、外で現れる最初の年。終わった後に
      // 結果地物の下へ戻っていれば、その後に外へ移って終わり、また現れても、合体による戻りではない。
      // 結果地物の下に戻る年は、選択の案内（{@link planMergeAbsenceCrossings}）で表示する。
      const [back] = endsBelow(featureId).flatMap((t) => {
        const next = stints.find((iv) => compare(iv.start, t, calendar) >= 0);
        return next === undefined || reader.inResultAt(featureId, next.start) ? [] : [next];
      });
      return back === undefined ? [] : [{ featureId, at: back.start }];
    }
    const leftAt = later.leaving.get(featureId)?.at(-1)?.end;
    if (leftAt === undefined || leftAt === null) return [];
    const [back] = intersectIntervals(stints, [{ start: leftAt, end: null }], calendar);
    return back === undefined ? [] : [{ featureId, at: back.start }];
  });
  return {
    kind: 'ok',
    events: events
      .filter((e) => (e.changed.length > 0 || e.ended.length > 0 || e.children.length > 0) && (end === null || compare(e.at, end, calendar) < 0))
      .sort((a, b) => compare(a.at, b.at, calendar)),
    end,
    returns,
    fates: later.fates,
  };
}
