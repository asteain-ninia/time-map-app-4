// 時間軸の部品をストアにつなぐ。年の変更は、全部 `store.setCurrentTime` を通る。

import { useCallback, useMemo } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { getCalendar, type Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import {
  TIME_CHANGE_SOURCE,
  type SessionStore,
  type TimeChangeSource, type TimeMoveOptions,
} from '../state/store';

import { RAIL_STRINGS } from './rail-strings';
import {
  clampToRange,
  formatTimePoint,
  isWithinRange,
} from './time-display';

/** 時間軸の部品が使う値と操作。 */
export interface TimelineBinding {
  readonly currentTime: TimePoint;
  readonly timelineMin: TimePoint;
  readonly timelineMax: TimePoint;
  readonly calendar: Calendar;
  /** 年を動かす。 */
  readonly jumpToTime: (
    point: TimePoint,
    source?: TimeChangeSource,
    andThen?: () => void,
    options?: TimeMoveOptions,
  ) => void;
  /**
   * 範囲外なら断りのメッセージ、範囲内なら null。`setCurrentTime` は通知せず端へ寄せるため、動かす
   * 前にこれで確認する。
   */
  readonly outOfRangeMessage: (point: TimePoint) => string | null;
}

/** 範囲の外なら断りの文、中なら null。年を動かす所は、どれもこれを使う。 */
export function outOfRangeMessageFor(
  point: TimePoint,
  timelineMin: TimePoint,
  timelineMax: TimePoint,
  calendar: Calendar,
): string | null {
  return isWithinRange(point, timelineMin, timelineMax, calendar)
    ? null
    : RAIL_STRINGS.outOfRange(
        formatTimePoint(point),
        formatTimePoint(timelineMin),
        formatTimePoint(timelineMax),
      );
}

/** 時間軸をストアにつなぐ。暦はグレゴリオ暦。 */
export function useTimeline<S>(store: StoreApi<SessionStore<S>>): TimelineBinding {
  const currentTime = useStore(store, (s) => s.currentTime);
  const timelineMin = useStore(store, (s) => s.timelineMin);
  const timelineMax = useStore(store, (s) => s.timelineMax);

  const calendar = useMemo(() => getCalendar('gregorian'), []);

  const jumpToTime = useCallback(
    (
      point: TimePoint,
      source: TimeChangeSource = TIME_CHANGE_SOURCE.NumericJump,
      andThen?: () => void,
      options?: TimeMoveOptions,
    ) => {
      const clamped = clampToRange(point, timelineMin, timelineMax, calendar);
      store.getState().setCurrentTime(clamped, source, andThen, options);
    },
    [store, timelineMin, timelineMax, calendar],
  );

  const outOfRangeMessage = useCallback(
    (point: TimePoint): string | null =>
      outOfRangeMessageFor(point, timelineMin, timelineMax, calendar),
    [timelineMin, timelineMax, calendar],
  );

  return {
    currentTime,
    timelineMin,
    timelineMax,
    calendar,
    outOfRangeMessage,
    jumpToTime,
  };
}
