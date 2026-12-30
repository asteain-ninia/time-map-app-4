// レールの目盛り（設計書 §C.7 の (c)）を固定する。
//
// **目盛りと錨の印は同じ写像で置く**（`dayToPixel`）。「範囲の年から
// 年まで」を割り付ける形にすると、レールを拡大して端が年の途中になったときに
// ずれる ―― 同じ軸の上に 2 つの写像が並ぶのを防ぐのがこの module の役目である。

import { describe, expect, it } from 'vitest';

import { getCalendar } from '../../domain/time/calendar';
import { normalize } from '../../domain/time/normalized';
import { timePointYear, timePointYearMonth, timePointYearMonthDay } from '../../domain/time/time-point';

import { dayToPixel, laneTimeAtPixel } from './anchor-lane';
import { formatTimePoint } from '../timeline/time-display';
import { railTicks, tickLabelShiftPx, tickLabelWidthPx, TICK_OVERHANG_PX } from './rail-ticks';
import { viewFromTimePoints } from './timebar';

const calendar = getCalendar('gregorian');

function view(minYear: number, maxYear: number, px: number) {
  return viewFromTimePoints(timePointYear(minYear), timePointYear(maxYear), px, calendar);
}

describe('railTicks', () => {
  it('目盛りは軸の中に収まり、年は刻みの倍数になる', () => {
    const v = view(0, 10000, 1000);
    const ticks = railTicks(v, calendar, 10);
    expect(ticks.length).toBeGreaterThan(0);
    for (const t of ticks) {
      expect(t.px).toBeGreaterThanOrEqual(-1);
      expect(t.px).toBeLessThanOrEqual(1001);
    }
    const interval = (ticks[1]?.year ?? 0) - (ticks[0]?.year ?? 0);
    expect(interval).toBeGreaterThan(0);
    for (const t of ticks) expect(t.year % interval).toBe(0);
  });

  it('**位置は錨の印とまったく同じ写像で出す**（拡大してもずれない）', () => {
    const v = view(1234, 1240, 600);
    for (const t of railTicks(v, calendar, 6)) {
      const expected = dayToPixel(normalize(timePointYear(t.year), calendar) as number, v);
      expect(t.px).toBeCloseTo(expected, 6);
    }
  });

  it('B913: 年の目盛りの単位は年、日まで拡大して両端に立てる日付の目盛りの単位は日', () => {
    expect(new Set(railTicks(view(0, 10000, 1000), calendar, 10).map((t) => t.unit))).toEqual(new Set(['year']));
    const days = viewFromTimePoints(timePointYearMonthDay(1200, 3, 5), timePointYearMonthDay(1200, 3, 8), 1000, calendar);
    const ticks = railTicks(days, calendar, 10);
    expect(ticks.map((t) => [t.label, t.unit])).toEqual([['1200年3月5日', 'day'], ['1200年3月8日', 'day']]);
  });

  it('B913: 右端の長いラベルは、右の余白の「単位」にかからない所まで左へ寄せ、収まるラベルは動かさない', () => {
    const label = '1200年12月31日';
    const shift = tickLabelShiftPx({ px: 1000, label }, 1000);
    expect(shift).toBeGreaterThan(0);
    expect(tickLabelWidthPx(label) / 2 - shift).toBeLessThanOrEqual(TICK_OVERHANG_PX);
    expect(tickLabelShiftPx({ px: 1000, label: '10000年' }, 1000)).toBe(0);
    expect(tickLabelShiftPx({ px: 500, label }, 1000)).toBe(0);
  });

  it.each([
    { target: 10, min: [1200, 1, 15], max: [1201, 12, 15], months: [[1200,4],[1200,7],[1200,10],[1201,1],[1201,4],[1201,7],[1201,10]] },
    { target: 4, min: [1200, 1, 15], max: [1201, 12, 15], months: [[1200,7],[1201,1],[1201,7]] },
    { target: 4, min: [1200, 2, 1], max: [1200, 8, 15], months: [[1200,3],[1200,5],[1200,7]] },
    { target: 10, min: [1200, 2, 15], max: [1200, 6, 15], months: [[1200,3],[1200,4],[1200,5],[1200,6]] },
    { target: 10, min: [-1, 1, 15], max: [0, 12, 15], months: [[-1,4],[-1,7],[-1,10],[0,1],[0,4],[0,7],[0,10]] },
  ] as const)('月の刻みを年の始めにそろえ、錨とクリックの位置を保つ (%j)', ({target,min,max,months}) => {
    for (const width of [320, 1000]) {
      const v = viewFromTimePoints(timePointYearMonthDay(min[0], min[1], min[2]), timePointYearMonthDay(max[0], max[1], max[2]), width, calendar);
      const ticks = railTicks(v, calendar, target);
      expect(ticks.map(t => t.label)).toEqual(months.map(([year, month]) => formatTimePoint(timePointYearMonth(year, month))));
      expect(ticks.map(t => t.unit)).toEqual(months.map(() => 'month'));
      expect(ticks.map(t => t.key)).toEqual(months.map(([year, month]) => `m${String(year * 12 + month - 1)}`));
      for (const [i, [year, month]] of months.entries()) {
        const p = timePointYearMonth(year, month);
        expect(ticks[i]!.px).toBeCloseTo(dayToPixel(normalize(p, calendar), v), 8);
        expect(laneTimeAtPixel(ticks[i]!.px, v, calendar, 'month')).toEqual(p);
      }
    }
  });

  it('閏年の月の幅は均一に作らず日数で割り付ける', () => {
    const v = viewFromTimePoints(timePointYearMonthDay(1200, 1, 15), timePointYearMonthDay(1200, 4, 15), 1000, calendar);
    const ticks = railTicks(v, calendar, 10);
    expect(ticks.map(t => t.label)).toEqual(['1200年2月', '1200年3月', '1200年4月']);
    expect((ticks[1]!.px - ticks[0]!.px) / (ticks[2]!.px - ticks[1]!.px)).toBeCloseTo(29/31, 8);
  });

  it('年の1/2/5刻みは変えず、極端に少ない目標本数でも遠い月を大量に並べない', () => {
    expect(railTicks(view(1000, 1500, 1000), calendar, 10).map(t => [t.unit, t.year]))
      .toEqual(Array.from({ length: 11 }, (_, i) => ['year', 1000 + i * 50]));
    const far = viewFromTimePoints(timePointYearMonthDay(100, 5, 15), timePointYearMonthDay(199, 3, 15), 1000, calendar);
    for (const target of [1, NaN]) {
      expect(railTicks(far, calendar, target).map(t => [t.unit, t.label, t.px]))
        .toEqual([['day', '100年5月15日', 0], ['day', '199年3月15日', 1000]]);
    }
  });

  it('幅の無い表示範囲では目盛りを打たない', () => {
    expect(railTicks(view(0, 10000, 0), calendar, 10)).toEqual([]);
    expect(railTicks(view(500, 500, 100), calendar, 10)).toEqual([]);
  });
});

