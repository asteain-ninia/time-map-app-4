// 再生のタイマー。固定の間隔で今の年を進める。止める・端に着く・部品が外れると、必ず片付ける。

import { useCallback, useEffect, useRef, useState } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import { toYearPoint, type TimePoint } from '../../domain/time/time-point';
import { TIME_CHANGE_SOURCE, type SessionStore } from '../state/store';

import {
  advancePlayback,
  INITIAL_PLAYBACK_ACCUMULATOR,
  PLAYBACK_TICK_MS,
  type PlaybackAccumulator,
  type PlaybackSpeed,
} from './playback';

export interface PlaybackController {
  readonly isPlaying: boolean;
  readonly speed: PlaybackSpeed;
  readonly setSpeed: (speed: PlaybackSpeed) => void;
  readonly play: () => void;
  readonly pause: () => void;
  /** 再生していれば止めて真を返す（タイマーの参照を直接確認するので、描画を待たない）。 */
  readonly stopIfRunning: () => boolean;
  readonly toggle: () => void;
}

/**
 * 再生が端で止まった理由。
 * - `at-edge`: もう端に居たので、始めなかった。
 * - `reached-end`: 途中で端に着いて止まった。
 */
export type PlaybackEdgeNotice = {
  readonly kind: 'at-edge' | 'reached-end';
  readonly edge: TimePoint;
};

export function usePlayback<S>(
  store: StoreApi<SessionStore<S>>,
  calendar: Calendar,
  direction: 1 | -1 = 1,
  notifyEdge?: (notice: PlaybackEdgeNotice) => void,
): PlaybackController {
  // 呼び出し側の関数は描画ごとに変わりうるので、参照で持つ（タイマーを作り直さない）。
  const notifyEdgeRef = useRef(notifyEdge);
  notifyEdgeRef.current = notifyEdge;
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);

  const accumulatorRef = useRef<PlaybackAccumulator>(INITIAL_PLAYBACK_ACCUMULATOR);
  // 日単位まで保持する現在時点。画面には年だけを出すので、その値から次を計算すると、毎回 1 月 1
  // 日に戻って進まない。再生が終わったら破棄する。
  const preciseTimeRef = useRef<TimePoint | null>(null);
  // 直前の回が終わったときの、画面の年（{@link preciseTimeRef} と組）。
  const shownTimeRef = useRef<TimePoint | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // 速度は ref で読む。再生中に変えても、端数を捨てずに次の回から効く。
  const speedRef = useRef<PlaybackSpeed>(speed);
  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const pause = useCallback(() => {
    clearTimer();
    setIsPlaying(false);
    accumulatorRef.current = INITIAL_PLAYBACK_ACCUMULATOR;
    preciseTimeRef.current = null;
    shownTimeRef.current = null;
  }, [clearTimer]);

  const stopIfRunning = useCallback((): boolean => {
    if (timerRef.current === null) return false;
    pause();
    return true;
  }, [pause]);

  // 別のプロジェクトを開いたら、すぐ止める。描画を待つと、その間に新しいプロジェクトの年が
  // 1 回進む。
  useEffect(
    () =>
      store.subscribe((state, previous) => {
        if (state.projectLoadNonce !== previous.projectLoadNonce) stopIfRunning();
      }),
    [store, stopIfRunning],
  );

  const play = useCallback(() => {
    if (timerRef.current !== null) return;
    // すでに端にいて、その向きには進めないなら、再生を始めずに端であることを通知する（送りの
    // ボタンと同じ扱い）。
    const start = store.getState();
    const edge = direction < 0 ? start.timelineMin : start.timelineMax;
    if (compare(start.currentTime, edge, calendar) === 0) {
      notifyEdgeRef.current?.({ kind: 'at-edge', edge });
      return;
    }
    accumulatorRef.current = INITIAL_PLAYBACK_ACCUMULATOR;
    preciseTimeRef.current = null;
    shownTimeRef.current = null;
    setIsPlaying(true);
    timerRef.current = setInterval(() => {
      const state = store.getState();
      // 再生中にほかの操作で年が変わったら、そちらに合わせる。変わっていなければ、日単位まで
      // 保持している値を続けて使う。
      const held = preciseTimeRef.current;
      const shown = shownTimeRef.current;
      const heldIsCurrent =
        shown !== null && compare(state.currentTime, shown, calendar) === 0;
      const current: TimePoint = heldIsCurrent && held !== null ? held : state.currentTime;
      const result = advancePlayback(
        current,
        speedRef.current,
        direction,
        state.timelineMin,
        state.timelineMax,
        accumulatorRef.current,
        calendar,
      );
      accumulatorRef.current = result.accumulator;
      preciseTimeRef.current = result.time;
      // 画面には年だけを出す。年の途中から始めたときは、丸めると始めた時点より古くなるので、
      // 次の年に入るまで書かない。
      const next = toYearPoint(result.time);
      const movesBackward = compare(next, state.currentTime, calendar) * direction < 0;
      shownTimeRef.current = movesBackward ? state.currentTime : next;
      if (!movesBackward) state.setCurrentTime(next, TIME_CHANGE_SOURCE.Playback);
      if (result.reachedEnd) {
        // 端に着いたら止める。
        clearTimer();
        setIsPlaying(false);
        accumulatorRef.current = INITIAL_PLAYBACK_ACCUMULATOR;
        preciseTimeRef.current = null;
        shownTimeRef.current = null;
        // 最後のコマが未確定の変更の確認で止められたら、端の年へは移っていない。
        // そのときは端に達したとは言わない（止めること自体は今のまま）。
        const edge = direction < 0 ? state.timelineMin : state.timelineMax;
        if (compare(store.getState().currentTime, edge, calendar) === 0) {
          notifyEdgeRef.current?.({ kind: 'reached-end', edge });
        }
      }
    }, PLAYBACK_TICK_MS);
  }, [store, direction, calendar, clearTimer]);

  const toggle = useCallback(() => {
    if (isPlaying) pause();
    else play();
  }, [isPlaying, pause, play]);

  useEffect(() => clearTimer, [clearTimer]);

  return { isPlaying, speed, setSpeed, play, pause, stopIfRunning, toggle };
}
