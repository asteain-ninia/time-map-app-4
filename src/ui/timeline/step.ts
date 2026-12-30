// 年・月・日の送りの計算。暦の計算は domain/time を使う。

import { daysInMonth, monthsPerYear, type Calendar } from '../../domain/time/calendar';
import {
  denormalize,
  normalize,
  type Normalized,
} from '../../domain/time/normalized';
import {
  complete,
  timePointYear,
  timePointYearMonth,
  timePointYearMonthDay,
  type CompleteTimePoint,
  type TimeGranularity,
  type TimePoint,
} from '../../domain/time/time-point';

/** 送りの単位。 */
export const STEP_UNIT = {
  Year: 'year',
  Month: 'month',
  Day: 'day',
} as const;

export type StepUnit = (typeof STEP_UNIT)[keyof typeof STEP_UNIT];

/** 送りの向き。 */
export type StepDirection = 1 | -1;

// 粒度の順。年だけの時点を年単位で動かしたら、結果も年だけにする。そうしないと、進めて戻したときに
// 「0年」が「0年1月1日」になる。
const GRANULARITY_ORDER: Record<TimeGranularity, number> = {
  year: 0,
  yearMonth: 1,
  yearMonthDay: 2,
};

/** 送りの単位に当たる細かさ。 */
const STEP_UNIT_GRANULARITY: Record<StepUnit, TimeGranularity> = {
  year: 'year',
  month: 'yearMonth',
  day: 'yearMonthDay',
};

/** 細かいほうを返す。 */
function maxGranularity(a: TimeGranularity, b: TimeGranularity): TimeGranularity {
  return GRANULARITY_ORDER[a] >= GRANULARITY_ORDER[b] ? a : b;
}

/** 決まった細かさまでの年月日だけを残す。 */
function atGranularity(c: CompleteTimePoint, granularity: TimeGranularity): TimePoint {
  switch (granularity) {
    case 'year':
      return timePointYear(c.year);
    case 'yearMonth':
      return timePointYearMonth(c.year, c.month);
    case 'yearMonthDay':
      return timePointYearMonthDay(c.year, c.month, c.day);
  }
}

/**
 * `amount` 分動かす。無い月日は 1月1日とみなして計算し、結果には、元の時点か単位の粒度までを残す。
 * 月と年の移動で日が余ったら、その月の末日にする。
 */
export function stepTimePoint(
  point: TimePoint,
  unit: StepUnit,
  direction: StepDirection,
  calendar: Calendar,
  amount = 1,
): TimePoint {
  if (amount === 0) return point;
  const distance = direction * amount;
  const c: CompleteTimePoint = complete(point);
  const resultGranularity = maxGranularity(
    point.granularity,
    STEP_UNIT_GRANULARITY[unit],
  );

  if (unit === STEP_UNIT.Day) {
    const n = normalize(timePointYearMonthDay(c.year, c.month, c.day), calendar);
    const next = ((n as number) + distance) as Normalized;
    const d = denormalize(next, calendar);
    return atGranularity(d, resultGranularity);
  }

  if (unit === STEP_UNIT.Month) {
    const months = monthsPerYear(calendar);
    // 0 から数える。
    const idx = c.month - 1 + distance;
    const yearShift = Math.floor(idx / months);
    const newMonth = ((idx % months) + months) % months + 1;
    const newYear = c.year + yearShift;
    const maxDay = daysInMonth(calendar, newYear, newMonth);
    const newDay = c.day > maxDay ? maxDay : c.day;
    return atGranularity({ year: newYear, month: newMonth, day: newDay }, resultGranularity);
  }

  const newYear = c.year + distance;
  const maxDay = daysInMonth(calendar, newYear, c.month);
  const newDay = c.day > maxDay ? maxDay : c.day;
  return atGranularity({ year: newYear, month: c.month, day: newDay }, resultGranularity);
}
