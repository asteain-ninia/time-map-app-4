// 結合（合体）で消える地物の **後の年の錨** を、どの年まで居なくするか（B218。所有者の答え 2026-11-23・2026-12-10）。
//
// **何が壊れていたか。** 結合の確定は、結合した年の錨だけから結合で消える地物（結合の主体）を外していた。消える
// 地物に後の年の錨があると、その年から地物が下位領域と一緒にまた現れ、結果地物も同じ下位領域を持ったままに
// なった（開き直すとデータ整合性チェックが上位領域と下位領域の食い違いを言う）。郡どうしなら、後の年に結果地物と
// 重なった。
//
// **規則**: 結合のダイアログで、消える地物自身の後の年の錨を一覧で見せ、まとめて選んでもらう。
//   - (ア) 結合した年で終わらせる（{@link MERGE_LATER_ANCHORS}.EndAtMerge）: 結合した年から、途切れずに続く記録の
//     終わりまで居なくなる（「この年に終わったことにする」の `endRunAt` と同じ範囲。時間的飛び地を挟んで後に戻る
//     錨は残す）。
//   - (イ) 後の年の錨の年から、同じ地物として再び現れる（{@link MERGE_LATER_ANCHORS}.Reappear）: 結合した年から
//     最初の後の年の錨の手前まで居なくなり（時間的飛び地）、その錨の年から記録どおりに戻る。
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
//   - 消える地物が後に戻る年（時間的飛び地の後・(イ) の再び現れる年）は、記録のとおり消える地物の下に戻る。
// 書き換えないもの: 結合で消える地物自身の記録（再び現れた結合の主体が、別の結合の主体を上位領域に指す年。その年は
// 読む側で最上位と読む）と、結合した年より後にできた直轄領（消える地物と一緒に無くす。B345）。
// 混在の結合で結果地物の下位領域として続く末端の結ぶ対象は、所属変更の引き継ぎと同じ決まりで、後の年の錨の上位領域も
// 結果地物に変える（`affiliation/parent-carry.ts`）。{@link planMergeLater} がまとめて数える。
//
// **後の年の錨** は、中身の変わる記録だけ（`affiliation/interval-edit.ts` の `recordChangeFlags`）。アプリがほかの操作の
// 帳簿のために割った錨（中身が前の錨と同じ）は数えない（B246）。数えると、(イ) で誰も書いていない年に地物が戻る。
// 地物の載っていない錨（形を無くした年の中身の無い錨）も数えない（B287）。数えると、(イ) で何も現れない年を言う。
// 帳簿の錨は (ア) でも (イ) でも、居なくなる区間の中にあれば一緒に消える。
//
// ダイアログの一覧・予告と確定は、同じ {@link planMergeLater} を確定の前の記録に当てて数える（教訓 5.26 / 5.29）。
// 純粋。

import { resolveAt } from '../anchor-series';
import {
  continuousRunOf,
  directChildrenWithin,
  effectiveEnd,
  featurePresence,
  recordChangeFlags,
  subtractIntervals,
  type TimeInterval,
} from '../affiliation/interval-edit';
import { CARRY_DESTINATION, planParentCarry, type ParentCarryPlan } from '../affiliation/parent-carry';
import { isDirectDomainLeaf } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';

import { MERGE_LATER_ANCHORS, type MergeLaterAnchors } from './decision';

/** 結合で消える地物 1 件の行く末。 */
export interface MergeTargetFate {
  readonly featureId: FeatureId;
  /** 後の年の錨の始まり（結合した年より後、途切れずに続く記録の中にあるもの。古い順）。ダイアログが一覧に出す。 */
  readonly laterAnchorStarts: readonly TimePoint[];
  /** 結合で居なくなる区間（結合した年から）。 */
  readonly gone: TimeInterval;
  /** 再び現れる年（(イ) で後の年の錨があるとき、その最初の年）。無ければ null。 */
  readonly reappearsAt: TimePoint | null;
}

/**
 * `at` に結合すると消える地物 `endingIds`（`mergeEndingTargets`）の行く末（先頭の注記の規則）。`histories` は
 * **確定の前の記録**。`at` に居ない地物は返さない。
 */
export function planMergeTargetFates(
  histories: readonly FeatureHistory[],
  endingIds: readonly FeatureId[],
  at: TimePoint,
  laterAnchors: MergeLaterAnchors,
  calendar: Calendar,
): readonly MergeTargetFate[] {
  return endingIds.flatMap((featureId): MergeTargetFate[] => {
    const entries = histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
    const resolved = resolveAt({ entries }, at, calendar);
    if (resolved.kind !== 'present') return [];
    const index = entries.indexOf(resolved.entry);
    if (!resolved.entry.anchor.snapshot.features.some((f) => f.id === featureId)) return [];
    const { last } = continuousRunOf(entries, index, calendar);
    const changes = recordChangeFlags(entries, featureId, histories, calendar);
    const laterAnchorStarts: TimePoint[] = [];
    for (let i = index + 1; i <= last; i += 1) {
      if (changes[i] === true) laterAnchorStarts.push(entries[i]!.start);
    }
    const runEnd = effectiveEnd(entries, last, calendar);
    const reappearsAt =
      laterAnchors === MERGE_LATER_ANCHORS.Reappear ? (laterAnchorStarts[0] ?? null) : null;
    return [{ featureId, laterAnchorStarts, gone: { start: at, end: reappearsAt ?? runEnd }, reappearsAt }];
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
  /** 結ぶ対象ごとの、元の上位領域の下に居なくなる区間（`planMergeEmptiedParents` に渡す）。 */
  readonly leaving: ReadonlyMap<FeatureId, readonly TimeInterval[]>;
  /** 結合で消える地物ごとの、結合の後も居る区間（時間的飛び地を挟んで戻る錨・再び現れる錨）。 */
  readonly returning: ReadonlyMap<FeatureId, readonly TimeInterval[]>;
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
function isLaterDirectDomainOf(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  parentId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): boolean {
  const entries = histories.find((h) => h.featureId === featureId)?.series.entries ?? [];
  const resolved = resolveAt({ entries }, at, calendar);
  const atMerge = resolved.kind === 'present' ? resolved.entry.anchor.snapshot.features.find((f) => f.id === featureId) : undefined;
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
  laterAnchors: MergeLaterAnchors,
  calendar: Calendar,
): MergeLaterPlan {
  const fates = planMergeTargetFates(histories, endingIds, at, laterAnchors, calendar);
  const ending = new Set<FeatureId>(endingIds);
  const survivors = [...new Set(targetIds)].filter((id) => !ending.has(id));
  const returning = new Map<FeatureId, readonly TimeInterval[]>();
  for (const fate of fates) {
    returning.set(
      fate.featureId,
      subtractIntervals(featurePresence(histories, fate.featureId, calendar), [fate.gone], calendar),
    );
  }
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
  return { fates, carryPlans, adoptions, leaving, returning };
}
