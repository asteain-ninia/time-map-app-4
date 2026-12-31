// 合体（結合）で消える地物が、どの年まで存在しなくなるかと、その間のより新しい歴史の錨の扱い。
// 確定と結合のダイアログが、確定の前の記録から同じ計画（{@link planMergeLater}）を作る。
//
// 消える地物は、合体した年から、途切れずに続く期間（{@link mergeRunAt}）の終わりまで
// 存在しなくなる。時間的飛び地の後に戻る記録は残す。記録は続いているが形の無い期間の
// 後をどうするかは、ダイアログの選択（`carryAcrossAbsence`）で決まる。
//
// 消える地物を上位領域に指す記録は、その地物が存在しなくなる期間の中だけ、結果地物を指すように
// 書き換える（{@link MergeLaterPlan.adoptions}）。この 1 つの決まりで、次のようになる。
//
// - 合体した年より後に加わる下位領域や、一度離れて戻る下位領域も、その年から結果地物の下に入る。
// - 消える地物が先に終わっていた年は、元のまま。結果地物が続いていても、その下へは入れない。
// - 消える地物が戻る年は、元の上位領域の下に戻る。
//
// 書き換えないのは、消える地物自身の記録と、合体した年より後にできた直轄領。後の直轄領は消える
// 地物と一緒に無くし、土地は結果地物の形か直轄領に入れる
// （`result-series.ts`・`result-direct-domain.ts`）。結果地物の下位領域として続く末端地物は、
// 所属変更と同じ決まりで、より新しい歴史の錨の上位領域も書き換える
// （`affiliation/parent-carry.ts`）。
//
// ダイアログの一覧に出すのは、中身の変わる歴史の錨だけ（`recordChangeFlags`）。
// 下位領域の増減だけのものも入る。1 つ前と中身が同じものと、地物の載っていないものは、
// 利用者の書いた年ではないので出さない。出さなくても、存在しなくなる期間の中なら一緒に消える。

