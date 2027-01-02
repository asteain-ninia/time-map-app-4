// 頻繁なイベントの間引き。

export interface ThrottleClock {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

/** 間引いた関数。`intervalMs` に 1 回まで呼び出し、連続した呼び出しの最後の 1 回は必ず実行する。 */
export interface Throttled<A extends unknown[]> {
  (...args: A): void;
  /** 待機中の最後の呼び出しを、実行せずに破棄する。カーソルが地図から出た後に古い座標が表示されるのを防ぐ。 */
  cancel: () => void;
}

export function throttleTrailing<A extends unknown[]>(
  fn: (...args: A) => void,
  intervalMs: number,
  clock: ThrottleClock,
): Throttled<A> {
  let lastRun = Number.NEGATIVE_INFINITY;
  let timer: unknown = null;
  let pending: A | null = null;

  const invoke = (args: A): void => {
    lastRun = clock.now();
    fn(...args);
  };

  const throttled = (...args: A): void => {
    const elapsed = clock.now() - lastRun;
    if (elapsed >= intervalMs) {
      if (timer !== null) {
        clock.clearTimer(timer);
        timer = null;
      }
      pending = null;
      invoke(args);
      return;
    }
    pending = args;
    if (timer === null) {
      timer = clock.setTimer(() => {
        timer = null;
        if (pending !== null) {
          const a = pending;
          pending = null;
          invoke(a);
        }
      }, intervalMs - elapsed);
    }
  };

  throttled.cancel = (): void => {
    pending = null;
    if (timer !== null) {
      clock.clearTimer(timer);
      timer = null;
    }
  };

  return throttled;
}

export const BROWSER_CLOCK: ThrottleClock = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};
