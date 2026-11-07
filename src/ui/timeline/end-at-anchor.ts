// UI layer (U21 / 時刻レール): 錨の右クリック「○年に終わったことにする」（B66）の **時点** と
// **可否**。
//
// **終わらせる時点は錨の開始そのもの（月日まで）**。年に丸めてはいけない ―― 月日つきの錨
// （例「1200年6月1日」）を 1200 年 1 月 1 日に丸めると、確定の `planEnding` がその時点で
// 効いている錨を引き直すので、**選んだ錨とは別の、前の存続の区間**を終わらせてしまう
// （GPT の審査で見つかった。「1100年〜1200年2月1日」と「1200年6月1日〜」の地物で、後者の
// 最初の錨を右クリックすると、前の区間が終わり、6 月の錨は残った）。
//
// 可否も同じ時点で、確定と同じ `planEnding` を空打ちして読む（判定の写しを作らない＝教訓 5.44）。

import { planEnding } from '../../domain/affiliation/interval-edit';
import type { AnchorEntry } from '../../domain/anchor-series';
import type { FeatureHistory } from '../../domain/persistence/index';
import type { FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';

/** その錨で終わらせる時点（錨の開始。月日があれば月日まで）。 */
export function endAtAnchorTime(entry: AnchorEntry): TimePoint {
  return entry.start;
}

/**
 * その錨の時点で終わらせると、既存の「終わったことにする」が断るか（何も残らない＝その時点に
 * 現れたばかりの錨、など）。自分の系列を持たない地物の断りは呼び出し側が先に見る。
 */
export function endAtAnchorRefused(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  entry: AnchorEntry,
  calendar: Calendar,
): boolean {
  return planEnding(histories, featureId, endAtAnchorTime(entry), calendar) === null;
}
