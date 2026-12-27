// U21 pure-logic tests: BC display, ticks, clamp.
//
// These run in the node Vitest environment (no DOM); they exercise the
// framework-free helpers the timeline components rely on (spec テスト: 純粋に切
// り出したロジックの Vitest 単体テスト). 暦計算は U02 経由であることも確認する。

import { describe, expect, it } from 'vitest';

import { getCalendar } from '../../domain/time/calendar';
import {
  timePointYear,
  timePointYearMonth,
  timePointYearMonthDay,
} from '../../domain/time/time-point';
import {
  chooseYearTickInterval,
  clampToRange,
  formatTimePoint,
  isWithinRange,
  formatYear,
  granularityNote,
  toYearLabel,
} from './time-display';

const cal = getCalendar('gregorian');

describe('紀元前 (BC) display', () => {
  it('formats negative years as 紀元前 and decomposes the display label', () => {
    expect(formatYear(-100)).toBe('紀元前100年');
    expect(formatYear(100)).toBe('100年');
    expect(formatYear(0)).toBe('0年');
    for (const y of [-2024, -1, 0, 1, 2024]) {
      expect(toYearLabel(y)).toEqual({ isBce: y < 0, magnitude: Math.abs(y) });
    }
  });

  it('formats a TimePoint honoring granularity (未指定 omitted)', () => {
    expect(formatTimePoint(timePointYear(-44))).toBe('紀元前44年');
    expect(formatTimePoint(timePointYearMonthDay(2026, 6, 20))).toBe('2026年6月20日');
  });

  it('HB3-3: granularityNote explains an omitted month/day ONLY when unspecified', () => {
    // Year-only / month-level points carry a tooltip note so 「YYYY年」 reads as
    // intentional (未指定=値なし), not "missing"; a full y/m/d point carries none.
    expect(granularityNote(timePointYear(1500))).toContain('月日は未指定');
    expect(granularityNote(timePointYearMonth(1500, 6))).toContain('日は未指定');
    expect(granularityNote(timePointYearMonthDay(1500, 6, 20))).toBe('');
  });
});

describe('tick interval selection', () => {
  it('chooses a nice 1/2/5 ladder interval and never below 1 year', () => {
    expect(chooseYearTickInterval(10000, 10)).toBeGreaterThanOrEqual(1);
    expect(chooseYearTickInterval(100, 10)).toBe(10);
    expect(chooseYearTickInterval(5, 10)).toBe(1);
  });
});

describe('clampToRange (U02 比較のみ)', () => {
  it('clamps below min and above max, passes through in-range values', () => {
    const min = timePointYear(0);
    const max = timePointYear(100);
    // 端へ寄せるときは **境界の値をそのまま返す**（月日を補わない, U-14）。y/m/d へ展開して返すと、
    // 範囲外へ送った瞬間に現在時刻へ「1月1日」が追加される。
    expect(clampToRange(timePointYear(-50), min, max, cal)).toEqual(min);
    expect(clampToRange(timePointYear(200), min, max, cal)).toEqual(max);
    const inside = timePointYearMonthDay(50, 6, 15);
    expect(clampToRange(inside, min, max, cal)).toEqual(inside);
  });

  it('境界が年月日で与えられていれば、その粒度のまま返す（補いも切り捨てもしない）', () => {
    const min = timePointYearMonthDay(0, 3, 4);
    const max = timePointYearMonthDay(100, 5, 6);
    expect(clampToRange(timePointYear(-50), min, max, cal)).toEqual(min);
    expect(clampToRange(timePointYear(200), min, max, cal)).toEqual(max);
  });
});

describe('isWithinRange（2026-09-06、2 回目の手直し）', () => {
  // 「範囲外なら黙って端へ丸める」のをやめ、「範囲外だと先に示す」ための述語。丸めそのものは
  // `clampToRange` が担い、比較は同じものを使う（教訓 5.13）。
  const min = timePointYear(0);
  const max = timePointYear(1000);

  it('範囲の中は真、外は偽', () => {
    expect(isWithinRange(timePointYear(500), min, max, cal)).toBe(true);
    expect(isWithinRange(timePointYear(-1), min, max, cal)).toBe(false);
    expect(isWithinRange(timePointYear(1001), min, max, cal)).toBe(false);
  });

  it('境界そのものは範囲の中（両端を含む）', () => {
    expect(isWithinRange(min, min, max, cal)).toBe(true);
    expect(isWithinRange(max, min, max, cal)).toBe(true);
  });

  it('`clampToRange` と食い違わない（同じ比較を使っている）', () => {
    for (const y of [-100, 0, 1, 999, 1000, 1001]) {
      const p = timePointYear(y);
      const clamped = clampToRange(p, min, max, cal);
      expect(isWithinRange(p, min, max, cal)).toBe(clamped === p);
    }
  });

  it('月日の粒度でも端の内側・外側を正しく見る', () => {
    expect(isWithinRange(timePointYearMonthDay(0, 1, 1), min, max, cal)).toBe(true);
    expect(isWithinRange(timePointYearMonthDay(-1, 12, 31), min, max, cal)).toBe(false);
  });
});
