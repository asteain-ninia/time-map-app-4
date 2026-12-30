import { describe, expect, it } from 'vitest';

import { completeEquals, timePointYear, timePointYearMonthDay } from './time-point';
import { getCalendar, type Calendar, type CalendarId } from './calendar';
import { intervalsOverlap, sortUniqueTimes, denormalize, normalize } from './normalized';
import { isPersistedYear, MAX_YEAR, validate } from './validate';

const cal = getCalendar('gregorian');

describe('denormalize の境目', () => {
  it('原点（0年1月1日）ちょうどを戻す', () => {
    expect(denormalize(normalize(timePointYearMonthDay(0, 1, 1), cal), cal)).toEqual({
      year: 0,
      month: 1,
      day: 1,
    });
  });

  it('12月の日付を戻す（最後の月まで進む）', () => {
    expect(denormalize(normalize(timePointYearMonthDay(2023, 12, 31), cal), cal)).toEqual({
      year: 2023,
      month: 12,
      day: 31,
    });
    expect(denormalize(normalize(timePointYearMonthDay(-1, 12, 31), cal), cal)).toEqual({
      year: -1,
      month: 12,
      day: 31,
    });
  });
});

describe('グレゴリオ暦でない暦（年ごとに数える経路）', () => {
  // 10日×2か月、偶数年だけ1月が11日になる暦。
  const custom: Calendar = {
    id: 'custom' as CalendarId,
    commonMonthDays: [10, 10],
    isLeapYear: (year) => year % 2 === 0,
    leapMonthIndex: 1,
  };

  it('新しい年は年ごとの長さの合計で数える', () => {
    // 0年21日 + 1年20日 + 2年21日 = 62日。
    expect(normalize(timePointYear(3), custom)).toBe(62);
    expect(normalize(timePointYearMonthDay(1, 2, 1), custom)).toBe(21 + 10);
  });

  it('古い年は年ごとの長さの合計を引く', () => {
    // -( -1年20日 + -2年21日 ) = -41日。
    expect(normalize(timePointYear(-2), custom)).toBe(-41);
  });
});

describe('intervalsOverlap（半開区間の重なり）', () => {
  const y = timePointYear;

  it('重なる区間は真、離れた区間は偽', () => {
    expect(intervalsOverlap(y(2000), y(2010), y(2005), y(2015), cal)).toBe(true);
    expect(intervalsOverlap(y(2000), y(2010), y(2020), y(2030), cal)).toBe(false);
    expect(intervalsOverlap(y(2020), y(2030), y(2000), y(2010), cal)).toBe(false);
  });

  it('端が接するだけでは重ならない', () => {
    expect(intervalsOverlap(y(2000), y(2010), y(2010), y(2020), cal)).toBe(false);
    expect(intervalsOverlap(y(2010), y(2020), y(2000), y(2010), cal)).toBe(false);
  });

  it('終わりが無い（ずっと先まで）区間', () => {
    expect(intervalsOverlap(y(2000), null, y(2020), y(2030), cal)).toBe(true);
    expect(intervalsOverlap(y(2020), y(2030), y(2000), null, cal)).toBe(true);
    expect(intervalsOverlap(y(2000), y(2010), y(2020), null, cal)).toBe(false);
    expect(intervalsOverlap(y(2020), null, y(2000), y(2010), cal)).toBe(false);
    expect(intervalsOverlap(y(2000), null, y(1990), null, cal)).toBe(true);
  });
});

describe('sortUniqueTimes（古い順に並べて同じ時刻を除く）', () => {
  it('並べ替えて、同じ時刻の2つ目以降を除く', () => {
    const out = sortUniqueTimes(
      [timePointYear(2010), timePointYear(2000), timePointYear(2010), timePointYear(2005)],
      cal,
    );
    expect(out.map((t) => t.year)).toEqual([2000, 2005, 2010]);
  });

  it('同じ時刻どうしは先に渡されたものを残す', () => {
    const yearOnly = timePointYear(2000);
    const jan1 = timePointYearMonthDay(2000, 1, 1);
    expect(sortUniqueTimes([yearOnly, jan1], cal)).toEqual([yearOnly]);
    expect(sortUniqueTimes([jan1, yearOnly], cal)).toEqual([jan1]);
  });

  it('空の入力は空を返す', () => {
    expect(sortUniqueTimes([], cal)).toEqual([]);
  });
});

describe('completeEquals', () => {
  it('年・月・日のどれか1つでも違えば偽', () => {
    const base = { year: 2000, month: 6, day: 15 };
    expect(completeEquals(base, { ...base })).toBe(true);
    expect(completeEquals(base, { ...base, year: 2001 })).toBe(false);
    expect(completeEquals(base, { ...base, month: 7 })).toBe(false);
    expect(completeEquals(base, { ...base, day: 16 })).toBe(false);
  });
});

describe('isPersistedYear の境目', () => {
  it('上限・下限ちょうどは真、1つ外は偽', () => {
    expect(isPersistedYear(MAX_YEAR)).toBe(true);
    expect(isPersistedYear(-MAX_YEAR)).toBe(true);
    expect(isPersistedYear(MAX_YEAR + 1)).toBe(false);
    expect(isPersistedYear(-MAX_YEAR - 1)).toBe(false);
  });

  it('範囲内でも整数でなければ偽', () => {
    expect(isPersistedYear(2000.5)).toBe(false);
    expect(isPersistedYear(Number.NaN)).toBe(false);
  });
});

describe('validate の境目', () => {
  it('12月と1日は正しい', () => {
    expect(validate(timePointYearMonthDay(2000, 12, 1), cal)).toEqual({ ok: true });
    expect(validate(timePointYearMonthDay(2000, 1, 31), cal)).toEqual({ ok: true });
  });
});
