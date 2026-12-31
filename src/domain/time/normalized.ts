// 時刻を、0 年 1 月 1 日からの日数（整数）に直して計算する。比較・期間・包含はすべてこの整数で
// 行うので、誤差が出ない。

import {
  daysInMonth,
  daysInYear,
  monthsPerYear,
  type Calendar,
} from './calendar';
import {
  complete,
  type CompleteTimePoint,
  type TimePoint,
  type TimeValue,
} from './time-point';

declare const normalizedBrand: unique symbol;

/** 0 年 1 月 1 日からの日数。 */
export type Normalized = number & { readonly [normalizedBrand]: 'Normalized' };

/** 3 値の順序比較の結果。 */
export type Ordering = -1 | 0 | 1;

function floorDiv(a: number, b: number): number {
  return Math.floor(a / b);
}

/** k >= 0 のとき、閉区間 [0, k] に含まれるグレゴリオ暦のうるう年の個数を返す。 */
function gregorianLeapsThrough(k: number): number {
  // 0..k のうち、4 で割り切れる年の数から 100 の倍数を引き、400 の倍数を足す。
  return floorDiv(k, 4) - floorDiv(k, 100) + floorDiv(k, 400) + 1;
}

/** 0 年から `year` 年の前までの、うるう年の数。`year` が負なら、負の数で返す。 */
function gregorianLeapsToYearStart(year: number): number {
  if (year > 0) return gregorianLeapsThrough(year - 1);
  if (year === 0) return 0;
  // `k` が負でも、`gregorianLeapsThrough` の差は正しい。
  return -(gregorianLeapsThrough(-1) - gregorianLeapsThrough(year - 1));
}

/**
 * 0 年 1 月 1 日から `year` 年 1 月 1 日までの日数。グレゴリオ暦は式で求め、ほかの暦では
 * 1 年ずつ数える。
 */
function daysToYearStart(calendar: Calendar, year: number): number {
  if (year === 0) return 0;
  if (calendar.id === 'gregorian') {
    const commonLen = calendar.commonMonthDays.reduce((sum, d) => sum + d, 0);
    return commonLen * year + gregorianLeapsToYearStart(year);
  }
  // 代わりの処理: 独自暦向けに各年の日数を順に合計する（O(|year|)）。
  let days = 0;
  if (year > 0) {
    for (let y = 0; y < year; y++) {
      days += daysInYear(calendar, y);
    }
  } else {
    // 負の年の場合は、`year` から 0 の手前までの各年の日数を引く。
    for (let y = -1; y >= year; y--) {
      days -= daysInYear(calendar, y);
    }
  }
  return days;
}

/** 時刻を日数に直す。月日が無ければ 1 月 1 日とする。正しい時刻だけを渡す（`validate`）。 */
export function normalize(point: TimeValue, calendar: Calendar): Normalized {
  const c: CompleteTimePoint = complete(point);
  let days = daysToYearStart(calendar, c.year);
  // 対象の月より前の各月の日数を加算する。
  for (let m = 1; m < c.month; m++) {
    days += daysInMonth(calendar, c.year, m);
  }
  // 日は 1 始まりであるため、1 日では 0 を加算する。
  days += c.day - 1;
  return days as Normalized;
}

/** 日数を年月日に直す。元の時刻に月日が無かったことは分からなくなる。 */
export function denormalize(value: Normalized, calendar: Calendar): CompleteTimePoint {
  let remaining = value as number;
  // 基準時点からの年を順にたどって該当する年を特定する。
  let year = 0;
  if (remaining >= 0) {
    for (;;) {
      const len = daysInYear(calendar, year);
      if (remaining < len) break;
      remaining -= len;
      year++;
    }
  } else {
    do {
      year--;
      remaining += daysInYear(calendar, year);
    } while (remaining < 0);
  }
  // ここからは、`year` 年の中の 0 から始まる日数。
  const months = monthsPerYear(calendar);
  let month = 1;
  while (month <= months) {
    const len = daysInMonth(calendar, year, month);
    if (remaining < len) break;
    remaining -= len;
    month++;
  }
  const day = remaining + 1;
  return { year, month, day };
}

