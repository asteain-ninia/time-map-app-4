// 範囲外の断りが、月の付いた時点を年だけで言わないこと（B157）。

import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { timePointYear, timePointYearMonth } from '../../domain/time/time-point';
import { createSessionStore } from '../state/store';

import { RAIL_STRINGS } from './rail-strings';
import { useTimeline } from './useTimeline';

describe('useTimeline.outOfRangeMessage — 月の付いた時点は月まで言う（B157）', () => {
  it('月の付いた範囲外の時点を、年だけでなく月まで言う', () => {
    const store = createSessionStore<null>({
      initialDomain: null,
      initial: { currentTime: timePointYear(1000) },
    });
    const { result } = renderHook(() => useTimeline(store));
    expect(result.current.outOfRangeMessage(timePointYearMonth(20000, 3))).toBe(
      RAIL_STRINGS.outOfRange('20000年3月', '0年', '10000年'),
    );
  });
});
