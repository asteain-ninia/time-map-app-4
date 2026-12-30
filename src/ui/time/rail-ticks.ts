// UI layer (U21 / 時刻レール): 目盛りの位置（設計書 §C.7 の (c)）。
//
// **表示範囲そのものに対して打つ**。「範囲の年から年まで」を割り付ける
// 形にすると、レールが拡大されて端が年の途中になったときに、目盛りと錨の印が
// わずかにずれる（同じ軸の上で 2 つの写像が並ぶ）。刻み幅を選ぶ規則
// （`chooseYearTickInterval`）は共有し、位置だけをレールの写像で出す（教訓 5.29）。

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
 * 表示範囲に目盛りを打つ。間隔は 1/2/5 × 10^n の候補から `targetTicks` 本に近いものを選ぶ（既存の
 * 規則を年に使う）。月は年初にそろう 1・2・3・6 か月から選ぶ。位置は錨の印と **同じ写像**（`dayToPixel`）で計算する。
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

  // 年の目盛りが 2 本立たない範囲では、年初にそろう 1・2・3・6 か月の刻みで並べる。
  // 月番号は負の年にも連続する値へ移し、月の位置は日数を正規化して求める（毎月同じ日数とは限らない）。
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

  // **最低 2 本は残す**：月の目盛りも足りなければ両端に日付を立てる（B913）。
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
 * 軸の右端の先へ、目盛りラベルが出てよい幅（px）。軸の右の余白（`shell.css` の `--rail-unit-gutter`）には「単位」も
 * 置くので、そこにかからない幅にする。`shell.css` の `--rail-tick-overhang` と同じ値（`shell-layout.test.ts`）。
 */
export const TICK_OVERHANG_PX = 28;

/**
 * 目盛りのラベルを線の真ん中から左へずらす幅（px）。軸の右端の先へ出すぎる長いラベル（日付など）が「単位」と
 * 重ならないようにする（B913）。目盛りの線は動かさない。
 */
export function tickLabelShiftPx(tick: Pick<RailTick, 'px' | 'label'>, pixelLength: number): number {
  return Math.max(0, Math.ceil(tick.px + tickLabelWidthPx(tick.label) / 2 - pixelLength - TICK_OVERHANG_PX));
}

/**
 * 目盛りラベルのおおよその幅（px）。文字幅は 10px の等幅数字を前提に、半角 ≒ 0.6em・全角 ≒ 1em で見積もる。
 */
export function tickLabelWidthPx(label: string): number {
  let em = 0;
  for (const ch of label) {
    em += ch.codePointAt(0)! <= 0x7f ? 0.6 : 1;
  }
  return Math.ceil(em * 10);
}
