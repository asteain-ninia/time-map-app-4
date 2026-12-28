// 見本の操作と検査で使う歴上点。年だけの所は数のまま書き、月までの所は `timePointYearMonth`、月日のある所は `timePointYearMonthDay` で書く。

import { timePointYear, type TimePoint } from '../../src/domain/time/time-point';
import { formatTimePoint } from '../../src/ui/timeline/time-display';

export type When = number | TimePoint;

export function toTimePoint(at: When): TimePoint {
  return typeof at === 'number' ? timePointYear(at) : at;
}

/** 時間軸の現在の読み（`timeline-current`）と同じ書き方（「1889年」「1889年11月2日」「紀元前312年」）。 */
export function whenText(at: When): string {
  return formatTimePoint(toTimePoint(at));
}
