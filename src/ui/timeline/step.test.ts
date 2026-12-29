// U21 pure-logic tests: step arithmetic (FR-68) — boundaries via U02.

import { describe, expect, it } from 'vitest';

import { getCalendar } from '../../domain/time/calendar';
import { normalize } from '../../domain/time/normalized';
import {
  timePointYear,
  timePointYearMonth,
  timePointYearMonthDay,
  type TimePoint,
} from '../../domain/time/time-point';
import { STEP_UNIT, stepTimePoint } from './step';
import { formatTimePoint } from './time-display';

const cal = getCalendar('gregorian');

describe('stepTimePoint', () => {
  it('keeps the result granularity at max(input, unit) — a 年 step on a year point stays year-granularity (op∘逆op=恒等 at display level)', () => {
    const r = stepTimePoint(timePointYear(100), STEP_UNIT.Year, 1, cal);
    expect(r).toEqual(timePointYear(101));
    expect(r.granularity).toBe('year');
  });

  it('a 月 step on a year+month point stays yearMonth-granularity (no fabricated day)', () => {
    const r = stepTimePoint(timePointYearMonth(2000, 1), STEP_UNIT.Month, 1, cal);
    expect(r).toEqual(timePointYearMonth(2000, 2));
    expect(r.granularity).toBe('yearMonth');
  });

  it('a 日 step always pins down a day (year point + 日 -> yearMonthDay)', () => {
    const r = stepTimePoint(timePointYear(100), STEP_UNIT.Day, 1, cal);
    expect(r.granularity).toBe('yearMonthDay');
  });

  it('a coarser step never drops finer fields the input already had (ymd + 年 stays ymd)', () => {
    const r = stepTimePoint(timePointYearMonthDay(100, 3, 15), STEP_UNIT.Year, 1, cal);
    expect(r).toEqual(timePointYearMonthDay(101, 3, 15));
  });

  it('completes 未指定 month/day to 1月1日 before stepping (教訓 5.18, not month||1)', () => {
    // year-only +1 day -> Jan 1 + 1 day = Jan 2
    expect(stepTimePoint(timePointYear(2000), STEP_UNIT.Day, 1, cal)).toEqual(
      timePointYearMonthDay(2000, 1, 2),
    );
  });

  it('day step crosses month-end via U02', () => {
    expect(
      stepTimePoint(timePointYearMonthDay(2001, 1, 31), STEP_UNIT.Day, 1, cal),
    ).toEqual(timePointYearMonthDay(2001, 2, 1));
  });

  it('day step crosses the year boundary', () => {
    expect(
      stepTimePoint(timePointYearMonthDay(2000, 12, 31), STEP_UNIT.Day, 1, cal),
    ).toEqual(timePointYearMonthDay(2001, 1, 1));
    expect(
      stepTimePoint(timePointYearMonthDay(2001, 1, 1), STEP_UNIT.Day, -1, cal),
    ).toEqual(timePointYearMonthDay(2000, 12, 31));
  });

  it('month step carries into the year and clamps the day to the new month', () => {
    // Jan 31 +1 month -> Feb: clamp to Feb 28 (2001 common year)
    expect(
      stepTimePoint(timePointYearMonthDay(2001, 1, 31), STEP_UNIT.Month, 1, cal),
    ).toEqual(timePointYearMonthDay(2001, 2, 28));
    // Dec +1 month -> next Jan (day stays unspecified: yearMonth in, yearMonth out)
    expect(
      stepTimePoint(timePointYearMonth(2000, 12), STEP_UNIT.Month, 1, cal),
    ).toEqual(timePointYearMonth(2001, 1));
  });

  it('year step on a leap day clamps Feb 29 -> Feb 28 in a common year', () => {
    expect(
      stepTimePoint(timePointYearMonthDay(2000, 2, 29), STEP_UNIT.Year, 1, cal),
    ).toEqual(timePointYearMonthDay(2001, 2, 28));
  });

  it('day step crosses the BC boundary (astronomical year 0)', () => {
    expect(
      stepTimePoint(timePointYearMonthDay(0, 1, 1), STEP_UNIT.Day, -1, cal),
    ).toEqual(timePointYearMonthDay(-1, 12, 31));
  });
});

