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
// どちらでも、消える地物の下位領域（と、混在の結合で結果地物の下位領域として続く末端の結ぶ対象）は、所属変更の
// 引き継ぎと同じ決まりで、後の年の錨の上位領域も結果地物に変える（`affiliation/parent-carry.ts`。消える地物が
// この確定の後も居る年に始まる錨では止める）。{@link planMergeLater} がまとめて数える。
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
  effectiveEnd,
  featurePresence,
  intersectIntervals,
  mergeIntervals,
  recordChangeFlags,
  subtractIntervals,
  type TimeInterval,
} from '../affiliation/interval-edit';
import { CARRY_DESTINATION, planParentCarry, type ParentCarryPlan } from '../affiliation/parent-carry';
import { materializeOwnSeries } from '../affiliation/materialize';
import { FEATURE_KIND } from '../feature';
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
  const materialized = materializeOwnSeries(histories, endingIds, calendar).histories;
  return endingIds.flatMap((featureId): MergeTargetFate[] => {
    const entries = materialized.find((h) => h.featureId === featureId)?.series.entries ?? [];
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
   * 結果地物の下へ移る地物（`at` に消える地物の下位領域だったものと、結合の後も続く結ぶ対象）の、後の年の錨への
   * 引き継ぎ（所属変更と同じ `planParentCarry`）。
   */
  readonly carryPlans: readonly ParentCarryPlan[];
  /** 結ぶ対象ごとの、元の上位領域の下に居なくなる区間（`planMergeEmptiedParents` に渡す）。 */
  readonly leaving: ReadonlyMap<FeatureId, readonly TimeInterval[]>;
  /** 結合で消える地物ごとの、結合の後も居る区間（時間的飛び地を挟んで戻る錨・再び現れる錨）。 */
  readonly returning: ReadonlyMap<FeatureId, readonly TimeInterval[]>;
  /**
   * 再び現れる消える地物の下へ戻る下位領域（(イ)）。下位領域ごとに、元の上位領域と、その上位領域の錨が下位領域を
   * 子の並びに載せている区間（結合の後も消える地物が居る年に限る）。確定は、この区間で結果地物を指す記録を、元の
   * 上位領域へ戻す（下位領域が自分の錨を持たず、結合した年の記録がその年をまたいで続く形のため）。
   */
  readonly returningChildren: readonly {
    readonly childId: FeatureId;
    readonly parentId: FeatureId;
    readonly during: readonly TimeInterval[];
  }[];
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
  // `at` に消える地物の下位領域だったもの（自分の系列でも、居候でも。並びは記録の並び）。
  const children: FeatureId[] = [];
  const seen = new Set<FeatureId>(targetIds);
  for (const h of histories) {
    const r = resolveAt(h.series, at, calendar);
    if (r.kind !== 'present') continue;
    for (const f of r.entry.anchor.snapshot.features) {
      if (f.parentId === undefined || !ending.has(f.parentId) || seen.has(f.id)) continue;
      seen.add(f.id);
      children.push(f.id);
    }
  }
  const returning = new Map<FeatureId, readonly TimeInterval[]>();
  for (const fate of fates) {
    returning.set(
      fate.featureId,
      subtractIntervals(featurePresence(histories, fate.featureId, calendar), [fate.gone], calendar),
    );
  }
  const moved = [...survivors, ...children];
  const carryPlans =
    moved.length === 0
      ? []
      : planParentCarry(
          histories,
          moved,
          gainingId === undefined
            ? { kind: CARRY_DESTINATION.Created }
            : { kind: CARRY_DESTINATION.Created, underId: gainingId },
          at,
          calendar,
          returning,
        );
  const leaving = new Map<FeatureId, readonly TimeInterval[]>();
  for (const fate of fates) leaving.set(fate.featureId, [fate.gone]);
  for (const plan of carryPlans) {
    if (survivors.includes(plan.targetId)) leaving.set(plan.targetId, plan.window);
  }
  // (イ) で再び現れる地物の錨が、下位領域を子の並びに載せている区間（その地物の記録に書かれた子の並びのとおり）。
  const returningChildren: { childId: FeatureId; parentId: FeatureId; during: TimeInterval[] }[] = [];
  const reappearing = fates.filter((f) => f.reappearsAt !== null);
  if (reappearing.length > 0) {
    const materialized = materializeOwnSeries(
      histories,
      reappearing.map((f) => f.featureId),
      calendar,
    ).histories;
    for (const fate of reappearing) {
      const back = returning.get(fate.featureId) ?? [];
      const entries = materialized.find((h) => h.featureId === fate.featureId)?.series.entries ?? [];
      const during = new Map<FeatureId, TimeInterval[]>();
      entries.forEach((entry, i) => {
        const self = entry.anchor.snapshot.features.find((f) => f.id === fate.featureId);
        if (self?.kind !== FEATURE_KIND.Aggregate) return;
        const record = intersectIntervals([{ start: entry.start, end: effectiveEnd(entries, i, calendar) }], back, calendar);
        if (record.length === 0) return;
        for (const childId of self.childIds) {
          if (!children.includes(childId)) continue;
          const list = during.get(childId) ?? [];
          list.push(...record);
          during.set(childId, list);
        }
      });
      for (const [childId, list] of during) {
        returningChildren.push({ childId, parentId: fate.featureId, during: [...mergeIntervals(list, calendar)] });
      }
    }
  }
  return { fates, carryPlans, leaving, returning, returningChildren };
}
