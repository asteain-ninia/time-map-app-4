// 歴上点の型。年は必ずあり、月と日は無いことがある。

/** 歴上点の細かさ。年だけ・年月・年月日。 */
export type TimeGranularity = 'year' | 'yearMonth' | 'yearMonthDay';

/** 歴上点の値。月と日の有無は `granularity` で分ける。 */
export type TimeValue =
  | { readonly granularity: 'year'; readonly year: number }
  | { readonly granularity: 'yearMonth'; readonly year: number; readonly month: number }
  | {
      readonly granularity: 'yearMonthDay';
      readonly year: number;
      readonly month: number;
      readonly day: number;
    };

/**
 * 暦上点。歴史の錨の終わり（`anchor-series.ts` の `AnchorEnd`）は、下位領域も一緒に終わる印を
 * 持てるので、そのままでは渡せない。`endTime` で時刻だけを取り出す。{@link TimeValue} を受け
 * 取るのは、時刻を返さない関数だけにする。
 */
export type TimePoint = TimeValue & { readonly withChildren?: never };

/** 未指定の粒度を正規化するときに適用する既定の月と日。 */
export const DEFAULT_MONTH = 1;
export const DEFAULT_DAY = 1;

/** 年のみの TimePoint を生成する（月日は未指定）。 */
export function timePointYear(year: number): TimePoint {
  return { granularity: 'year', year };
}

/** 年と月の TimePoint を生成する（日は未指定）。 */
export function timePointYearMonth(year: number, month: number): TimePoint {
  return { granularity: 'yearMonth', year, month };
}

/** 年・月・日がそろった TimePoint を生成する。 */
export function timePointYearMonthDay(year: number, month: number, day: number): TimePoint {
  return { granularity: 'yearMonthDay', year, month, day };
}

/** 年月日がそろった歴上点。 */
export interface CompleteTimePoint {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** 月日が無ければ 1 月 1 日で補う。 */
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

export function completeEquals(a: CompleteTimePoint, b: CompleteTimePoint): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

/**
 * 月日を捨てて、年だけにする。タイムラインのスライダーは日数で動くので、そのままでは
 * 「5080年12月31日」のような、利用者が選んでいない月日の歴史の錨ができる。編集の入口では
 * 使わない。利用者が選んだ月日は、そのまま使う。
 */
export function toYearPoint(point: TimePoint): TimePoint {
  return point.granularity === 'year' ? point : timePointYear(point.year);
}

/** 年の始まりか。月日が無いものと、1 月 1 日のもの。 */
export function isYearAligned(point: TimePoint): boolean {
  const c = complete(point);
  return c.month === 1 && c.day === 1;
}
