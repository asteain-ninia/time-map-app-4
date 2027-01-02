// 時間軸の目盛り。歴史の錨の印と同じ計算（`dayToPixel`）で位置を出す。別の計算にすると、
// 拡大したときに印とずれる。

import { monthsPerYear, type Calendar } from '../../domain/time/calendar';
import { denormalize, normalize } from '../../domain/time/normalized';
import { timePointYear, timePointYearMonth } from '../../domain/time/time-point';

import {
  chooseYearTickInterval,
  formatCompleteTimePoint,
  formatTimePoint,
  formatYear,
} from '../timeline/time-display';

import { dayToPixel } from './anchor-lane';
import { viewSpanDays, type TimeBarView } from './timebar';

export type RailTickUnit = 'year' | 'month' | 'day';

/** 目盛り 1 本（年と、軸の左端からの px）。 */
export interface RailTick {
  readonly year: number;
  readonly px: number;
  /** 画面に出す文字（年の途中まで拡大したら日付になる）。 */
  readonly label: string;
  /** 目盛りの単位（軸の右の「単位」に出す）。年より細かく拡大したら月・日。 */
  readonly unit: RailTickUnit;
  /** React の key（両端の目盛りは同じ年になりうるので年では足りない）。 */
  readonly key: string;
}

/**
 * 目盛りを作る。間隔は 1・2・5 × 10^n 年から、`targetTicks` 本に近いものを選ぶ。
 * 年で足りなければ、1・2・3・6 か月から選ぶ。
 */
export function railTicks(
  view: TimeBarView,
  calendar: Calendar,
  targetTicks: number,
): readonly RailTick[] {
  const span = viewSpanDays(view);
  if (span <= 0 || view.pixelLength <= 0) return [];
  const minYear = denormalize(view.min, calendar).year;
  const maxYear = denormalize(view.max, calendar).year;
  const interval = chooseYearTickInterval(Math.max(1, maxYear - minYear), targetTicks);
  const first = Math.ceil(minYear / interval) * interval;
  const out: RailTick[] = [];
  for (let y = first; y <= maxYear; y += interval) {
    const px = dayToPixel(normalize(timePointYear(y), calendar) as number, view);
    if (px < -1 || px > view.pixelLength + 1) continue;
    out.push({ year: y, px, label: formatYear(y), unit: 'year', key: `y${String(y)}` });
  }
  if (out.length >= 2) return out;

  // 年の目盛りが 2 本に満たなければ、月で並べる。月の長さは同じとは限らないので、位置は日数から
  // 出す。
  const minPoint = denormalize(view.min, calendar);
  const maxPoint = denormalize(view.max, calendar);
  const months = monthsPerYear(calendar);
  const minMonth = minPoint.year * months + minPoint.month - 1 + (minPoint.day === 1 ? 0 : 1);
  const maxMonth = maxPoint.year * months + maxPoint.month - 1;
  const roughMonths = targetTicks <= 0 ? 1 : Math.max(1, maxMonth - minMonth) / targetTicks;
  const chosen = [1, 2, 3, 6].find((step) => step >= roughMonths);
  const monthInterval = chosen ?? 6;
  const firstMonth = Math.ceil(minMonth / monthInterval) * monthInterval;
  const count = Math.max(0, Math.floor((maxMonth - firstMonth) / monthInterval) + 1);
  const monthTicks: RailTick[] = [];
  // きわめて少ない本数を求められた広い範囲で、半年ごとの目盛りを大量に作らない。
  if (chosen !== undefined || count <= Math.max(2, Math.ceil(targetTicks) + 1)) {
    for (let m = firstMonth; m <= maxMonth; m += monthInterval) {
      const year = Math.floor(m / months);
      const point = timePointYearMonth(year, m - year * months + 1);
      const px = dayToPixel(normalize(point, calendar) as number, view);
      monthTicks.push({ year, px, label: formatTimePoint(point), unit: 'month', key: `m${String(m)}` });
    }
  }
  if (monthTicks.length >= 2) return monthTicks;

  // 月でも足りなければ、両端に日付を出す。
  return [
    { year: minPoint.year, px: 0, label: formatCompleteTimePoint(minPoint), unit: 'day', key: 'edge-min' },
    {
      year: maxPoint.year,
      px: view.pixelLength,
      label: formatCompleteTimePoint(maxPoint),
      unit: 'day',
      key: 'edge-max',
    },
  ];
}

/**
 * 軸の右端より先に、文字がはみ出してよい幅（px）。「単位」に重ならない幅。`shell.css` の
 * `--rail-tick-overhang` と同じ値。
 */
export const TICK_OVERHANG_PX = 28;

/** 文字を左へずらす幅（px）。長い文字が「単位」に重ならないようにする。目盛りの線は動かさない。 */
export function tickLabelShiftPx(tick: Pick<RailTick, 'px' | 'label'>, pixelLength: number): number {
  return Math.max(0, Math.ceil(tick.px + tickLabelWidthPx(tick.label) / 2 - pixelLength - TICK_OVERHANG_PX));
}

/** 文字のおおよその幅（px）。字の大きさ 10px で、半角 0.6em・全角 1em とみなす。 */
export function tickLabelWidthPx(label: string): number {
  let em = 0;
  for (const ch of label) {
    em += ch.codePointAt(0)! <= 0x7f ? 0.6 : 1;
  }
  return Math.ceil(em * 10);
}
