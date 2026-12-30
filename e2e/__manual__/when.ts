// 見本の操作と検査で使う時点。年だけの場合は数のまま書き、月までの場合は `timePointYearMonth`、月日のある場合は
// `timePointYearMonthDay` で書く。

import { timePointYear, type TimePoint } from '../../src/domain/time/time-point';
import { RAIL_STRINGS } from '../../src/ui/timeline/rail-strings';
import { formatTimePoint } from '../../src/ui/timeline/time-display';

export type When = number | TimePoint;

export function toTimePoint(at: When): TimePoint {
  return typeof at === 'number' ? timePointYear(at) : at;
}

/** 時間軸の現在の読み（`timeline-current`）と同じ書き方（「1889年」「1889年11月2日」「紀元前312年」）。 */
export function whenText(at: When): string {
  return formatTimePoint(toTimePoint(at));
}

/** 直接ジャンプで埋める月と日の欄（［欄の名前, ［未指定］の名前, 値］）。 */
export function jumpDateFields(at: Exclude<TimePoint, { granularity: 'year' }>): readonly (readonly [string, string, number])[] {
  const title = RAIL_STRINGS.jumpFieldTitle;
  const month = [RAIL_STRINGS.jumpFieldMonthLabel(title), RAIL_STRINGS.jumpFieldMonthUnsetLabel(title), at.month] as const;
  if (at.granularity === 'yearMonth') return [month];
  return [month, [RAIL_STRINGS.jumpFieldDayLabel(title), RAIL_STRINGS.jumpFieldDayUnsetLabel(title), at.day]];
}
