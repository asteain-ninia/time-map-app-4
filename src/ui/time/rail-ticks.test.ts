// レールの目盛り（設計書 §C.7 の (c)）を固定する。
//
// **目盛りと錨の印は同じ写像で置く**（`dayToPixel`）。「範囲の年から
// 年まで」を割り付ける形にすると、レールを拡大して端が年の途中になったときに
// ずれる ―― 同じ軸の上に 2 つの写像が並ぶのを防ぐのがこの module の役目である。

import { describe, expect, it } from 'vitest';

import { getCalendar } from '../../domain/time/calendar';
import { normalize } from '../../domain/time/normalized';
import { timePointYear, timePointYearMonthDay } from '../../domain/time/time-point';

import { dayToPixel } from './anchor-lane';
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

  it('幅の無い表示範囲では目盛りを打たない', () => {
    expect(railTicks(view(0, 10000, 0), calendar, 10)).toEqual([]);
    expect(railTicks(view(500, 500, 100), calendar, 10)).toEqual([]);
  });
});

