// 合体（結合）の結果地物が存在する期間。確定と、結合のダイアログの予告が、確定の前の記録から
// 求める。

import { livePresence } from '../affiliation/interval-edit';
import { insideAny, type TimeInterval } from '../affiliation/series-intervals';
import { dissolvedStayAt } from '../affiliation/dissolved-direct-domain';
import {
  absenceCrossingsOf,
  CARRY_ACROSS_ABSENCE,
  type AbsenceCrossing,
  type CarryAcrossAbsence,
} from '../affiliation/parent-carry';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

/** {@link mergeRunAt} の期間と、その先。 */
export interface MergeRun extends TimeInterval {
  /**
   * 主体の記録を結果地物に入れる終わり。この年から後の記録は、元の地物のまま残す。
   * `end` は存在しなくなる年、こちらはまた現れる年で、形の無い期間で止めたときだけ違う。
   */
  readonly goneUntil: TimePoint | null;
}

/**
 * 主体 `featureId` の {@link mergeRunAt} の中で、記録は続いているが形の無い期間（古い順）。
 * ここを越えて結果地物に含めるかを、ダイアログで選ぶ。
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
 * 地物 `featureId` が、`at` から途切れずに存在する期間。終わりが null なら、終わらない。
 * `at` に存在しなければ undefined。終わりが書かれているか、地物の載っていない歴史の錨があれば、
 * そこで止まる。上位領域が終わった後の直轄領は、また直轄領に戻る年で止める。
 *
 * `at` に効いている歴史の錨の終わりだけを見てはいけない。終わりは最後の歴史の錨にだけ
 * 書かれるので、`at` より後に歴史の錨があると見落とす。
 *
 * 記録は続いているが形の無い期間は越える。`carryAcrossAbsence` が「止める」なら、
 * 最初のその期間で止める。
 *
 * 主体が存在しなくなる期間・結果地物が形を引き継ぐ範囲・結果地物の終わりは、全部これで求める。
 * 別々に求めると、戻った主体と結果地物が同じ土地に重なる。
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
 * 結果地物の終わり。主体 `targetIds` の {@link mergeRunAt} の終わりのうち最も遅いもの。
 * 1 つでも終わらなければ null。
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

/** 合体した年からの続きが終わった後、また元の地物として現れる主体と、その最初の年。 */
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
