// UI layer (U20 / shell): trailing throttle for high-frequency events (NFR 5.1).
//
// Pure / DOM-free here so it unit-tests without a layout engine (教訓 5.41).

/**
 * A trailing-edge throttle: at most one call per `intervalMs`, and the last
 * call in a burst is always delivered (so the final resize size is never
 * dropped, NFR 5.1). Time and timers are injected so the throttle is fully
 * deterministic in tests (教訓 5.41).
 */
export interface ThrottleClock {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

/**
 * A trailing throttle handle: callable, plus {@link Throttled.cancel} to drop a
 * still-pending trailing call.
 */
export interface Throttled<A extends unknown[]> {
  (...args: A): void;
  /**
   * Discard the pending trailing call (and its timer) WITHOUT invoking it. Needed
   * whenever the reason for the last call can END before the trailing edge fires: the
   * status-bar cursor readout publishes on pointermove but the pointer can LEAVE the map
   * inside the interval, and a trailing call landing after that leave would resurrect a
   * coordinate for a cursor that is no longer there (a discarded value, not a dropped
   * one — 教訓 5.2 全経路で破棄). Idempotent; the throttle stays usable afterwards.
   */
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
    // Within the interval: remember the latest args, schedule the trailing call.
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

/** The default browser-backed clock (used by the React hook, not by tests). */
export const BROWSER_CLOCK: ThrottleClock = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};
