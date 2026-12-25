// Domain layer (time): the TimePoint value type and its construction helpers.
//
// A TimePoint carries a mandatory year (integer, may be negative under the
// astronomical convention) plus optional month and day. "Unspecified" month/
// day is modeled EXPLICITLY (教訓 5.18) rather than relying on `undefined`
// under exactOptionalPropertyTypes: the granularity is a discriminated value,
// so 0 / falsy values can never be mistaken for "unspecified".
//
// 教訓 5.16: time values are passed around as a single complete value, never
// as loose year/month/day scalars. The public constructors below are the only
// way to build a TimePoint, so partial scalars cannot leak as standalone
// arguments into downstream APIs.

/**
 * Granularity of a TimePoint. Determines which of month/day are meaningful.
 * - 'year'      : only the year is specified (month/day unspecified).
 * - 'yearMonth' : year and month specified (day unspecified).
 * - 'yearMonthDay' : year, month and day all specified.
 */
export type TimeGranularity = 'year' | 'yearMonth' | 'yearMonthDay';

/**
 * A point in time. The shape is a discriminated union on `granularity` so the
 * "unspecified" state for month/day is represented structurally — there is no
 * `month?: number` whose `undefined` could be confused with a real value.
 */
export type TimePoint =
  | { readonly granularity: 'year'; readonly year: number }
  | { readonly granularity: 'yearMonth'; readonly year: number; readonly month: number }
  | {
      readonly granularity: 'yearMonthDay';
      readonly year: number;
      readonly month: number;
      readonly day: number;
    };

/** Default month/day applied when normalizing an unspecified granularity. */
export const DEFAULT_MONTH = 1;
export const DEFAULT_DAY = 1;

/** Builds a year-only TimePoint (month and day unspecified). */
export function timePointYear(year: number): TimePoint {
  return { granularity: 'year', year };
}

/** Builds a year+month TimePoint (day unspecified). */
export function timePointYearMonth(year: number, month: number): TimePoint {
  return { granularity: 'yearMonth', year, month };
}

/** Builds a full year+month+day TimePoint. */
export function timePointYearMonthDay(year: number, month: number, day: number): TimePoint {
  return { granularity: 'yearMonthDay', year, month, day };
}

/**
 * A fully-resolved time point: year, month and day are all concrete. This is
 * the result of applying default completion to a TimePoint and the shape that
 * denormalize returns. Round-trip equality is defined against this type.
 */
export interface CompleteTimePoint {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/**
 * Resolves a TimePoint to a CompleteTimePoint by completing any unspecified
 * month/day with the calendar default (1月1日). This is the SINGLE place where
 * default completion happens; normalize and the round-trip baseline both go
 * through it (単一の真実源). Completion is explicit per granularity, so a 0
 * year / 0-like value is never short-circuited to a default (教訓 5.18).
 */
export function complete(point: TimePoint): CompleteTimePoint {
  switch (point.granularity) {
    case 'year':
      return { year: point.year, month: DEFAULT_MONTH, day: DEFAULT_DAY };
    case 'yearMonth':
      return { year: point.year, month: point.month, day: DEFAULT_DAY };
    case 'yearMonthDay':
      return { year: point.year, month: point.month, day: point.day };
  }
}

/** Structural equality on complete time points. */
export function completeEquals(a: CompleteTimePoint, b: CompleteTimePoint): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

/**
 * Truncates a point to its YEAR (月日を捨てる). The inverse operation does not
 * exist — a year-only point genuinely has no month/day, so this is lossy on
 * purpose (教訓 5.18: 未指定は値が無い状態であって既定値ではない).
 *
 * WHY THIS EXISTS: the timeline rail maps a slider position onto a whole-day
 * scalar, so a single scrub of the 10,000-year slider produced a point like
 * 「5080年12月31日」. Any edit saved at such a time would write an anchor whose
 * start carries a month/day the user never chose. Quantizing at the rail (the ONE
 * place a scalar becomes a time) avoids that. 編集の入口では使わない: 利用者が月日を
 * 選んで見ている時点は、その日の歴史の錨になる。
 */
export function toYearPoint(point: TimePoint): TimePoint {
  return point.granularity === 'year' ? point : timePointYear(point.year);
}

/**
 * 「年ちょうど」か。**粒度ではなく値で見る**。月日を既定へ補完した結果が 1 月 1 日なら、
 * その時刻は年の始まりを指している。
 */
export function isYearAligned(point: TimePoint): boolean {
  const c = complete(point);
  return c.month === 1 && c.day === 1;
}
