// 合体（結合）の結果地物が居る期間。確定（`editing/apply-merge-proposal.ts` の `applyMergeProposal`）が、末端地物どうしの合体で
// 結果地物の終わりを書くのと（集約地物の結果地物の終わりは、同じ区間から `later-anchors.ts` の `mergeAggregateResultEndAt` が数える）、
// 結ぶのダイアログの予告（`ui/shell/parent-absence-notice.ts`）が、確定の前の記録に当てて数える（教訓 5.26）。純粋。

import { livePresence } from '../affiliation/interval-edit';
import {
  insideAny,
  intersectIntervals,
  mergeIntervals,
  type TimeInterval,
} from '../affiliation/series-intervals';
import { dissolvedStayAt } from '../affiliation/dissolved-direct-domain';
import {
  absenceCrossingsOf,
  CARRY_ACROSS_ABSENCE,
  type AbsenceCrossing,
  type CarryAcrossAbsence,
} from '../affiliation/parent-carry';
import { countedAsChildIntervals, existenceIndexOf, existenceIntervals, type ExistenceIndex } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

/** {@link mergeRunAt} の区間と、その先。 */
export interface MergeRun extends TimeInterval {
  /**
   * 主体の記録を結果地物へ入れる終わり（この年から先の記録は、元の地物のまま残す）。形だけ無い期間で止めたときだけ `end` と
   * 違い、`end` は存在しなくなる年、こちらは再び現れる年。
   */
  readonly goneUntil: TimePoint | null;
}

/**
 * 主体 `featureId` の {@link mergeRunAt} の中にある、記録が続いたまま形だけ無い期間（下位領域が居ない間の国など。古い順）。
 * ここを越えて結果地物に入れるかどうかを、結合のダイアログで選ぶ（B389）。
 */
export function mergeRunAbsences(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): readonly AbsenceCrossing[] {
  const run = mergeRunAt(histories, featureId, at, calendar);
  if (run === undefined) return [];
  return absenceCrossingsOf(existenceIntervals(existenceIndexOf(histories, calendar), featureId), at, run.end, calendar);
}

/**
 * **地物 `featureId` が `at` から途切れずに居続ける区間**（合体した年からの続き。終わりの null は終わり無し。`at` に居なければ
 * undefined）。自分の歴史に書かれた記録も、上位領域の歴史の錨の中に書かれた記録も数える。上位領域が終わった後の年の直轄領は、
 * また直轄領の記録で存在する年で止める（`affiliation/dissolved-direct-domain.ts`）。明示の終わりでも、
 * 中身の無い歴史の錨（形を無くした年）でも、そこで止まる（B504）。`at` に効いている錨の書かれた終わりだけを見ると、次の 2 つの
 * 形で取りこぼす。
 * - 地物が `at` より後に錨を持つ（形を変えた年など）。「この年で終了する」は終わりを最後の錨に
 *   しか書かないので、`at` の錨の書かれた終わりは null のまま。
 * - 地物が上位領域の歴史の錨の中に書かれていて、上位領域の次の錨に載らないことで終わる。
 * 一度終わって後の年にまた現れる地物は、`at` を含む区間の終わりで止め、後の年の記録には付いて行かない。
 *
 * 結合の主体の居なくなる区間（`later-anchors.ts`）・結果地物が主体の形を引き継ぐ範囲（`result-series.ts`）・結果地物の終わり
 * （{@link mergeResultEndAt}）は、全部この 1 本から取る。別々に数えると、戻る主体と結果地物が同じ土地に重なる。
 *
 * 記録が続いたまま形だけ無い期間は越える。`carryAcrossAbsence` が「止める」なら、その最初の期間で止め、終了年を書いて途切れを
 * 作った記録と同じに読む（B389。所有者の答え 2026-12-27）。
 */
export function mergeRunAt(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): MergeRun | undefined {
  if (carryAcrossAbsence === CARRY_ACROSS_ABSENCE.Stop) {
    const [first] = mergeRunAbsences(histories, featureId, at, calendar);
    if (first !== undefined) return { start: at, end: first.absentFrom, goneUntil: first.reappearsAt };
  }
  const within = livePresence(histories, featureId, calendar).find((iv) => insideAny(at, [iv], calendar));
  if (within === undefined) return undefined;
  const stopsAt = dissolvedStayAt(histories, featureId, at, calendar)?.stopsAt ?? null;
  const end = stopsAt !== null && insideAny(stopsAt, [within], calendar) ? stopsAt : within.end;
  return { start: at, end, goneUntil: end };
}

/**
 * 合体の結果地物の終わり: 結合の主体 `targetIds` の {@link mergeRunAt} の終わりのうち **最も遅い** もの（どれか 1 つでも終わりが
 * 無ければ null。B77。所有者の答え 2026-12-10「対象のうち最も遅い終わりを写す」）。
 */
export function mergeResultEndAt(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): TimePoint | null {
  let latest: TimePoint | null = null;
  for (const id of targetIds) {
    const end = mergeRunAt(histories, id, at, calendar, carryAcrossAbsence)?.end ?? null;
    if (end === null) return null;
    if (latest === null || compare(end, latest, calendar) > 0) latest = end;
  }
  return latest;
}

/**
 * `at` に `targetIds` を結んでできる結果地物が居る区間: 結合の主体のどれかが、その {@link mergeRunAt} の中で
 * 存在する間（集約地物を結んだ結果地物は、下位領域が居ない間は存在しない）。`index` は `histories` の索引。
 */
export function mergeResultWindow(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
  index: ExistenceIndex,
  carryAcrossAbsence?: CarryAcrossAbsence,
): readonly TimeInterval[] {
  return mergeIntervals(
    targetIds.flatMap((id) => {
      const run = mergeRunAt(histories, id, at, calendar, carryAcrossAbsence);
      return run === undefined ? [] : intersectIntervals(countedAsChildIntervals(index, id), [run], calendar);
    }),
    calendar,
  );
}

/** 主体のうち、合体した年からの続きが終わった後に、また元の地物として現れるものと、その最初の年。 */
export function mergeTargetReturns(
  histories: readonly FeatureHistory[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): readonly { readonly featureId: FeatureId; readonly at: TimePoint }[] {
  return targetIds.flatMap((featureId) => {
    const end = mergeRunAt(histories, featureId, at, calendar, carryAcrossAbsence)?.goneUntil ?? null;
    if (end === null) return [];
    const back = livePresence(histories, featureId, calendar).find((iv) => iv.end === null || compare(end, iv.end, calendar) < 0);
    return back === undefined ? [] : [{ featureId, at: compare(back.start, end, calendar) > 0 ? back.start : end }];
  });
}
