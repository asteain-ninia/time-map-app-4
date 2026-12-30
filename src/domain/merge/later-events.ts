// 集約地物を含む合体（結合）で、**合体した年より新しい年に起きること**を、結合のダイアログが確定の前に言うための 1 本。
// 確定（`editing/apply-merge-proposal.ts` の `applyMergeProposal`）と同じ計画（結果地物の直轄領の形は `result-direct-domain.ts`、
// 主体と下位領域の行く末は `later-anchors.ts` の `planMergeLater`）を、確定の前の記録に当てて読む（教訓 5.26 / 5.44）。純粋。
// 確定は、主体の終わりで外れる土地・結果地物の終わり・主体の戻りを書かず、確定した記録を読む側が決める（下位領域の居ない年には
// 存在しない。`hierarchy/existence.ts`）。ここでは、計画の区間に記録の所属を重ねて読む。確定した記録と同じになることは、性質テスト
// （`later-anchors.adoption.property.test.ts`・`ui/merge/merge-result-direct-domain.property.test.tsx`）が確かめる。
//
// **決まり**
// - 形: 結果地物の直轄領の形（座標）が変わる年と、その変化の元の主体。
// - 終わり: 主体が結果地物の中に存在しなくなる年。主体の記録が終わる年のほか、記録は続いていても下位領域が全部居なくなって
//   存在しないと読む年（`hierarchy/existence.ts`）も入る。混在の合体（結合）で下位領域として続く末端地物が終わる年も同じ。
//   その年に主体の下に居た土地が、どれも結果地物から外れないなら言わない（州がその年からほかの主体の下へ移る形）。
// - 結果地物の終わり: どの主体も結果地物の中に存在しなくなる年。その年の主体の終わりは言わない（末端地物どうしと同じ）。
// - 戻り: 時間的飛び地の後に、主体が元の地物としてまた存在する最初の年。確定は、戻る年の下位領域が一緒に合体した地物だけなら
//   主体を戻さないので、それも除く。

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
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, isWithin } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { planMergeLater, type MergeTargetFate } from './later-anchors';
import { directDomainTargetRuns, previewMergeDirectDomain, type DirectDomainChange, type MergeDirectDomainPlan } from './result-direct-domain';
import { mergeRunAbsences } from './result-period';

/** 合体した年より新しい 1 つの時点に起きること。 */
export interface MergeLaterEvent {
  readonly at: TimePoint;
  /** 結果地物の直轄領の形の変化の元の主体。 */
  readonly changed: readonly DirectDomainChange[];
  /** 終わって、結果地物からその部分が外れる主体。 */
  readonly ended: readonly FeatureId[];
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
 * 結果地物の中の、主体と下位領域の所在を記録から読み取る関数。`memberIn` は、主体ごとの、結果地物に入っている区間。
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

  /** 地物 `id` が、`t`（`holds` が {@link justBefore} なら、その直前）に結果地物の中（主体そのもの・主体の下）に居るか。 */
  const inResult = (id: FeatureId, t: TimePoint, holds: (iv: TimeInterval, t: TimePoint) => boolean): boolean => {
    const walked = new Set<FeatureId>();
    let current: FeatureId | undefined = id;
    while (current !== undefined && !walked.has(current)) {
      walked.add(current);
      const spans: readonly { readonly interval: TimeInterval; readonly parentId: FeatureId | undefined }[] =
        index.spansOf.get(current) ?? [];
      const span = spans.find((s) => holds(s.interval, t));
      if (span === undefined) return false;
      if ((memberIn.get(current) ?? []).some((iv) => holds(iv, t))) return true;
      current = span.parentId;
    }
    return false;
  };

