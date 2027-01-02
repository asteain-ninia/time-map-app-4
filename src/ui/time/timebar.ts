// 時刻と画素の変換。暦の計算は domain/time の `normalize`・`denormalize` を使う。

import type { Calendar } from '../../domain/time/calendar';
import {
  denormalize,
  normalize,
  type Normalized,
} from '../../domain/time/normalized';
import {
  timePointYearMonthDay,
  type TimePoint,
} from '../../domain/time/time-point';
import { MAX_YEAR } from '../../domain/time/validate';

/** 時間軸の表示範囲。始まりを含み、終わりを含まない。 */
export interface TimeBarView {
  /** 左端（日数）。 */
  readonly min: Normalized;
  /** 右端（日数）。 */
  readonly max: Normalized;
  /** 軸の長さ（px）。 */
  readonly pixelLength: number;
  /** 時間軸の終わりか。このときだけ、最後の日の歴史の錨も右端に出す。 */
  readonly includesTimelineEnd?: boolean;
}

/** 拡大できる最小の幅（日）。 */
export const MIN_VIEW_DAYS = 1;
/** ホイール 1 目盛りの倍率。 */
export const ZOOM_STEP = 1.2;
/**
 * 表示範囲の端の上限（日数）。{@link MAX_YEAR} から決める。`denormalize` は 1 年ずつたどるので、
 * 上限が無いと、縮小を続けたときに固まる。
 */
export const NORM_LIMIT = 366 * MAX_YEAR;
/** 縮小できる最大の幅。 */
export const MAX_VIEW_DAYS = 2 * NORM_LIMIT;
/** 年の範囲と軸の長さから、表示範囲を作る。 */
export function viewFromTimePoints(
  min: TimePoint,
  max: TimePoint,
  pixelLength: number,
  calendar: Calendar,
): TimeBarView {
  return {
    min: normalize(min, calendar),
    max: normalize(max, calendar),
    pixelLength,
  };
}

/** 表示範囲の幅（日）。 */
export function viewSpanDays(view: TimeBarView): number {
  const span = (view.max as number) - (view.min as number);
  return span > 0 ? span : 0;
}

/** 画素の位置を、年月日にする。 */
export function pixelToTime(
  px: number,
  view: TimeBarView,
  calendar: Calendar,
): TimePoint {
  const span = viewSpanDays(view);
  const clampedPx = px < 0 ? 0 : px > view.pixelLength ? view.pixelLength : px;
  const fraction = view.pixelLength > 0 ? clampedPx / view.pixelLength : 0;
  const day = Math.round((view.min as number) + fraction * span);
  const c = denormalize(day as Normalized, calendar);
  return timePointYearMonthDay(c.year, c.month, c.day);
}

/** 左端の時刻。 */
export function viewMinTime(view: TimeBarView, calendar: Calendar): TimePoint {
  const c = denormalize(view.min, calendar);
  return timePointYearMonthDay(c.year, c.month, c.day);
}

/** 右端の時刻。 */
export function viewMaxTime(view: TimeBarView, calendar: Calendar): TimePoint {
  const c = denormalize(view.max, calendar);
  return timePointYearMonthDay(c.year, c.month, c.day);
}

/**
 * `focusPx` を中心に、拡大・縮小する。`notches` が正なら縮小。幅は {@link MIN_VIEW_DAYS} から
 * {@link MAX_VIEW_DAYS} まで、端は {@link NORM_LIMIT} まで。
 */
export function zoomView(
  view: TimeBarView,
  notches: number,
  focusPx: number,
  calendar: Calendar,
): TimeBarView {
  const span = viewSpanDays(view);
  if (span <= 0) return view;
  const factor = Math.pow(ZOOM_STEP, notches);
  const rounded = Math.round(span * factor);
  // 幅が小さいと丸めても変わらない（1〜2日で縮小、3日で拡大）。そのときは1日だけ動かす。
  const stepped =
    rounded === span && notches !== 0 ? span + (notches > 0 ? 1 : -1) : rounded;
  const newSpan = Math.min(MAX_VIEW_DAYS, Math.max(MIN_VIEW_DAYS, stepped));

  // 中心の時刻は、拡大しても同じ位置に残す。
  const focusTime = pixelToTime(focusPx, view, calendar);
  const focusValue = normalize(focusTime, calendar) as number;
  const focusFraction =
    view.pixelLength > 0
      ? Math.min(1, Math.max(0, focusPx / view.pixelLength))
      : 0;

  // 両端が範囲に収まるように、左端を寄せる。
  const rawMin = Math.round(focusValue - focusFraction * newSpan);
  const newMin = Math.min(NORM_LIMIT - newSpan, Math.max(-NORM_LIMIT, rawMin));
  const newMax = newMin + newSpan;
  return {
    min: newMin as Normalized,
    max: newMax as Normalized,
    pixelLength: view.pixelLength,
  };
}
