// 再生の計算。タイマーの間隔は固定で、速度は 1 回に進む日数にだけ掛ける。1 倍で 1 秒に 1 年。

import { daysInYear, type Calendar } from '../../domain/time/calendar';
import {
  compareNormalized,
  denormalize,
  normalize,
  type Normalized,
} from '../../domain/time/normalized';
import {
  complete,
  timePointYearMonthDay,
  type TimePoint,
} from '../../domain/time/time-point';

/** 選べる速度（倍）。 */
export const PLAYBACK_SPEEDS = [0.1, 0.5, 1, 2, 5, 10] as const;

export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

/** タイマーの間隔（ms）。速度では変えない。 */
export const PLAYBACK_TICK_MS = 100;

/** 1 秒に何回進むか。 */
export const TICKS_PER_SECOND = 1000 / PLAYBACK_TICK_MS;

/**
 * 1 回に進む日数。小数になるので、端数は {@link advancePlayback} が持ち越す。丸めると、
 * 遅い速度で進まなくなる。
 */
export function daysPerTick(speed: number, year: number, calendar: Calendar): number {
  return (speed * daysInYear(calendar, year)) / TICKS_PER_SECOND;
}

/** 次の回へ持ち越す端数。 */
export interface PlaybackAccumulator {
  /** 1 日に満たない端数（0 以上 1 未満）。 */
  readonly fractionalDays: number;
}

export const INITIAL_PLAYBACK_ACCUMULATOR: PlaybackAccumulator = { fractionalDays: 0 };

/** 1 回進めた結果。 */
export interface PlaybackAdvance {
  /** 新しい今の年月日。 */
  readonly time: TimePoint;
  /** 次の回へ渡す端数。 */
  readonly accumulator: PlaybackAccumulator;
  /** 端に着いたか。着いたら再生を止める。`time` は端にそろえてある。 */
  readonly reachedEnd: boolean;
}

/** 1 回分進める。`direction` が +1 なら新しいほうへ、-1 なら古いほうへ進み、端で止まる。 */
export function advancePlayback(
  current: TimePoint,
  speed: number,
  direction: 1 | -1,
  min: TimePoint,
  max: TimePoint,
  accumulator: PlaybackAccumulator,
  calendar: Calendar,
): PlaybackAdvance {
  const c = complete(current);
  const total = accumulator.fractionalDays + daysPerTick(speed, c.year, calendar);
  const wholeDays = Math.floor(total);
  const carry = total - wholeDays;

  const currentN = normalize(timePointYearMonthDay(c.year, c.month, c.day), calendar);
  const candidateN = ((currentN as number) + direction * wholeDays) as Normalized;

  const bound = normalize(direction > 0 ? max : min, calendar);
  const cmp = compareNormalized(candidateN, bound);
  const passedEnd = direction > 0 ? cmp >= 0 : cmp <= 0;

  const resultN = passedEnd ? bound : candidateN;
  const d = denormalize(resultN, calendar);
  return {
    time: timePointYearMonthDay(d.year, d.month, d.day),
    accumulator: { fractionalDays: passedEnd ? 0 : carry },
    reachedEnd: passedEnd,
  };
}
