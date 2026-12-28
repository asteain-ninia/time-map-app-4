// 合体（結合）の確定が、**消える主体と、結果地物の下へ移る地物の記録をどう動かすか** の 1 本。確定（`editing/apply-merge-proposal.ts`
// の `applyMergeProposal`）が最初に通し、結合のダイアログの予告（{@link planMergeParentChanges}）も同じ 1 本を通す。
//
// 下位領域を全て失った上位領域の記録は切らない。その年に存在しないことは読む側が決める（`hierarchy/existence.ts`。所有者の
// 答え 2026-12-11「自動の消滅は記録せず、表示のたびに読み取る」）。予告は、動かした後の記録に結果地物の代わりを足して、確定の
// 前の記録との存在の差から数える。幾何は回さない。確定の後の記録との存在の差と同じになることは、
// `later-anchors.adoption.property.test.ts` が確かめる。純粋。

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
  /** 結合で消える主体（`mergeEndingTargets`）。 */
  readonly endingIds: readonly FeatureId[];
  /** 結果地物を下位領域として得る既存の地物（新しく作る上位領域なら、その配置先。無ければ最上位）。 */
  readonly gainingId: FeatureId | undefined;
  readonly resultId: FeatureId;
  /** 形だけ無い期間を越えて再び現れる主体も、結果地物へ入れるか（結合のダイアログの選択）。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence | undefined;
}

/** {@link moveMergeRecords} の結果。 */
export interface MovedMergeRecords {
  /** 移動前の記録（主体と置き場が、上位領域の終了より新しい年の直轄領なら、通常の地物に直したもの）。 */
  readonly before: readonly FeatureHistory[];
  /** 動かした後の記録（結果地物はまだ無い）。 */
  readonly after: readonly FeatureHistory[];
  readonly later: MergeLaterPlan;
  /** 置き場がまた直轄領の記録で存在する年（その年からは上位領域になれない）。無ければ null。 */
  readonly gainingReturnsAt: TimePoint | null;
}

/** `at` の合体で、主体とその下位領域の記録を動かす（先頭の注記）。`histories` は確定の前の記録。 */
export function moveMergeRecords(
  histories: readonly FeatureHistory[],
  { targetIds, endingIds, gainingId, resultId, carryAcrossAbsence }: MergeMove,
  at: TimePoint,
  calendar: Calendar,
): MovedMergeRecords {
  // 結合対象が直轄領なら、存在しなかった年の記録は結果地物の下に現れないように先に切る。結合の後も続く結合対象が
  // 解散の年の直轄領なら、その年の記録を通常の地物にしてから書く（所属変更と同じ）。結果地物の配置先 `gainingId` が
  // 解散の年の直轄領のときも同じ。直轄領を解除せずに下位領域を持たせると、終わった上位領域を指す集約地物の
  // 記録になる。配置先が再び直轄領の記録で存在する年 `gainingReturnsAt` からは上位領域になれないので、結果地物
  // （新しく作る上位領域があれば、そのいちばん上のもの）は、その年から最上位で続ける。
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
  // 1. **結合の後も続く結ぶ対象（混在の結合の末端）の後の年の錨も、上位領域を結果地物に変える**（所属変更の引き継ぎと
  // 同じ規則。`affiliation/parent-carry.ts`）。後の年の錨の所属が移る前のままなら結果地物へ書き換え、所属が本当に変わって
  // いる錨・時間的飛び地の後の錨で止める。引き継ぎは記録の始まりの年で相手を引き当てるので、区間を切る前に書く。
  let after = applyParentCarry(before, later.carryPlans, () => resultId, calendar);
  // 2. **消える地物を上位領域に指す記録を、その地物が居なくなる区間の中だけ結果地物へ付け替える**（所有者の答え
  // 2026-12-11。B262・B77 の州 P。決まりは `later-anchors.ts` の先頭）。区間の境で下位領域の錨を割り、区間の外は
  // 書かれたまま残す: 消える地物が先に終わっていた年は結合の前の記録のまま（上位領域が存在しない年は読む側で最上位と
  // 読む。B191）、消える地物が戻る年（時間的飛び地の後）は元の上位領域の下。結合した年より後に加わる
  // 下位領域も、その年から結果地物の下に入る。
  const include = movesWithParent(before, at, calendar);
  for (const { fromId, during, childIds } of later.adoptions) {
    after = repointParentWithin(after, childIds, fromId, resultId, [during], calendar, include);
  }
  // 3. 結合で消える地物を、居なくなる区間だけ自分の系列から切る（結果地物がそれを吸収する）。区間の外の錨
  // （時間的飛び地を挟んで後に戻る錨）は残る。
  after = cutMergeEndingTargets(after, later.fates, calendar);
  return { before, after, later, gainingReturnsAt };
}

/**
 * 結合で消える地物を、`later-anchors.ts` で存在しなくなる区間だけ自身の系列から削除する（区間の外の歴史の錨は
 * 残る）。地物の記録は自身の系列に置く（記録の置き場は 1 通り。B58）。持ち主が含まれる錨が残らなければ（中身の
 * 無い錨だけが残る場合も含む。`ownerless-history.ts`、B270）系列ごと削除する。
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
 * 合体で下位領域を失い、どの年にも存在しなくなった上位領域（そのさらに上位も含む）を、記録ごと削除する（B381。
 * 所属変更と同じ処理）。確定前に記録の全年に存在していたものは、存在しなかった年の直轄領の記録から参照されていても
 * 削除する（残すと、どの年にも存在しない国の記録が保存前の確認で指摘される）。確定前から存在しない年の記録も
 * 持つものは、参照されていれば残す（B381）。確定（`editing/apply-merge-proposal.ts`）と予告
 * （{@link planMergeParentChanges}）で使う。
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
   * 結果地物の下へ移る国などの、記録を削除する歴史の錨。結果地物が 1 枚の面のまま続く年に国が存在しなければ、
   * 確定処理はその年の国の記録を削除する（`editing/parent-settle.ts` の `planAbsentYearCuts`）。どの年にも
   * 存在しなくなる地物は `emptied` で示す。
   */
  readonly removed: readonly RemovedRecord[];
}

/**
 * **結合のダイアログの予告**: `at` に合体すると、下位領域を全て失って存在しなくなる上位領域（その上も。下から順）の計画と、
 * 記録を削除する歴史の錨。
 * 見るのは、主体と、どこかの年に主体の上位領域である地物。結合で消える主体は入れない（主体の行く末は `later-events.ts` が言う）。
 * 結合の後も続く結ぶ対象（混在の結合の末端）は、後の年に集約地物になって、結合で消える地物だけを下位領域に持つことがあるので、
 * 入れる。`histories` は確定の前の記録。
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
  // 続く結ぶ対象の、確定の年の記録の所属（確定は、提案の姿で書く）。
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
 * 予告処理で存在を数えるための、結果地物の仮の記録（形は持たない）。末端地物どうしの合体なら、主体のうち最も遅い
 * 終了年まで続く末端地物。集約地物を含む合体なら、確定と同じ終了年（`mergeAggregateResultEndAt`）の集約地物と、その
 * 直轄領が存在する年（消える主体が直轄領を持つか、1 枚の面に戻っている年。`result-direct-domain.ts`）。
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
