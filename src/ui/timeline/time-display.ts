// 時間軸の表示に使う計算。暦の計算（月の日数・うるう年など）はここに書かず、`domain/time` の関数を
// 使う。純粋関数。

import type { Calendar } from '../../domain/time/calendar';
import {
  compareNormalized,
  normalize,
} from '../../domain/time/normalized';
import {
  isYearAligned,
  type CompleteTimePoint,
  type TimePoint,
  type TimeValue,
} from '../../domain/time/time-point';

import { TIME_DISPLAY_TEXT } from './strings';

// 紀元前の書き方。年 0 があり、負の年は「紀元前 (-y) 年」と書く。0 は「0 年」。

export interface YearLabel {
  /** 紀元前か（負の年）。 */
  readonly isBce: boolean;
  /** 画面に出す年の数。負にならない。 */
  readonly magnitude: number;
}

/** 年を、紀元前かどうかと、年の数に分ける。 */
export function toYearLabel(year: number): YearLabel {
  if (year < 0) {
    return { isBce: true, magnitude: -year };
  }
  return { isBce: false, magnitude: year };
}

/** 年を文字にする（紀元前 N 年・N 年）。 */
export function formatYear(year: number): string {
  const label = toYearLabel(year);
  return label.isBce ? TIME_DISPLAY_TEXT.bceYear(label.magnitude) : TIME_DISPLAY_TEXT.ceYear(label.magnitude);
}

/** 年月日を文字にする。 */
export function formatCompleteTimePoint(point: CompleteTimePoint): string {
  return TIME_DISPLAY_TEXT.yearMonthDay(formatYear(point.year), point.month, point.day);
}

/** 時点を文字にする。指定の無い月と日は省く。 */
export function formatTimePoint(point: TimeValue): string {
  switch (point.granularity) {
    case 'year':
      return formatYear(point.year);
    case 'yearMonth':
      return TIME_DISPLAY_TEXT.yearMonth(formatYear(point.year), point.month);
    case 'yearMonthDay':
      return TIME_DISPLAY_TEXT.yearMonthDay(formatYear(point.year), point.month, point.day);
  }
}

/** 年の途中の時点の言い方（「1200年7月1日」）。年ちょうどなら null。 */
export function monthDayLabel(at: TimePoint): string | null {
  return isYearAligned(at) ? null : formatTimePoint(at);
}

/**
 * 文の中で、時点を指す言い方。年ちょうどなら「この年」、年の途中なら「1200年7月1日」。
 * 同じ年に歴史の錨が並ぶと、「この年」ではどれか分からない。
 */
export function formatThisTime(at: TimePoint): string {
  return monthDayLabel(at) ?? TIME_DISPLAY_TEXT.thisYear;
}

/**
 * すぐ前で言った時点を、もう一度指す言い方。年ちょうどなら「その年」、年の途中なら
 * 「1200年7月1日」。
 */
export function formatThatTime(at: TimePoint): string {
  return monthDayLabel(at) ?? TIME_DISPLAY_TEXT.thatYear;
}

/**
 * 月や日が出ていない理由を説明する、ツールチップの文。年だけ、年月だけの時点なので、もともと指定が
 * 無い。年月日がそろっていれば空。
 */
export function granularityNote(point: TimePoint): string {
  switch (point.granularity) {
    case 'year':
      return TIME_DISPLAY_TEXT.granularityYearNote;
    case 'yearMonth':
      return TIME_DISPLAY_TEXT.granularityYearMonthNote;
    case 'yearMonthDay':
      return '';
  }
}

const TICK_LADDER = [1, 2, 5];

/**
 * 目盛りの間隔（年）を選ぶ。1・2・5 × 10^n から、目盛りの数が `targetTicks` を超えず、
 * 近くなるものにする。1 年より細かくしない。
 */
export function chooseYearTickInterval(spanYears: number, targetTicks: number): number {
  if (spanYears <= 0 || targetTicks <= 0) return 1;
  const rough = spanYears / targetTicks;
  const magnitude = Math.pow(10, Math.floor(Math.log10(Math.max(rough, 1))));
  for (const step of TICK_LADDER) {
    const candidate = step * magnitude;
    if (candidate >= rough) return Math.max(1, Math.round(candidate));
  }
  return Math.max(1, Math.round(10 * magnitude));
}

/**
 * 時点が、範囲 [min, max] の中か。比べ方は {@link clampToRange} と同じ。範囲の外だと先に
 * 知らせるために使う。
 */
export function isWithinRange(
  candidate: TimePoint,
  min: TimePoint,
  max: TimePoint,
  calendar: Calendar,
): boolean {
  const c = normalize(candidate, calendar);
  return (
    compareNormalized(c, normalize(min, calendar)) >= 0 &&
    compareNormalized(c, normalize(max, calendar)) <= 0
  );
}

/** 時点を、範囲 [min, max] の中に収める。 */
export function clampToRange(
  candidate: TimePoint,
  min: TimePoint,
  max: TimePoint,
  calendar: Calendar,
): TimePoint {
  const c = normalize(candidate, calendar);
  const lo = normalize(min, calendar);
  const hi = normalize(max, calendar);
  // 端に収めるときは、端の値をそのまま返す。年月日に直すと、「1月1日」が付いてしまう。
  if (compareNormalized(c, lo) < 0) return min;
  if (compareNormalized(c, hi) > 0) return max;
  return candidate;
}
