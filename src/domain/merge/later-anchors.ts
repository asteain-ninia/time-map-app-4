// 結合（合体）で消える地物が **どの年まで居なくなるか** と、その間の後の年の錨の扱い（B218）。
//
// **何が壊れていたか。** 結合の確定は、結合した年の錨だけから結合で消える地物（結合の主体）を外していた。消える
// 地物に後の年の錨があると、その年から地物が下位領域と一緒にまた現れ、結果地物も同じ下位領域を持ったままに
// なった（開き直すとデータ整合性チェックが上位領域と下位領域の食い違いを言う）。郡どうしなら、後の年に結果地物と
// 重なった。
//
// **規則**: 消える地物は、結合した年で終わる。結合した年から、途切れずに居続ける区間（`result-period.ts` の `mergeRunAt`）の
// 終わりまで居なくなる。時間的飛び地を挟んで後に戻る錨は残し、その年から記録どおりに戻る。記録が続いたまま形だけ無い期間
// （下位領域が居ない間の国など）の後も居なくなるかは、結合のダイアログの選択（`carryAcrossAbsence`。B389・B558）で決まる。
// 続く末端の結ぶ対象の引き継ぎも、同じ選択に従う。
// 結合のダイアログは、居なくなる区間にある後の年の錨を一覧で見せる。
//
// **消える地物を上位領域に指す記録**（所有者の答え 2026-12-11。B262・B77 の州 P）: 消える地物を上位領域に指す記録は、
// **その地物が結合で居なくなる区間の中だけ** 結果地物を指すように書き換え、区間の外は書かれたまま残す
// （{@link MergeLaterPlan.adoptions}）。居なくなる区間は、結合の前の記録でその地物が居た年のうち、結合が居なくする年
// なので、1 つの決まりで次の全部が決まる。
//   - 結合した年の下位領域は、消える地物が居た間だけ結果地物の下に居る。
//   - 結合した年より後に消える地物の下へ加わる下位領域・一度ほかの上位領域へ移ってから戻る下位領域・時間的飛び地を
//     挟んで戻る下位領域も、その年から結果地物の下に入る（B262）。
//   - 消える地物が利用者の操作で先に終わっていた年（国 N が 1500 年に終わり、州 P がその年から最上位）は、結合の
//     前の記録のまま残る。結果地物がその後も続いていても、その下へは入れない（B77 の州 P）。
//   - 消える地物が後に戻る年（時間的飛び地の後）は、記録のとおり消える地物の下に戻る。
// 書き換えないもの: 結合で消える地物自身の記録（時間的飛び地の後に戻った結合の主体が、別の結合の主体を上位領域に指す年。その年は
// 読む側で最上位と読む）と、結合した年より後にできた直轄領（消える地物と一緒に無くす。B345）。無くした直轄領の土地は、
// 結果地物が末端地物ならその形に（`result-series.ts`）、集約地物なら結果地物の直轄領に（`result-direct-domain.ts`）入る。
// 混在の結合で結果地物の下位領域として続く末端の結ぶ対象は、所属変更の引き継ぎと同じ決まりで、後の年の錨の上位領域も
// 結果地物に変える（`affiliation/parent-carry.ts`）。{@link planMergeLater} がまとめて数える。
//
// **後の年の錨** は、中身の変わる記録だけ（`affiliation/interval-edit.ts` の `recordChangeFlags`）。下位領域が加わった・抜けた
// ことだけが違う錨も数える（B261）。アプリがほかの操作の
// 帳簿のために割った錨（中身が前の錨と同じ）は数えない（B246）。数えると、一覧が誰も書いていない年を言う。
// 地物の載っていない錨（形を無くした年の中身の無い錨）も数えない（B287）。数えると、一覧が地物の居ない年を言う。
// 数えない錨も、居なくなる区間の中にあれば一緒に消える。
//
// ダイアログの一覧・予告と確定は、同じ {@link planMergeLater} を確定の前の記録に当てて数える（教訓 5.26 / 5.29）。
// 純粋。

import { resolveAt } from '../anchor-series';
import { directChildrenWithin, recordChangeFlags } from '../affiliation/interval-edit';
import { insideAny, type TimeInterval } from '../affiliation/series-intervals';
import { CARRY_DESTINATION, planParentCarry, type CarryAcrossAbsence, type ParentCarryPlan } from '../affiliation/parent-carry';
import { recordInSeriesAt } from '../editing/containing-history';
import { isDirectDomainLeaf } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { mergeRunAt } from './result-period';

/** 結合で消える地物 1 件の行く末。 */
export interface MergeTargetFate {
  readonly featureId: FeatureId;
  /** 後の年の錨の始まり（結合した年より後、途切れずに続く記録の中にあるもの。古い順）。ダイアログが一覧に出す。 */
  readonly laterAnchorStarts: readonly TimePoint[];
  /** {@link laterAnchorStarts} のうち、形のほかの中身（名前・作業メモ・所属など）も変わる錨の始まり。 */
  readonly laterStartsBesidesShape: readonly TimePoint[];
  /** 結合で居なくなる区間（結合した年から）。 */
  readonly gone: TimeInterval;
}

