// UI layer (U21 / 時刻レール): Alt+← で戻る年の履歴。
//
// 積むのは「移る前の時点」。つまみの引き・年送りの長押し・再生は、途中で何度も年が動くが、利用者から見れば
// 1 回の移動なので、始める前の時点を 1 件だけ積む（B604・B618）。
//
// 年の動きはストアの書き込みごとにその場で見る。描画の後で見ると、再生が終わりに着いた最後の 1 コマが
// 「再生は止まっている」と読まれ、途中の年が積まれる。

import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import type { SessionStore } from '../state/store';

/** 途中の年を積まない、ひと続きの移動。 */
export const YEAR_RUN = {
  /** 時間軸のつまみの引き。 */
  Drag: 'drag',
  /** 年送りのボタンの長押し。 */
  Press: 'press',
  /** キーの押し続け。 */
  Key: 'key',
  /** 再生。 */
  Playback: 'playback',
} as const;

export type YearRun = (typeof YEAR_RUN)[keyof typeof YEAR_RUN];

const HISTORY_LIMIT = 50;

/** 押しながらほかの操作をするキー。押し続けても、ひと続きの移動ではない。 */
const MODIFIER_KEYS: ReadonlySet<string> = new Set(['Shift', 'Control', 'Alt', 'Meta']);

export interface YearHistory {
  /** ひと続きの移動の始まり。{@link YEAR_RUN.Drag} と {@link YEAR_RUN.Key} の終わりはここで見る。 */
  readonly beginRun: (run: YearRun) => void;
  readonly endRun: (run: YearRun) => void;
  /** 次に戻る時点。無ければ undefined。 */
  readonly previous: () => TimePoint | undefined;
  /** 次に戻る時点を捨てる（もう行けない年）。 */
  readonly dropPrevious: () => void;
  /** 直前の年の動きは「戻る」だった。その動きを積まず、戻った先を履歴から外す。 */
  readonly wentBack: () => void;
}

export function useYearHistory<S>(
  store: StoreApi<SessionStore<S>>,
  calendar: Calendar,
): YearHistory {
  const entries = useRef<readonly TimePoint[]>([]);
  /** 直前に年が動く前の {@link entries}。 */
  const entriesBeforeMove = useRef<readonly TimePoint[]>([]);
  const runs = useRef(new Set<YearRun>());
  /** いまのひと続きの移動で、始める前の時点をもう積んだか。 */
  const recorded = useRef(false);
  /** 年が動いた回数。 */
  const moves = useRef(0);

  const beginRun = useCallback((run: YearRun): void => {
    // 終わりの知らせが届かないまま同じ種類が始まったら、新しい移動として数える。
    runs.current.delete(run);
    // 2 つが重なったら（再生中につまみを引くなど）、全部が終わるまでを 1 回の移動とする。
    if (runs.current.size === 0) recorded.current = false;
    runs.current.add(run);
  }, []);
  const endRun = useCallback((run: YearRun): void => {
    runs.current.delete(run);
  }, []);

  useEffect(() => {
    let last = store.getState();
    return store.subscribe((state) => {
      const before = last;
      last = state;
      if (state.projectLoadNonce !== before.projectLoadNonce) {
        // 別の書類になった。前の書類でいた年も、読み込みが年を始まりへ戻した動きも、戻り先にしない（B534）。
        entries.current = [];
        recorded.current = false;
        return;
      }
      if (state.currentTime === before.currentTime) return;
      // 同じ時点を入れ直しただけなら、年は動いていない（B619）。
      if (compare(before.currentTime, state.currentTime, calendar) === 0) return;
      moves.current += 1;
      entriesBeforeMove.current = entries.current;
      if (runs.current.size > 0) {
        if (recorded.current) return;
        recorded.current = true;
      }
      // 引き戻した後などは、同じ時点がもう先頭にある。
      const top = entries.current.at(-1);
      if (top !== undefined && compare(top, before.currentTime, calendar) === 0) return;
      entries.current = [...entries.current, before.currentTime].slice(-HISTORY_LIMIT);
    });
  }, [store, calendar]);

  // つまみは、押した後どこで離しても引きが終わる。
  useEffect(() => {
    const release = (): void => { endRun(YEAR_RUN.Drag); };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('blur', release);
      release();
    };
  }, [endRun]);

  // キーを押し続けると、同じ打鍵が繰り返し届く。2 回目からを、最初の 1 回と同じ移動として数える。
  useEffect(() => {
    let heldCode: string | null = null;
    let movesAtPress = 0;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (MODIFIER_KEYS.has(e.key)) return;
      if (!e.repeat) {
        endRun(YEAR_RUN.Key);
        heldCode = e.code;
        movesAtPress = moves.current;
        return;
      }
      if (heldCode !== e.code || runs.current.has(YEAR_RUN.Key)) return;
      const alone = runs.current.size === 0;
      beginRun(YEAR_RUN.Key);
      if (alone) recorded.current = moves.current !== movesAtPress;
    };
    const release = (): void => {
      heldCode = null;
      endRun(YEAR_RUN.Key);
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code === heldCode) release();
    };
    // 年を動かすキーの処理より先に見る。
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', release);
      release();
    };
  }, [beginRun, endRun]);

  const previous = useCallback((): TimePoint | undefined => {
    // ひと続きの移動が元の年で終わったときは、表示中の時点が先頭に残っている。そこへは戻らない。
    const now = store.getState().currentTime;
    let top = entries.current.at(-1);
    while (top !== undefined && compare(top, now, calendar) === 0) {
      entries.current = entries.current.slice(0, -1);
      recorded.current = false;
      top = entries.current.at(-1);
    }
    return top;
  }, [store, calendar]);

  const dropPrevious = useCallback((): void => {
    entries.current = entries.current.slice(0, -1);
    recorded.current = false;
  }, []);

  const wentBack = useCallback((): void => {
    entries.current = entriesBeforeMove.current.slice(0, -1);
    recorded.current = false;
  }, []);

  return useMemo(
    () => ({ beginRun, endRun, previous, dropPrevious, wentBack }),
    [beginRun, endRun, previous, dropPrevious, wentBack],
  );
}