import { resolveAt } from '../anchor-series';
import { directChildrenWithin, recordChangeFlags } from '../affiliation/interval-edit';
import { insideAny, type TimeInterval } from '../affiliation/series-intervals';
import { CARRY_DESTINATION, planParentCarry, type CarryAcrossAbsence, type ParentCarryPlan } from '../affiliation/parent-carry';
import { recordInSeriesAt } from '../editing/containing-history';
import { isDirectDomainLeaf, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { mergeRunAt } from './result-period';

/** 結合で消える地物 1 件の行く末。 */
export interface MergeTargetFate {
  readonly featureId: FeatureId;
  /**
   * 合体した年より後で、途切れずに続く記録に含まれる歴史の錨の開始（古い順）。ダイアログの一覧に
   * 出す。
   */
  readonly laterAnchorStarts: readonly TimePoint[];
  /** {@link laterAnchorStarts} のうち、形のほか（名前・作業メモ・所属など）も変わるもの。 */
  readonly laterStartsBesidesShape: readonly TimePoint[];
  /** 合体で存在しなくなる区間（合体した年から）。 */
  readonly gone: TimeInterval;
}

/**
 * `at` に合体すると消える地物 `endingIds` が、どの年まで存在しなくなるか。`histories` は確定の
 * 前の記録。`at` に存在しない地物は返さない。
 */
export function planMergeTargetFates(
  histories: readonly FeatureHistory[],
  endingIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): readonly MergeTargetFate[] {
  return endingIds.flatMap((featureId): MergeTargetFate[] => {
    const entries = histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
    const resolved = resolveAt({ entries }, at, calendar);
    if (resolved.kind !== 'present') return [];
    const index = entries.indexOf(resolved.entry);
    if (!resolved.entry.anchor.snapshot.features.some((f) => f.id === featureId)) return [];
    const run = mergeRunAt(histories, featureId, at, calendar, carryAcrossAbsence);
    if (run === undefined) return [];
    const gone: TimeInterval = { start: run.start, end: run.goneUntil };
    const changes = recordChangeFlags(entries, featureId, histories, calendar);
    const besidesShape = recordChangeFlags(entries, featureId, histories, calendar, true);
    const laterAnchorStarts: TimePoint[] = [];
    const laterStartsBesidesShape: TimePoint[] = [];
    for (let i = index + 1; i < entries.length; i += 1) {
      const { start } = entries[i]!;
      if (changes[i] !== true || !insideAny(start, [gone], calendar)) continue;
      laterAnchorStarts.push(start);
      if (besidesShape[i] === true) laterStartsBesidesShape.push(start);
    }
    return [{ featureId, laterAnchorStarts, laterStartsBesidesShape, gone }];
  });
}

/** より新しい歴史の錨の計画（{@link planMergeLater}）。 */
export interface MergeLaterPlan {
  /** 結合で消える地物の行く末。 */
  readonly fates: readonly MergeTargetFate[];
  /** 合体の後も続く末端地物の、より新しい歴史の錨への所属の引き継ぎ。 */
  readonly carryPlans: readonly ParentCarryPlan[];
  /**
   * 消える地物ごとの、結果地物の下へ移る下位領域。`during` の間だけ、`fromId` を指す記録を
   * 結果地物へ付け替える。
   */
  readonly adoptions: readonly MergeAdoption[];
  /** 主体ごとの、元の上位領域の下から無くなる区間。 */
  readonly leaving: ReadonlyMap<FeatureId, readonly TimeInterval[]>;
}

/**
 * 集約地物の結果地物に書く終わり。主体のうち最も遅い終わりで、1 つでも終わらなければ null。
 * 消える地物の終わりは {@link mergeRunAt} で求める。下位領域として続く末端地物は、
 * 途切れた後でまた結果地物の下に入ることがあるので、引き継ぎの届く最後の
 * 期間（{@link MergeLaterPlan.carryPlans}）の終わりを使う。`histories` は
 * {@link planMergeLater} に渡したものと同じ記録。
 */
export function mergeAggregateResultEndAt(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  { carryPlans }: MergeLaterPlan,
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): TimePoint | null {
  let latest: TimePoint | null = null;
  for (const id of targetIds) {
    const lastStart = carryPlans.find((plan) => plan.targetId === id)?.window.at(-1)?.start ?? at;
    const end = mergeRunAt(histories, id, lastStart, calendar, carryAcrossAbsence)?.end ?? null;
    if (end === null) return null;
    if (latest === null || compare(end, latest, calendar) > 0) latest = end;
  }
  return latest;
}

export interface MergeAdoption {
  /** 結合で消える地物。 */
  readonly fromId: FeatureId;
  /** `fromId` が合体で存在しなくなる区間。 */
  readonly during: TimeInterval;
  /** `during` のどこかで `fromId` を上位領域に指す記録を持つ地物。 */
  readonly childIds: readonly FeatureId[];
}

/**
 * この記録を、上位領域と一緒に移すか。合体した年にあった直轄領は移す。より新しい年にできた
 * 直轄領の土地は、結果地物の形に入るので移さない。同じ地物がふつうの下位領域に戻った記録は
 * 移すので、記録ごとに調べる。
 */
export function movesWithParent(
  histories: readonly FeatureHistory[],
  at: TimePoint,
  calendar: Calendar,
): (feature: Feature) => boolean {
  return (feature) => {
    if (!isDirectDomainLeaf(feature)) return true;
    const own = histories.find((h) => h.featureId === feature.id);
    if (own === undefined) return false;
    const atMerge = recordInSeriesAt(own.series, feature.id, at, calendar)?.feature;
    return atMerge !== undefined && atMerge.parentId === feature.parentId && isDirectDomainLeaf(atMerge);
  };
}

/**
 * `at` に `targetIds` を合体するときの、より新しい歴史の錨の計画。
 *
 * - `endingIds`: 合体で消える主体。
 * - `gainingId`: 結果地物を下位領域に得る、既にある地物。新しい上位領域を挟むなら、
 *   その上の地物。最上位なら無い。
 * - `histories`: 確定の前の記録。
 */
export function planMergeLater(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  endingIds: readonly FeatureId[],
  gainingId: FeatureId | undefined,
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): MergeLaterPlan {
  const fates = planMergeTargetFates(histories, endingIds, at, calendar, carryAcrossAbsence);
  const ending = new Set<FeatureId>(endingIds);
  const survivors = [...new Set(targetIds)].filter((id) => !ending.has(id));
  const carryPlans =
    survivors.length === 0
      ? []
      : planParentCarry(
          histories,
          survivors,
          gainingId === undefined
            ? { kind: CARRY_DESTINATION.Created }
            : { kind: CARRY_DESTINATION.Created, underId: gainingId },
          at,
          calendar,
          undefined,
          // 上位領域が、また直轄領の記録で存在する年からは、結果地物は最上位で続く。
          { acrossDestinationReturn: true, ...(carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence }) },
        );
  const adoptions: MergeAdoption[] = fates.map((fate) => ({
    fromId: fate.featureId,
    during: fate.gone,
    childIds: directChildrenWithin(histories, fate.featureId, [fate.gone], calendar, movesWithParent(histories, at, calendar))
      .filter((id) => !ending.has(id)),
  }));
  const leaving = new Map<FeatureId, readonly TimeInterval[]>();
  for (const fate of fates) leaving.set(fate.featureId, [fate.gone]);
  for (const plan of carryPlans) leaving.set(plan.targetId, plan.window);
  return { fates, carryPlans, adoptions, leaving };
}
