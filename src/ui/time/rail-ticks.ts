// UI layer (U21 / 時刻レール): 目盛りの位置（設計書 §C.7 の (c)）。
//
// **表示範囲そのものに対して打つ**。「範囲の年から年まで」を割り付ける
// 形にすると、レールが拡大されて端が年の途中になったときに、目盛りと錨の印が
// わずかにずれる（同じ軸の上で 2 つの写像が並ぶ）。刻み幅を選ぶ規則
// （`chooseYearTickInterval`）は共有し、位置だけをレールの写像で出す（教訓 5.29）。

import type { Calendar } from '../../domain/time/calendar';
import { denormalize, normalize } from '../../domain/time/normalized';
import { timePointYear } from '../../domain/time/time-point';

import {
  chooseYearTickInterval,
  formatCompleteTimePoint,
  formatYear,
} from '../timeline/time-display';

import { dayToPixel } from './anchor-lane';
import { viewSpanDays, type TimeBarView } from './timebar';

/** 目盛り 1 本（年と、軸の左端からの px）。 */
export interface RailTick {
  readonly year: number;
  readonly px: number;
  /** 画面に出す文字（年の途中まで拡大したら日付になる）。 */
  readonly label: string;
  /** 目盛りの単位（軸の右の「単位」に出す）。年より細かく拡大したら日。 */
  readonly unit: 'year' | 'day';
  /** React の key（両端の目盛りは同じ年になりうるので年では足りない）。 */
  readonly key: string;
}

/**
 * 表示範囲に目盛りを打つ。間隔は 1/2/5 × 10^n の候補から `targetTicks` 本に近いものを選ぶ（既存の
 * 規則をそのまま使う）。位置は錨の印と **同じ写像**（`dayToPixel`）で計算する。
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
  // **最低 2 本は残す**（2026-09-07 の手直し）。1 年より狭くまで拡大すると年の目盛りは
  // 0〜1 本しか立たず、**軸に数字が 1 つも無い**状態になっていた（実測）。そのときは
  // 表示範囲の両端に日付の目盛りを立てる ―― どこを見ているかが必ず読める。
  if (out.length >= 2) return out;
  const minPoint = denormalize(view.min, calendar);
  const maxPoint = denormalize(view.max, calendar);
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
export function tickLabelWidthPx(label: string, fontSizePx = 10): number {
  let em = 0;
  for (const ch of label) {
    em += ch.codePointAt(0)! <= 0x7f ? 0.6 : 1;
  }
  return Math.ceil(em * fontSizePx);
}
