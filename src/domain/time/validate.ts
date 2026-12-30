// 歴上点が暦に合うかの検証。

import { daysInMonth, monthsPerYear, type Calendar } from './calendar';
import type { TimeValue } from './time-point';

export type TimeValidationError =
  | 'year-not-integer'
  | 'year-out-of-range'
  | 'month-not-integer'
  | 'day-not-integer'
  | 'month-out-of-range'
  | 'day-out-of-range';

export type TimeValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: TimeValidationError };

/**
 * 年の絶対値の上限。年が大きすぎると、日数が正確に表せる整数を超えて違う日が同じ値になり、1 年ずつ
 * 数える処理が終わらなくなる。読み込んだファイルの値も、ここで弾かれる。
 */
export const MAX_YEAR = 1_000_000;

function isInteger(n: number): boolean {
  return Number.isInteger(n);
}

/**
 * ファイルに保存できる年か。設定画面の検査にも使う。画面が受け付けた年をファイルの検査で
 * 拒否すると、保存したファイルを開けなくなる。
 */
export function isPersistedYear(n: number): boolean {
  return Number.isInteger(n) && n >= -MAX_YEAR && n <= MAX_YEAR;
}

/** 歴上点を検証する。年は ±{@link MAX_YEAR} の整数、月と日は暦の範囲でなければならない。 */
export function validate(point: TimeValue, calendar: Calendar): TimeValidation {
  if (!isInteger(point.year)) {
    return { ok: false, error: 'year-not-integer' };
  }
  if (point.year < -MAX_YEAR || point.year > MAX_YEAR) {
    return { ok: false, error: 'year-out-of-range' };
  }

  if (point.granularity === 'year') {
    return { ok: true };
  }

  const { month } = point;
  if (!isInteger(month)) {
    return { ok: false, error: 'month-not-integer' };
  }
  if (month < 1 || month > monthsPerYear(calendar)) {
    return { ok: false, error: 'month-out-of-range' };
  }

  if (point.granularity === 'yearMonth') {
    return { ok: true };
  }

  const { day } = point;
  if (!isInteger(day)) {
    return { ok: false, error: 'day-not-integer' };
  }
  // month はすでに範囲検査済みのため、ここでは安全に daysInMonth を呼べる。
  const maxDay = daysInMonth(calendar, point.year, month);
  if (day < 1 || day > maxDay) {
    return { ok: false, error: 'day-out-of-range' };
  }

  return { ok: true };
}
