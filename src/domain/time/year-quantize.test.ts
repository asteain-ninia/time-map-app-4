import { describe, expect, it } from 'vitest';

import {
  timePointYear,
  timePointYearMonth,
  timePointYearMonthDay,
  toYearPoint,
} from './time-point';

describe('toYearPoint（月日を捨てて年だけにする）', () => {
  it('年月日・年月を年だけにする', () => {
    expect(toYearPoint(timePointYearMonthDay(5080, 12, 31))).toEqual(timePointYear(5080));
    expect(toYearPoint(timePointYearMonth(1200, 7))).toEqual(timePointYear(1200));
  });

  it('負の年（紀元前）でも年の値は変えない', () => {
    expect(toYearPoint(timePointYearMonthDay(-450, 6, 15))).toEqual(timePointYear(-450));
  });

  it('すでに年だけなら同じオブジェクトを返す（無駄な作り直しをしない）', () => {
    const y = timePointYear(0);
    expect(toYearPoint(y)).toBe(y);
  });
});

