// 時間軸の表示範囲。ツールや年を変えても保つ。プロジェクトか時間軸の範囲が変わったときだけ、
// 全体に戻す。
//
// 今の年は追いかけない。追いかけると、再生中に歴史の帯を数え直し続ける。今の年が外へ出たら、
// 端に印を出す。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { Calendar } from '../../domain/time/calendar';
import { denormalize, normalize, type Normalized } from '../../domain/time/normalized';
import { timePointYear, type TimePoint } from '../../domain/time/time-point';
import type { SessionStore } from '../state/store';
import { dayToPixel, pixelToDay } from '../time/anchor-lane';
import { viewSpanDays, zoomView, type TimeBarView } from '../time/timebar';

/** 表示範囲の窓（日数）。null なら「時間軸の全体」。 */
interface RailWindow {
  readonly min: number;
  readonly max: number;
}

export interface RailViewBinding {
  /** いまの表示範囲。 */
  readonly view: TimeBarView;
  /** 軸の画素数を報せる（レイアウトの測定から）。 */
  readonly setPixelLength: (px: number) => void;
  /** ホイールのズーム（正で縮小・負で拡大）。 */
  readonly zoomAt: (notches: number, focusPx: number) => void;
  /** 表示範囲をそのまま差し替える（1 段拡大などの計算済みの結果）。 */
  readonly setView: (next: TimeBarView) => void;
  /** 横スクロール（px。正で右へ）。 */
  readonly scrollByPixels: (px: number) => void;
  /** 全体表示（時間軸いっぱい）へ戻す。 */
  readonly fitAll: () => void;
  /** 表示範囲を、幅を保ったまま右へ動かせるか（右端に届いていれば偽）。 */
  readonly canScrollRight: boolean;
  /** その時刻が表示範囲の外なら、見えるところまで寄せる。 */
  readonly revealTime: (time: TimePoint) => void;
  /** 現在時刻の画素位置（表示範囲の外なら端に寄せた値）。 */
  readonly playheadPx: number;
  /** 現在時刻が表示範囲の外か。 */
  readonly playheadOutside: boolean;
  /** 表示範囲の中の割合（0〜1）。つまみの値。 */
  readonly fraction: number;
  /** 割合から時刻を復元する（つまみの確定）。 */
  readonly timeAtFraction: (fraction: number) => TimePoint;
}

export function useRailView<S>(
  store: StoreApi<SessionStore<S>>,
  calendar: Calendar,
  currentTime: TimePoint,
): RailViewBinding {
  const timelineMin = useStore(store, (s) => s.timelineMin);
  const timelineMax = useStore(store, (s) => s.timelineMax);
  // プロジェクトを読み込んだ回数。
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);

  const [pixelLength, setPixelLengthState] = useState(0);
  const [window_, setWindow] = useState<RailWindow | null>(null);

  const fullMin = useMemo(
    () => normalize(timelineMin, calendar) as number,
    [timelineMin, calendar],
  );
  const fullMax = useMemo(
    () => normalize(timelineMax, calendar) as number,
    [timelineMax, calendar],
  );

  // 時間軸の範囲が変わったか、別のプロジェクトを開いたら、全体に戻す。範囲は既定のままのことが
  // 多いので、読み込みも見る。
  useEffect(() => {
    setWindow(null);
  }, [fullMin, fullMax, projectLoadNonce]);

  const view = useMemo<TimeBarView>(() => {
    const w = window_ ?? { min: fullMin, max: fullMax };
    return {
      min: w.min as Normalized,
      max: w.max as Normalized,
      pixelLength,
      includesTimelineEnd: w.max === fullMax,
    };
  }, [window_, fullMin, fullMax, pixelLength]);

  const setPixelLength = useCallback((px: number) => {
    setPixelLengthState((prev) => (prev === px ? prev : px));
  }, []);

  /** 表示範囲を時間軸の中へ寄せる。幅は変えない。時間軸より広ければ、全体にする。 */
  const clampWindow = useCallback(
    (min: number, max: number): RailWindow | null => {
      const span = max - min;
      const full = fullMax - fullMin;
      if (span >= full) return null;
      let lo = min;
      if (lo < fullMin) lo = fullMin;
      if (lo + span > fullMax) lo = fullMax - span;
      // 端は日で丸める。丸めないと、読み取りに「10.499999日」のような端数が出る。
      const loDay = Math.round(lo);
      const spanDays = Math.max(1, Math.round(span));
      return { min: loDay, max: loDay + spanDays };
    },
    [fullMin, fullMax],
  );

  const setView = useCallback(
    (next: TimeBarView) => {
      setWindow(clampWindow(next.min as number, next.max as number));
    },
    [clampWindow],
  );

  const zoomAt = useCallback(
    (notches: number, focusPx: number) => {
      setWindow((prev) => {
        const base: TimeBarView = {
          min: (prev?.min ?? fullMin) as Normalized,
          max: (prev?.max ?? fullMax) as Normalized,
          pixelLength,
        };
        const next = zoomView(base, notches, focusPx, calendar);
        return clampWindow(next.min as number, next.max as number);
      });
    },
    [fullMin, fullMax, pixelLength, calendar, clampWindow],
  );

  const scrollByPixels = useCallback(
    (px: number) => {
      setWindow((prev) => {
        const min = prev?.min ?? fullMin;
        const max = prev?.max ?? fullMax;
        if (pixelLength <= 0) return prev ?? null;
        const days = ((max - min) / pixelLength) * px;
        return clampWindow(min + days, max + days);
      });
    },
    [fullMin, fullMax, pixelLength, clampWindow],
  );

  const fitAll = useCallback(() => {
    setWindow(null);
  }, []);

  const revealTime = useCallback(
    (time: TimePoint) => {
      const day = normalize(time, calendar) as number;
      setWindow((prev) => {
        if (prev === null) return null;
        if (day >= prev.min && day <= prev.max) return prev;
        const span = prev.max - prev.min;
        return clampWindow(day - span / 2, day + span / 2);
      });
    },
    [calendar, clampWindow],
  );

  const currentDay = useMemo(
    () => normalize(currentTime, calendar) as number,
    [currentTime, calendar],
  );
  const span = viewSpanDays(view);
  const playheadOutside =
    span > 0 && (currentDay < (view.min as number) || currentDay > (view.max as number));
  const rawPx = dayToPixel(currentDay, view);
  const playheadPx = Math.max(0, Math.min(pixelLength, rawPx));
  const fraction = pixelLength > 0 ? playheadPx / pixelLength : 0;

  const timeAtFraction = useCallback(
    (f: number): TimePoint => {
      const clamped = f < 0 ? 0 : f > 1 ? 1 : f;
      const day = pixelToDay(clamped * view.pixelLength, view);
      return roundToYear(day, calendar);
    },
    [view, calendar],
  );

  return {
    view,
    setPixelLength,
    zoomAt,
    setView,
    scrollByPixels,
    fitAll,
    canScrollRight: (view.max as number) < fullMax,
    revealTime,
    playheadPx,
    playheadOutside,
    fraction,
    timeAtFraction,
  };
}

/** 位置から求めた時刻は年に丸める。1px が数年に当たるため、月日に意味はない。 */
function roundToYear(day: number, calendar: Calendar): TimePoint {
  const complete = denormalize(Math.round(day) as Normalized, calendar);
  return timePointYear(complete.year);
}
