// 暦。時刻の計算はすべて暦を引数で受け取る。いまはグレゴリオ暦だけがある。

export type CalendarId = 'gregorian';

/**
 * 暦の決まり。各月の日数と、うるう年。0 年があるとみなし、それより古い年は負の数で表す（天文学の
 * 数え方）。紀元前の書き方に直すのは表示の側で行う。
 */
export interface Calendar {
  readonly id: CalendarId;
  /** 平年の各月の日数。長さが 1 年の月の数になる。 */
  readonly commonMonthDays: readonly number[];
  /** {@link year} がこの暦でうるう年なら true を返す。 */
  readonly isLeapYear: (year: number) => boolean;
  /** うるう年に追加される日数と、それが属する 1 始まりの月番号。 */
  readonly leapMonthIndex: number; // うるう年に 1 日増える 1 始まりの月番号。
}

function gregorianIsLeapYear(year: number): boolean {
  // 負の年でも、余りが 0 になるかだけを見るので、同じ式でよい。
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

const GREGORIAN: Calendar = {
  id: 'gregorian',
  commonMonthDays: [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31],
  isLeapYear: gregorianIsLeapYear,
  leapMonthIndex: 2, // 2 月に 29 日が追加される。
};

const CALENDARS: Readonly<Record<CalendarId, Calendar>> = {
  gregorian: GREGORIAN,
};

/** 暦を返す。 */
export function getCalendar(id: CalendarId): Calendar {
  return CALENDARS[id];
}

/** 指定された暦における 1 年の月数を返す。 */
export function monthsPerYear(calendar: Calendar): number {
  return calendar.commonMonthDays.length;
}

/** その年のその月の日数。`month` は 1 から始まり、範囲は {@link validate} が先に確かめる。 */
export function daysInMonth(calendar: Calendar, year: number, month: number): number {
  const base = calendar.commonMonthDays[month - 1];
  if (base === undefined) {
    throw new RangeError(`month ${month} is out of range for calendar ${calendar.id}`);
  }
  if (month === calendar.leapMonthIndex && calendar.isLeapYear(year)) {
    return base + 1;
  }
  return base;
}

/** 指定された年の日数を、うるう年を考慮して返す。 */
export function daysInYear(calendar: Calendar, year: number): number {
  const common = calendar.commonMonthDays.reduce((sum, d) => sum + d, 0);
  return calendar.isLeapYear(year) ? common + 1 : common;
}