describe('stepTimePoint round-trip identity (BUGHUNT:time-roundtrip)', () => {
  // Regression for: "0年" rendering as "0年1月1日" after forward+back. The
  // metamorphic invariant step(unit,-1) ∘ step(unit,+1) = identity must hold at
  // the DISPLAY/granularity level (formatTimePoint), not only at the normalized
  // instant — i.e. the returned TimePoint must be structurally unchanged.
  //
  // Identity holds whenever the input is already at least as fine as the step
  // unit (so the step pins down no NEW field and cannot promote granularity).
  // The timeline's initial unit is 年 on a year-only currentTime, which is the
  // exact case the bughunt repro exercises. (A 月/日 step on a coarser point
  // legitimately introduces that field; identity there is the normalized
  // instant, covered separately below.)
  const granularityRank: Record<TimePoint['granularity'], number> = {
    year: 0,
    yearMonth: 1,
    yearMonthDay: 2,
  };
  const unitRank: Record<(typeof STEP_UNIT)[keyof typeof STEP_UNIT], number> = {
    year: 0,
    month: 1,
    day: 2,
  };
  const points: ReadonlyArray<readonly [string, TimePoint]> = [
    ['year 0 (initial currentTime)', timePointYear(0)],
    ['year-only', timePointYear(2024)],
    ['year-only BC', timePointYear(-44)],
    ['yearMonth', timePointYearMonth(2024, 6)],
    ['yearMonthDay', timePointYearMonthDay(2024, 6, 20)],
  ];

  for (const [label, point] of points) {
    for (const unit of [STEP_UNIT.Year, STEP_UNIT.Month, STEP_UNIT.Day] as const) {
      const noPromotion = granularityRank[point.granularity] >= unitRank[unit];
      const tag = noPromotion ? 'structural identity' : 'instant identity (granularity may rise)';
      it(`forward then back is ${tag} for ${label} stepping by ${unit}`, () => {
        const forward = stepTimePoint(point, unit, 1, cal);
        const back = stepTimePoint(forward, unit, -1, cal);
        if (noPromotion) {
          // Same granularity AND same fields -> identical display string/snapshot.
          // This is the regression case: a 年 step on a year point used to come
          // back as yearMonthDay ("0年1月1日"); it must stay year ("0年").
          expect(back).toEqual(point);
          expect(back.granularity).toBe(point.granularity);
        } else {
          // The step necessarily introduced a finer field; identity is preserved
          // at the normalized instant, and the granularity is exactly the unit's.
          expect(normalize(back, cal)).toBe(normalize(point, cal));
          expect(back.granularity).toBe(unit === STEP_UNIT.Month ? 'yearMonth' : 'yearMonthDay');
        }
      });
    }
  }
});

describe('stepTimePoint granularity promotion is display-only, not a value change (BUGHUNT2:time-fwd-back-display)', () => {
  // Bughunt2 finding (classified TEST ARTIFACT, not a defect): a metamorphic
  // check that compares DISPLAY STRINGS flagged "0年" -> "0年1月" after a 月
  // forward step (and "0年" -> "0年1月1日" after 日) as a non-identity. It is
  // not: the step's result granularity is max(input, unit), so the FIRST forward
  // step on a coarser-than-unit point legitimately PROMOTES the displayed
  // precision (year -> yearMonth -> yearMonthDay). The underlying instant is the
  // completed default of "0年" (year 0, month 1, day 1) and is unchanged. This
  // test pins down both halves so a real value corruption (instant drift) would
  // fail loudly, while the intentional display promotion is asserted explicitly.

  it('a 月 forward+back on year 0 promotes display to "0年1月" while restoring the instant', () => {
    const start = timePointYear(0);
    const fwd = stepTimePoint(start, STEP_UNIT.Month, 1, cal);
    const back = stepTimePoint(fwd, STEP_UNIT.Month, -1, cal);

    // The forward step really advances the instant by one month (month 1 -> 2);
    // it is NOT a no-op, so the "0年" -> "0年1月" diff the metamorphic check saw
    // is the BACK leg landing at month 1 with promoted (yearMonth) granularity.
    expect(formatTimePoint(start)).toBe('0年');
    expect(formatTimePoint(fwd)).toBe('0年2月');
    expect(formatTimePoint(back)).toBe('0年1月');
    expect(back.granularity).toBe('yearMonth');

    // The round-trip restores the original instant (the completed default of
    // "0年" = year 0 month 1 day 1). Only the displayed precision was promoted.
    expect(normalize(back, cal)).toBe(normalize(start, cal));
  });

  it('a 日 forward+back on year 0 promotes display to "0年1月1日" while restoring the instant', () => {
    const start = timePointYear(0);
    const fwd = stepTimePoint(start, STEP_UNIT.Day, 1, cal);
    const back = stepTimePoint(fwd, STEP_UNIT.Day, -1, cal);

    expect(formatTimePoint(start)).toBe('0年');
    expect(formatTimePoint(fwd)).toBe('0年1月2日');
    expect(formatTimePoint(back)).toBe('0年1月1日');
    expect(back.granularity).toBe('yearMonthDay');

    expect(normalize(back, cal)).toBe(normalize(start, cal));
  });
});