  /**
   * `t` の直前に主体 `targetId` の下にあった土地。`ownLand` は、結果地物の直轄領に合わさる自分の土地（直轄領か、1
   * 枚の面）があったかどうか。`children` は、ほかの地物（途中に別の主体を挟むものは、その主体の分）。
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
  };
}

/**
 * 地物の記録が、合体の後も存在として数える中身（自分の面か、存在する下位領域）を持つ区間を読み取る関数。下位領域が
 * 主体なら、`inside`（結果地物に入っている間の主体を読むとき。その中身は結果地物の下へ移る）では、その主体も
 * 結果地物に入っている間だけ数える。そうでなければ、入っていない間だけ数える（入っている間は、記録された上位領域の
 * 下にない）。間に挟まる集約地物も、同じ規則で下までたどる（下位領域が一緒に合体した地物だけなら、確定時にその
 * 集約地物も存在しなくなる）。
 */
function createOccupiedReader(
  index: ExistenceIndex,
  memberIn: ReadonlyMap<FeatureId, readonly TimeInterval[]>,
  endingIds: ReadonlySet<FeatureId>,
  inside: boolean,
): (id: FeatureId) => readonly TimeInterval[] {
  const { calendar } = index;
  const known = new Map<FeatureId, readonly TimeInterval[]>();
  const walking = new Set<FeatureId>();
  const occupied = (id: FeatureId): readonly TimeInterval[] => {
    const done = known.get(id);
    if (done !== undefined) return done;
    // 所属が輪になった壊れた記録でも止まるように、たどっている地物を覚える（教訓 5.28）。
    if (walking.has(id)) return [];
    walking.add(id);
    const asOneLand = (index.spansOf.get(id) ?? []).filter((s) => s.kind !== FEATURE_KIND.Aggregate).map((s) => s.interval);
    const withChildren = existingChildIntervals(index, id).flatMap(({ childId, interval }) => {
      const counted = intersectIntervals([interval], occupied(childId), calendar);
      const member = memberIn.get(childId);
      if (member === undefined || (inside && !endingIds.has(childId))) return counted;
      return (inside ? intersectIntervals : subtractIntervals)(counted, member, calendar);
    });
    walking.delete(id);
    const out = mergeIntervals(
      [...asOneLand, ...intersectIntervals(mergeIntervals(withChildren, calendar), aggregateRecordIntervals(index, id), calendar)],
      calendar,
    );
    known.set(id, out);
    return out;
  };
  return occupied;
}

/** 形だけ無い期間を挟んで再び存在する主体 1 つ。 */
export interface MergeAbsenceCrossing extends AbsenceCrossing {
  readonly featureId: FeatureId;
}

/**
 * `at` で `targetIds` を合体（結合）するとき、記録が続いたまま形だけがない期間を挟んで再び存在する主体と、その期間の
 * 一覧（主体の並び・古い順）。空でなければ、結合のダイアログで、再び存在する年から先も結果地物に含めるかを選ばせる
 * （B389・B558）。元の地物として残しても、その年の下位領域が一緒に合体した地物だけで存在しない期間は、どちらを
 * 選んでも結果が変わらないので含めない。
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

/** 上位領域の不在を知らせるのは、結果地物に土地がある年だけ（上位領域と一緒に終わったままの年は無い）。 */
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
 * 集約地物を含む `targetIds` を `at` に合体（結合）するとき、より新しい年に起きる変化を計画する（先頭の決まり）。
 * `endingIds` は、結合で消える主体（`mergeEndingTargets`）。結果地物の直轄領の形を作れない年があれば、失敗理由を
 * 返す。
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
  // 主体ごとの、結果地物の中に存在する区間の終わり。
  const stays = targets.map((featureId) => ({
    featureId,
    ends: intervalsOf(featureId).map((iv) => iv.end),
  }));
  // 下位領域として続く末端地物の、結果地物の中で終わる時点（結果地物の下の、ほかの地物の下へ移ってから終わることもある）。
  const endsBelow = (featureId: FeatureId): readonly TimePoint[] =>
    occupiedOutside(featureId).flatMap(({ end: t }) =>
      t !== null && compare(t, at, calendar) > 0 && reader.inResultBefore(featureId, t) ? [t] : [],
    );
  // 主体ごとの最後の終了時点のうち、最も遅いもの。記録に書かれた終了年（`result-period.ts` の `mergeResultEndAt`）
  // では計算しない。下位領域として続く末端地物は、形を失った年で記録が途切れても、再び存在する年からまた結果地物の
  // 下に入ることがある。
  const lastEnds = stays.flatMap(({ ends }) => ends.slice(-1));
  const end = lastEnds.reduce<TimePoint | null>(
    (a, b) => (a === null || b === null ? null : compare(a, b, calendar) >= 0 ? a : b),
    lastEnds[0] ?? null,
  );

  const events: { at: TimePoint; changed: readonly DirectDomainChange[]; ended: FeatureId[] }[] = [];
  const eventAt = (t: TimePoint) => {
    let event = events.find((e) => compare(e.at, t, calendar) === 0);
    if (event === undefined) events.push((event = { at: t, changed: [], ended: [] }));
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

  const returns = targets.flatMap((featureId) => {
    const stints = occupiedOutside(featureId);
    if (!ending.has(featureId)) {
      // 下位領域として続く末端地物が、結果地物の中で終了してから外で現れる最初の年。結果地物の下に戻る年は、
      // 所属の選択の案内（{@link planMergeAbsenceCrossings}）がその年を表示するため含めない。
      const [firstEnd] = endsBelow(featureId);
      if (firstEnd === undefined) return [];
      const back = stints.find((iv) => compare(iv.start, firstEnd, calendar) >= 0 && !reader.inResultAt(featureId, iv.start));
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
      .filter((e) => (e.changed.length > 0 || e.ended.length > 0) && (end === null || compare(e.at, end, calendar) < 0))
      .sort((a, b) => compare(a.at, b.at, calendar)),
    end,
    returns,
    fates: later.fates,
  };
}