/**
 * `at` に結合すると消える地物 `endingIds`（`mergeEndingTargets`）の行く末（先頭の注記の規則）。`histories` は
 * **確定の前の記録**。`at` に居ない地物は返さない。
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

/** 結合の後の年の錨の計画（{@link planMergeLater}）。 */
export interface MergeLaterPlan {
  /** 結合で消える地物の行く末。 */
  readonly fates: readonly MergeTargetFate[];
  /**
   * 結合の後も続く結ぶ対象（混在の結合の末端）の、後の年の錨への引き継ぎ（所属変更と同じ `planParentCarry`）。
   */
  readonly carryPlans: readonly ParentCarryPlan[];
  /**
   * 消える地物ごとの、結果地物の下へ移る下位領域（先頭の注記の決まり）。`childIds` は、`during`（消える地物の居なくなる
   * 区間）のどこかで `fromId` を上位領域に指す記録を持つ地物。確定は、その記録を `during` の中だけ結果地物へ付け替える。
   */
  readonly adoptions: readonly MergeAdoption[];
  /** 結ぶ対象ごとの、元の上位領域の下に居なくなる区間。 */
  readonly leaving: ReadonlyMap<FeatureId, readonly TimeInterval[]>;
}

/**
 * 集約地物の結果地物に書く終了年: 結ぶ対象のうち最も遅い終了年（1 つでも終わらなければ null。所有者の答え 2026-12-11 の B77）。
 * 結合で消える地物の終わりは {@link mergeRunAt}。下位領域として続く末端地物は、形を失っても、再び存在する年からまた結果地物の
 * 下に居ることがあるので、引き継ぎの届く最後の期間（{@link MergeLaterPlan.carryPlans}）に存在し続ける終わりで数える。
 * 終了年が無くても、下位領域の居ない年に存在しないことは、読む側が決める（`hierarchy/existence.ts`）。
 * `histories` は {@link planMergeLater} に渡したのと同じ記録。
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

/** 消える地物 1 件の、結果地物の下へ移る下位領域（{@link MergeLaterPlan.adoptions}）。 */
export interface MergeAdoption {
  /** 結合で消える地物。 */
  readonly fromId: FeatureId;
  /** `fromId` が結合で居なくなる区間。 */
  readonly during: TimeInterval;
  /** `during` のどこかで `fromId` を上位領域に指す記録を持つ地物（記録の並び）。 */
  readonly childIds: readonly FeatureId[];
}

/**
 * `featureId` が、`at` より後にできた `parentId` の直轄領か（`at` には `parentId` を指しておらず、`parentId` を指す記録が
 * どれも直轄領の印を持つ）。結合で消える地物と一緒に無くすので、結果地物の下へは移さない（B345）。直轄領を分割・穴あけ
 * してできた片は印を持たないので、ふつうの下位領域として結果地物の下へ移る。
 */
export function isLaterDirectDomainOf(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  parentId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): boolean {
  const entries = histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
  const atMerge = recordInSeriesAt({ entries }, featureId, at, calendar)?.feature;
  if (atMerge?.parentId === parentId) return false;
  let pointed = false;
  for (const entry of entries) {
    const self = entry.anchor.snapshot.features.find((f) => f.id === featureId);
    if (self?.parentId !== parentId) continue;
    if (!isDirectDomainLeaf(self)) return false;
    pointed = true;
  }
  return pointed;
}

/**
 * `at` に `targetIds` を結合し、結果地物を `gainingId`（結果地物を下位領域に得る既にある地物。新しく作る上位領域
 * なら、その置き場。無ければ最上位）の下に置くときの、後の年の錨の計画（先頭の注記）。`endingIds` は結合で消える
 * 結ぶ対象（`mergeEndingTargets`）。`histories` は **確定の前の記録**。確定（`applyMergeProposal`）と、結合の
 * ダイアログの予告が同じ 1 本を通る。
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
          // 置き場が上位領域が終わった後の年の直轄領でも、結果地物はその直轄領が戻る年から最上位で続く。
          { acrossDestinationReturn: true, ...(carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence }) },
        );
  const adoptions: MergeAdoption[] = fates.map((fate) => ({
    fromId: fate.featureId,
    during: fate.gone,
    childIds: directChildrenWithin(histories, fate.featureId, [fate.gone], calendar).filter(
      (id) => !ending.has(id) && !isLaterDirectDomainOf(histories, id, fate.featureId, at, calendar),
    ),
  }));
  const leaving = new Map<FeatureId, readonly TimeInterval[]>();
  for (const fate of fates) leaving.set(fate.featureId, [fate.gone]);
  for (const plan of carryPlans) leaving.set(plan.targetId, plan.window);
  return { fates, carryPlans, adoptions, leaving };
}