describe('B1124（第245 D1）: まとめ送りの独立した暦の検算', () => {
  it('暦年0をまたぐ順逆・月末・400年のうるう年を UTC Date の暦と照合する', () => {
    const utc = (y: number, m: number, d: number): Date => {
      const date = new Date(0);
      date.setUTCFullYear(y, m - 1, d);
      return date;
    };
    let comparisons = 0;
    for (const y of [-400, -100, -4, -1, 0, 1, 4, 100, 1900, 1904, 2000, 2001, 2004, 2100]) {
      for (let m = 1; m <= 12; m += 1) {
        const last = utc(y, m + 1, 0).getUTCDate();
        for (const d of [1, 15, last]) {
          const start = timePointYearMonthDay(y, m, d);
          for (const unit of [STEP_UNIT.Day, STEP_UNIT.Month, STEP_UNIT.Year]) {
            for (const amount of [1, 10, 100]) {
              for (const direction of [-1, 1] as const) {
                let expected: Date;
                if (unit === STEP_UNIT.Day) {
                  expected = utc(y, m, d);
                  expected.setUTCDate(expected.getUTCDate() + direction * amount);
                } else {
                  // Date の月の持ち上がりを利用し、最初は必ず1日に置く。
                  expected = utc(y + (unit === STEP_UNIT.Year ? direction * amount : 0),
                    m + (unit === STEP_UNIT.Month ? direction * amount : 0), 1);
                  const endDay = utc(expected.getUTCFullYear(), expected.getUTCMonth() + 2, 0).getUTCDate();
                  expected.setUTCDate(Math.min(endDay, d));
                }
                expect(stepTimePoint(start, unit, direction, cal, amount)).toEqual(
                  timePointYearMonthDay(expected.getUTCFullYear(), expected.getUTCMonth() + 1, expected.getUTCDate()),
                );
                comparisons += 1;
              }
            }
          }
        }
      }
    }
    expect(comparisons).toBe(9072);
  });

  it('年・月だけの精度、日送りの精度昇格、独立した1回の送りを保つ', () => {
    expect(stepTimePoint(timePointYear(0), STEP_UNIT.Year, -1, cal, 100)).toEqual(timePointYear(-100));
    expect(stepTimePoint(timePointYear(0), STEP_UNIT.Month, -1, cal, 10)).toEqual(timePointYearMonth(-1, 3));
    expect(stepTimePoint(timePointYearMonth(1, 1), STEP_UNIT.Year, -1, cal, 10)).toEqual(timePointYearMonth(-9, 1));
    expect(stepTimePoint(timePointYearMonth(2000, 2), STEP_UNIT.Day, 1, cal, 100)).toEqual(timePointYearMonthDay(2000, 5, 11));
    expect(stepTimePoint(timePointYear(0), STEP_UNIT.Day, 1, cal, 0)).toEqual(timePointYear(0));
    const may = timePointYearMonthDay(2001, 5, 31);
    const june = stepTimePoint(may, STEP_UNIT.Month, 1, cal);
    expect(june).toEqual(timePointYearMonthDay(2001, 6, 30));
    expect(stepTimePoint(june, STEP_UNIT.Month, 1, cal)).toEqual(timePointYearMonthDay(2001, 7, 30));
  });
});
