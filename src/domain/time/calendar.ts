// ドメイン層（time）: 暦設定。
//
// すべての時刻計算（normalize / denormalize / compare / duration / isWithin / validate）は
// 引数として Calendar を受け取る。暦の定数（1 年の日数、各月の日数、うるう年の規則）は計算関数の
// 中に固定値として書かない。この構造は将来の独自歴（要件 7.1）のための拡張点である。
// 初期実装ではグレゴリオ暦のみを提供する。
//
// 教訓 5.19: 暦の選択は文字列による分岐ではなく、型付きのファクトリや定数を通して行う。

/**
 * 暦法を識別する型。将来の独自歴を追加するときは、型を自由に広げるのではなく拡張する。
 * 分岐には文字列リテラルを直接使わず、ファクトリを通す。
 */
export type CalendarId = 'gregorian';

/**
 * 暦設定。各月の日数表とうるう年の規則を保持する。正規化表現の基本単位はちょうど 1 日である。
 *
 * 0 年の規約: このモジュールでは、0 年が存在し負の年をそれより古い年とする天文学的な連続年数を
 * 使う。画面上の紀元前・紀元後の表記（負の年の表示変換）は別の部分の責務である。
 * このモジュール内のすべての関数はこの単一の規約に従う。
 */
export interface Calendar {
  readonly id: CalendarId;
  /** 平年（うるう年でない年）の各月の日数を順に並べた配列。配列の長さが 1 年の月数を定義する。 */
  readonly commonMonthDays: readonly number[];
  /** {@link year} がこの暦でうるう年なら true を返す。 */
  readonly isLeapYear: (year: number) => boolean;
  /** うるう年に追加される日数と、それが属する 1 始まりの月番号。 */
  readonly leapMonthIndex: number; // うるう年に 1 日増える 1 始まりの月番号。
}

function gregorianIsLeapYear(year: number): boolean {
  // 標準的なグレゴリオ暦の規則に従う。4 で割り切れる年をうるう年とするが、100 で割り切れる年は
  // 除外し、400 で割り切れる年は再び含める。符号にかかわらず倍数の剰余は 0 になるため、
  // 負の年（天文学的な年数）でもそのまま成立する。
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

/**
 * 指定された ID に対応する暦設定を返す。呼び出し側では文字列リテラルで暦の定数を参照せず、
 * このファクトリを使う。
 */
export function getCalendar(id: CalendarId): Calendar {
  return CALENDARS[id];
}

/** 指定された暦における 1 年の月数を返す。 */
export function monthsPerYear(calendar: Calendar): number {
  return calendar.commonMonthDays.length;
}

/**
 * 指定された年の 1 始まりの月における日数を、うるう年を考慮して返す。
 * 呼び出し側は範囲内の月（1..monthsPerYear）を渡す必要がある。
 * 範囲の検査は正規化と逆変換の前に {@link validate} が行う。
 */
export function daysInMonth(calendar: Calendar, year: number, month: number): number {
  // month は 1 始まりであり、この検査で noUncheckedIndexedAccess を満たす。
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