/** 2 つの正規化値の整数の差（日数）: b - a。 */
function diff(a: Normalized, b: Normalized): number {
  return (b as number) - (a as number);
}

/** 2 つの日数を比べる。`a` が古ければ −1、同じなら 0、新しければ 1。 */
export function compareNormalized(a: Normalized, b: Normalized): Ordering {
  const d = diff(a, b);
  if (d > 0) return -1;
  if (d < 0) return 1;
  return 0;
}

/** 2 つの時刻を比べる。 */
export function compare(a: TimeValue, b: TimeValue, calendar: Calendar): Ordering {
  // 年だけの時刻どうしは、日数に直さなくても順が決まる。確定の計算では、ほとんどがこの形である。
  if (a.granularity === 'year' && b.granularity === 'year') return a.year < b.year ? -1 : a.year > b.year ? 1 : 0;
  return compareNormalized(normalize(a, calendar), normalize(b, calendar));
}

/** `from` から `to` までの日数。`to` が古ければ負になる。 */
export function durationNormalized(from: Normalized, to: Normalized): number {
  return diff(from, to);
}

/** 暦のもとで 2 つの TimePoint 間の日数を返す（to - from）。 */
export function duration(from: TimeValue, to: TimeValue, calendar: Calendar): number {
  return durationNormalized(normalize(from, calendar), normalize(to, calendar));
}

/** `point` が、始まりを含み終わりを含まない区間に入るか。終わりの null は、終了なし。 */
export function isWithinNormalized(
  point: Normalized,
  startInclusive: Normalized,
  endExclusive: Normalized | null,
): boolean {
  if (compareNormalized(point, startInclusive) < 0) return false;
  if (endExclusive === null) return true;
  return compareNormalized(point, endExclusive) < 0;
}

/** 時刻が区間に入るか。`endExclusive` の null は、終了なし。 */
export function isWithin(
  point: TimeValue,
  startInclusive: TimeValue,
  endExclusive: TimeValue | null,
  calendar: Calendar,
): boolean {
  return isWithinNormalized(
    normalize(point, calendar),
    normalize(startInclusive, calendar),
    endExclusive === null ? null : normalize(endExclusive, calendar),
  );
}

/**
 * 時刻が `intervals`（終わりは含まない。null は終了なし）のどれかに入るかを判定する関数を返す。
 * 区間を 1 度だけ日数に直すので、多くの時刻を調べるときに使う。
 */
export function intervalsTest(
  intervals: readonly { readonly start: TimePoint; readonly end: TimePoint | null }[],
  calendar: Calendar,
): (point: TimePoint) => boolean {
  const spans = intervals.map(({ start, end }) => ({
    start: normalize(start, calendar),
    end: end === null ? null : normalize(end, calendar),
  }));
  return (point) => {
    const at = normalize(point, calendar);
    return spans.some((span) => isWithinNormalized(at, span.start, span.end));
  };
}

/** 2 つの区間が重なるか。終わりの null は終了なし。端が接するだけなら重ならない。 */
export function intervalsOverlap(
  aStart: TimeValue,
  aEnd: TimeValue | null,
  bStart: TimeValue,
  bEnd: TimeValue | null,
  calendar: Calendar,
): boolean {
  return (bEnd === null || compare(aStart, bEnd, calendar) < 0) && (aEnd === null || compare(bStart, aEnd, calendar) < 0);
}

/** 時刻を古い順に並べ、同じ時刻は先のものだけを残す。 */
export function sortUniqueTimes(times: readonly TimePoint[], calendar: Calendar): TimePoint[] {
  const sorted = [...times].sort((a, b) => compare(a, b, calendar));
  const out: TimePoint[] = [];
  for (const t of sorted) {
    const last = out[out.length - 1];
    if (last === undefined || compare(last, t, calendar) !== 0) out.push(t);
  }
  return out;
}
