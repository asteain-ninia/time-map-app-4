// 合体（結合）で、消える主体と、結果地物の下へ移る地物の記録を動かす。
// 確定（`applyMergeProposal`）と、結合のダイアログの予告（{@link planMergeParentChanges}）が同じ
// 処理を使う。
//
// 下位領域を全て失った上位領域の記録は切らない。その年に存在しないことは、読む側が決める。予告は、
// 動かした後の記録に仮の結果地物を足し、確定の前と存在する期間を比べる。形の計算はしない。
// 確定の後の記録で比べた結果と同じになることは、`later-anchors.adoption.property.test.ts` が
// 確かめる。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { dissolvedStayAt, releaseDissolvedAt } from '../affiliation/dissolved-direct-domain';
import { cutDormantRecordsOfMoved } from '../affiliation/direct-domain-records';
import { emptiedPlansBetween, NOWHERE_RECORD, recordsWithMovedParents, type EmptiedParentPlan } from '../affiliation/emptied-parents';
import { repointParentWithin } from '../affiliation/interval-edit';
import { applyParentCarry, type CarryAcrossAbsence } from '../affiliation/parent-carry';
import { cutSeries, insideAny, intersectIntervals, mergeIntervals, subtractIntervals, type TimeInterval } from '../affiliation/series-intervals';
import { dropVacatedAggregates, withAncestors } from '../affiliation/vacated-aggregates';
import { seriesCarriesOwner } from '../editing/ownerless-history';
import { planAbsentYearCuts } from '../editing/parent-settle';
import { createAggregateFeature, createLeafFeature, FEATURE_KIND, type Feature } from '../feature';
import { aggregateRecordIntervals, existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import { asAnchorId, asFeatureId, type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape } from '../ring';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { createVertexStore } from '../vertex';

import {
  mergeAggregateResultEndAt,
  movesWithParent,
  planMergeLater,
  type MergeLaterPlan,
  type MergeTargetFate,
} from './later-anchors';
import { mergeResultEndAt } from './result-period';

/** 合体で動く地物。 */
export interface MergeMove {
  readonly targetIds: readonly FeatureId[];
  /** 合体で消える主体。 */
  readonly endingIds: readonly FeatureId[];
  /**
   * 結果地物を下位領域に加える既存の地物。新しい上位領域を挟む場合は、その上の地物。最上位なら
   * 無い。
   */
  readonly gainingId: FeatureId | undefined;
  readonly resultId: FeatureId;
  /** 形だけ無い期間を越えて再び現れる主体も、結果地物へ入れるか（結合のダイアログの選択）。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence | undefined;
}

export interface MovedMergeRecords {
  /**
   * 動かす前の記録。主体か上位領域が、上位領域の終わった後の直轄領なら、ふつうの地物に
   * 直してある。
   */
  readonly before: readonly FeatureHistory[];
  /** 動かした後の記録（結果地物はまだ無い）。 */
  readonly after: readonly FeatureHistory[];
  readonly later: MergeLaterPlan;
  /**
   * `gainingId` が、また直轄領の記録で存在する年。その年からは上位領域になれない。無ければ
   * null。
   */
  readonly gainingReturnsAt: TimePoint | null;
}

/** `at` の合体で、主体とその下位領域の記録を動かす。`histories` は確定の前の記録。 */
export function moveMergeRecords(
  histories: readonly FeatureHistory[],
  { targetIds, endingIds, gainingId, resultId, carryAcrossAbsence }: MergeMove,
  at: TimePoint,
  calendar: Calendar,
): MovedMergeRecords {
  // 主体が直轄領なら、存在しなかった年の記録を先に切る。残すと、結果地物の下に現れる。
  //
  // 合体の後も続く主体か、結果地物の上位領域 `gainingId` が、上位領域の終わった後の直轄領なら、
  // その年の記録をふつうの地物に直す。直さずに下位領域を持たせると、終わった上位領域を指す
  // 集約地物の記録になる。`gainingId` がまた直轄領に戻る年 `gainingReturnsAt` からは、
  // 結果地物は最上位で続く。
  const ending = new Set<FeatureId>(endingIds);
  const gainingReturnsAt =
    gainingId === undefined ? null : (dissolvedStayAt(histories, gainingId, at, calendar)?.stopsAt ?? null);
  const before = releaseDissolvedAt(
    cutDormantRecordsOfMoved(histories, targetIds, at, calendar),
    [...targetIds.filter((id) => !ending.has(id)), ...(gainingId === undefined ? [] : [gainingId])],
    at,
    calendar,
  );
  const later = planMergeLater(before, targetIds, endingIds, gainingId, at, calendar, carryAcrossAbsence);
  // 1. 合体の後も続く末端地物の、より新しい歴史の錨の上位領域を、結果地物に書き換える。
  //    所属変更と同じ決まりで、所属が実際に変わる歴史の錨と、時間的飛び地の後で止める。
  //    歴史の錨を開始の時点で引くので、記録を切る前に行う。
  let after = applyParentCarry(before, later.carryPlans, () => resultId, calendar);
  // 2. 消える地物を上位領域に指す記録を、その地物が存在しなくなる期間の中だけ、
  //    結果地物へ付け替える。期間の境で歴史の錨を分け、外は元のまま残す。
  const include = movesWithParent(before, at, calendar);
  for (const { fromId, during, childIds } of later.adoptions) {
    after = repointParentWithin(after, childIds, fromId, resultId, [during], calendar, include);
  }
  // 3. 消える地物の記録を、存在しなくなる期間だけ切る。後に戻る記録は残る。
  after = cutMergeEndingTargets(after, later.fates, calendar);
  return { before, after, later, gainingReturnsAt };
}

/**
 * 消える地物の記録から、存在しなくなる期間を取り除く。その地物を含む歴史の錨が残らなければ、
 * 系列ごと消す。
 */
function cutMergeEndingTargets(
  histories: readonly FeatureHistory[],
  fates: readonly MergeTargetFate[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const { featureId, gone } of fates) {
    const index = out.findIndex((h) => h.featureId === featureId);
    const own = index >= 0 ? out[index] : undefined;
    if (own === undefined) continue;
    const series = cutSeries(own.series, featureId, [gone], calendar);
    out =
      !seriesCarriesOwner(series, featureId)
        ? out.filter((_, i) => i !== index)
        : out.map((h, i) => (i === index ? { featureId, series } : h));
  }
  return out;
}

/**
 * 合体で、どの年にも存在しなくなった上位領域を、その上も含めて、記録ごと消す。
 *
 * 確定の前に、記録のある年の全部で存在していたものは、存在しない年の直轄領に指されていても消す。
 * 残すと、保存の前の確認で指摘される。確定の前から存在しない年の記録も持つものは、指されていれば
 * 残す。
 */
export function dropParentsVacatedByMerge(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const was = existenceIndexOf(before, calendar);
  const now = existenceIndexOf(histories, calendar);
  const candidates = withAncestors(was, targetIds);
  const alwaysExisted = [...candidates].filter(
    (id) => subtractIntervals(aggregateRecordIntervals(now, id), existenceIntervals(was, id), calendar).length === 0,
  );
  return dropVacatedAggregates(
    before,
    dropVacatedAggregates(before, histories, alwaysExisted, calendar, { releaseDirectDomains: true }),
    candidates,
    calendar,
  );
}

const PREVIEW_RESULT_ID = asFeatureId('merge-notice-result');
const PREVIEW_LAND_ID = asFeatureId('merge-notice-result-land');

/** 合体の確定で、記録が無くなる歴史の錨 1 つ。 */
export interface RemovedRecord {
  readonly feature: Feature;
  readonly at: TimePoint;
}

/** 結合のダイアログの予告（{@link planMergeParentChanges}）。 */
export interface MergeParentChanges {
  /** 下位領域を全て失って存在しなくなる上位領域。 */
  readonly emptied: readonly EmptiedParentPlan[];
  /**
   * 記録を消す歴史の錨。結果地物が 1 枚の面のまま続き、その下へ移った集約地物が存在しない年では、
   * 確定時にその記録を消す（`planAbsentYearCuts`）。どの年にも存在しなくなる地物は `emptied` に
   * 入れる。
   */
  readonly removed: readonly RemovedRecord[];
}

/**
 * `at` に合体すると、下位領域を全て失って存在しなくなる上位領域（その上も含めて、下から順）と、
 * 記録を消す歴史の錨。`histories` は確定の前の記録。
 *
 * 調べるのは、主体と、どこかの年に主体の上位領域である地物。消える主体は `later-events.ts` が
 * 言うので除く。合体の後も続く末端地物は、より新しい年に集約地物になって、消える地物だけを
 * 下位領域に持つことがあるので入れる。
 */
export function planMergeParentChanges(
  histories: readonly FeatureHistory[],
  move: Omit<MergeMove, 'resultId'>,
  at: TimePoint,
  calendar: Calendar,
): MergeParentChanges {
  const index = existenceIndexOf(histories, calendar);
  const ending = new Set<FeatureId>(move.endingIds);
  const watched = [...withAncestors(index, move.targetIds)].filter((id) => !ending.has(id));
  // 上位領域も下位領域も持ったことの無い主体だけなら、動く記録は主体のものだけ。
  if (watched.length === 0 && move.targetIds.every((id) => !index.pointingAt.has(id))) return { emptied: [], removed: [] };
  const moved = moveMergeRecords(histories, { ...move, resultId: PREVIEW_RESULT_ID }, at, calendar);
  // 続く主体の、合体した年の記録の所属。確定は、案の内容で書く。
  const settled = recordsWithMovedParents(moved.after, moved.later.carryPlans, PREVIEW_RESULT_ID, at, calendar);
  let after: readonly FeatureHistory[] = [...settled, ...resultStandIns(moved, move, at, calendar)];
  if (move.gainingId !== undefined && moved.gainingReturnsAt !== null) {
    after = repointParentWithin(
      after, [PREVIEW_RESULT_ID], move.gainingId, undefined, [{ start: moved.gainingReturnsAt, end: null }], calendar,
    );
  }
  const emptied = watched.length === 0 ? [] : emptiedPlansBetween(histories, after, watched, at, calendar, {
    index,
    drop: (predicted) => dropParentsVacatedByMerge(moved.before, predicted, move.targetIds, calendar),
  });
  const vanished = new Set(emptied.flatMap((p) => (p.nowhere === NOWHERE_RECORD.Removed ? [p.featureId] : [])));
  const removed = moved.later.adoptions.every((a) => a.childIds.length === 0)
    ? []
    : planAbsentYearCuts(histories, after, PREVIEW_RESULT_ID, calendar).flatMap(({ featureId, cuts }) =>
        vanished.has(featureId) ? [] : recordsStartingIn(histories, featureId, cuts, calendar),
      );
  return { emptied, removed };
}

/** 地物 `id` の記録のうち、`intervals` の中で始まる歴史の錨のもの（古い順）。 */
function recordsStartingIn(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): readonly RemovedRecord[] {
  return (histories.find((h) => h.featureId === id)?.series.entries ?? []).flatMap(({ start, anchor }) => {
    const feature = anchor.snapshot.features.find((f) => f.id === id);
    return feature === undefined || !insideAny(start, intervals, calendar) ? [] : [{ feature, at: start }];
  });
}

/**
 * 予告で存在する期間を求めるための、仮の結果地物。形は持たない。末端地物どうしなら、
 * 主体のうち最も遅い終わりまで続く末端地物。集約地物を含むなら、確定と同じ終わりの集約地物と、
 * 直轄領が存在する年の直轄領。
 */
function resultStandIns(
  { before, later }: MovedMergeRecords,
  { targetIds, gainingId, carryAcrossAbsence }: Omit<MergeMove, 'resultId'>,
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const attributes = createBasicAttributes('', 0, 0);
  const color = createColorInfo(true, '#000000', '#000000', '#000000');
  const shape = createShape([]);
  const under = gainingId === undefined ? {} : { parentId: gainingId };
  const historyOf = (feature: Feature, during: readonly TimeInterval[]): FeatureHistory => ({
    featureId: feature.id,
    series: {
      entries: during.map(({ start, end }, i) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`${feature.id}-${String(i)}`), createAnchorSnapshot([feature], createVertexStore([]))),
          start,
          end,
        ),
      ),
    },
  });
  const index = existenceIndexOf(before, calendar);
  const spansWhere = (id: FeatureId, leaf: boolean): readonly TimeInterval[] =>
    (index.spansOf.get(id) ?? []).flatMap((s) => ((s.kind === FEATURE_KIND.Leaf) === leaf ? [s.interval] : []));
  const leafOnly =
    later.fates.length === new Set(targetIds).size &&
    later.fates.every(({ featureId }) => insideAny(at, spansWhere(featureId, true), calendar));
  if (leafOnly) {
    const end = mergeResultEndAt(before, targetIds, at, calendar, carryAcrossAbsence);
    return [historyOf(createLeafFeature(PREVIEW_RESULT_ID, attributes, color, shape, under), [{ start: at, end }])];
  }
  const land = mergeIntervals(
    later.fates.flatMap(({ featureId, gone }) =>
      intersectIntervals(
        [
          ...spansWhere(featureId, true),
          ...(index.pointingAt.get(featureId) ?? []).flatMap(({ span }) =>
            span.directDomainOf === featureId ? [span.interval] : [],
          ),
        ],
        [gone],
        calendar,
      ),
    ),
    calendar,
  );
  const result = createAggregateFeature(PREVIEW_RESULT_ID, attributes, color, under);
  const domain = createLeafFeature(PREVIEW_LAND_ID, attributes, color, shape, { parentId: PREVIEW_RESULT_ID });
  const end = mergeAggregateResultEndAt(before, targetIds, later, at, calendar, carryAcrossAbsence);
  return [historyOf(result, [{ start: at, end }]), ...(land.length === 0 ? [] : [historyOf(domain, land)])];
}
