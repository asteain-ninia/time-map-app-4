// 年月日の入力欄で、入力途中の文字を時点に直し、誤りの文を作る。時間軸と、右サイドバーの存続期間の
// 欄が使う。純粋。
//
// 月か日が空なら、その分だけ粗い時点にする。0 で埋めない。

import type { Calendar } from '../../domain/time/calendar';
import {
  timePointYear,
  timePointYearMonth,
  timePointYearMonthDay,
  type TimeGranularity,
  type TimePoint,
  type TimeValue,
} from '../../domain/time/time-point';
import { MAX_YEAR, validate, type TimeValidationError } from '../../domain/time/validate';
import { YMD_ERROR_TEXT } from './strings';

/** 入力途中の値。年は必ず要る。「-」や空欄を 0 と読まないように、文字のまま持つ。 */
export interface YmdDraft {
  readonly yearText: string;
  readonly monthSpecified: boolean;
  readonly monthText: string;
  readonly daySpecified: boolean;
  readonly dayText: string;
}

/** 時点から、入力途中の値を作る。 */
export function draftFromTimePoint(point: TimeValue): YmdDraft {
  const base: YmdDraft = {
    yearText: String(point.year),
    monthSpecified: false,
    monthText: '',
    daySpecified: false,
    dayText: '',
  };
  switch (point.granularity) {
    case 'year':
      return base;
    case 'yearMonth':
      return { ...base, monthSpecified: true, monthText: String(point.month) };
    case 'yearMonthDay':
      return {
        ...base,
        monthSpecified: true,
        monthText: String(point.month),
        daySpecified: true,
        dayText: String(point.day),
      };
  }
}

/** 何も入力していない状態。 */
export const EMPTY_YMD_DRAFT: YmdDraft = {
  yearText: '',
  monthSpecified: false,
  monthText: '',
  daySpecified: false,
  dayText: '',
};

/** 時点に直せない理由。 */
export type YmdDraftError =
  | 'year-empty'
  | 'year-not-integer'
  | 'month-empty'
  | 'month-not-integer'
  | 'day-empty'
  | 'day-not-integer'
  | TimeValidationError;

export type YmdParseResult =
  | { readonly ok: true; readonly point: TimePoint; readonly granularity: TimeGranularity }
  | { readonly ok: false; readonly error: YmdDraftError };

/**
 * 入力した文字を数値として読み取る。全角数字と桁区切りも受け付ける。`type="number"` の欄では、
 * ブラウザが全角数字を破棄して空にするため、欄は `type="text"` にして、ここで解釈する。
 */
function parseIntStrict(text: string): number | null {
  const normalized = text
    // 全角の数字と符号を半角へ。
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    // eslint-disable-next-line no-restricted-syntax -- 打たれた全角の符号を見分けるための文字（画面に出さない）
    .replace(/[＋−ー－]/g, (c) => (c === '＋' ? '+' : '-'))
    // 桁区切り（半角・全角のカンマ）と空白は無視する。
    .replace(/[,，\s]/g, '');
  const trimmed = normalized.trim();
  if (trimmed === '' || trimmed === '-' || trimmed === '+') return null;
  if (!/^[+-]?\d+$/.test(trimmed)) return Number.NaN;
  return Number.parseInt(trimmed, 10);
}

/** 入力途中の値を時点に直し、暦の上で正しいかを調べる。月が無ければ、日は使わない。 */
export function parseYmdDraft(draft: YmdDraft, calendar: Calendar): YmdParseResult {
  const year = parseIntStrict(draft.yearText);
  if (year === null) return { ok: false, error: 'year-empty' };
  if (Number.isNaN(year) || !Number.isInteger(year)) {
    return { ok: false, error: 'year-not-integer' };
  }

  // 日は、月があるときだけ使う。
  if (!draft.monthSpecified) {
    const point = timePointYear(year);
    // 年だけでも、年の範囲（±MAX_YEAR）を調べる。
    const v = validate(point, calendar);
    if (!v.ok) return { ok: false, error: v.error };
    return { ok: true, point, granularity: 'year' };
  }

  const month = parseIntStrict(draft.monthText);
  if (month === null) return { ok: false, error: 'month-empty' };
  if (Number.isNaN(month)) return { ok: false, error: 'month-not-integer' };

  if (!draft.daySpecified) {
    const point = timePointYearMonth(year, month);
    const v = validate(point, calendar);
    if (!v.ok) return { ok: false, error: v.error };
    return { ok: true, point, granularity: 'yearMonth' };
  }

  const day = parseIntStrict(draft.dayText);
  if (day === null) return { ok: false, error: 'day-empty' };
  if (Number.isNaN(day)) return { ok: false, error: 'day-not-integer' };

  const point = timePointYearMonthDay(year, month, day);
  const v = validate(point, calendar);
  if (!v.ok) return { ok: false, error: v.error };
  return { ok: true, point, granularity: 'yearMonthDay' };
}

/** 年・月・日のどの欄の誤りか。 */
export type YmdField = 'year' | 'month' | 'day';

/**
 * 入力の途中で出す誤り。空欄と、符号だけの欄は、誤りにしない。確定するときは
 * {@link parseYmdDraft} の理由を使う。
 */
export function ymdTypingError(
  draft: YmdDraft,
  calendar: Calendar,
): { readonly field: YmdField; readonly message: string } | null {
  const parsed = parseYmdDraft(draft, calendar);
  if (parsed.ok) return null;
  const message = ymdErrorMessage(parsed.error);
  switch (parsed.error) {
    case 'year-empty':
    case 'month-empty':
      return null;
    case 'day-empty':
      // 日を打つ前でも、月の誤りは示す。
      return ymdTypingError({ ...draft, daySpecified: false }, calendar);
    case 'year-not-integer':
    case 'year-out-of-range':
      return { field: 'year', message };
    case 'month-not-integer':
    case 'month-out-of-range':
      return { field: 'month', message };
    case 'day-not-integer':
    case 'day-out-of-range':
      return { field: 'day', message };
  }
}

/** 誤りを日本語の文にする。 */
export function ymdErrorMessage(error: YmdDraftError): string {
  switch (error) {
    case 'year-empty':
      return YMD_ERROR_TEXT.yearEmpty;
    case 'year-not-integer':
    case 'month-not-integer':
    case 'day-not-integer':
      return YMD_ERROR_TEXT.notInteger;
    case 'year-out-of-range':
      return YMD_ERROR_TEXT.yearOutOfRange(MAX_YEAR.toLocaleString('en-US'));
    case 'month-empty':
      return YMD_ERROR_TEXT.monthEmpty;
    case 'day-empty':
      return YMD_ERROR_TEXT.dayEmpty;
    case 'month-out-of-range':
      return YMD_ERROR_TEXT.monthOutOfRange;
    case 'day-out-of-range':
      return YMD_ERROR_TEXT.dayOutOfRange;
  }
}
