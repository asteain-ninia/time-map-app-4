// UI layer (U21 / timeline): press-and-hold repeat hook for step buttons.
//
// FR-68: 長押しで連続ステップ. The repeat timer is started on pointer-down and
// MUST be cleared on pointer-up, pointer-leave, pointer-cancel, window blur, and unmount (教訓 5.2 / 5.8: 押
// 下で立てた状態は全パスで解除, 残留させない). A single immediate invocation
// fires on press so a plain click (押下→解放, no hold) still steps once.

import { useCallback, useEffect, useRef, type PointerEvent } from 'react';

/** Delay before auto-repeat begins, then the repeat interval (ms). */
export const LONG_PRESS_DELAY_MS = 350;
export const LONG_PRESS_INTERVAL_MS = 120;

export interface LongPressHandlers {
  readonly onPointerDown: (e: PointerEvent) => void;
  readonly onPointerUp: () => void;
  readonly onPointerLeave: () => void;
  readonly onPointerCancel: () => void;
}

/**
 * Returns pointer handlers that invoke `action` once immediately on press, then
 * repeatedly while held. All timers are torn down on release / leave / unmount.
 * `onHoldChange` は、押したとき（最初の `action` より前）に真、終わったときに偽で 1 回ずつ呼ぶ。
 */
export function useLongPress(
  action: () => void,
  onHoldChange: (held: boolean) => void,
): LongPressHandlers {
  const actionRef = useRef(action);
  actionRef.current = action;
  const onHoldChangeRef = useRef(onHoldChange);
  onHoldChangeRef.current = onHoldChange;
  const heldRef = useRef(false);

  const delayRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stop = useCallback(() => {
    if (delayRef.current !== null) {
      clearTimeout(delayRef.current);
      delayRef.current = null;
    }
    if (intervalRef.current !== null) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    // ボタンの上を通り過ぎただけでも pointerleave は来る。
    if (!heldRef.current) return;
    heldRef.current = false;
    onHoldChangeRef.current(false);
  }, []);

  const start = useCallback((e: PointerEvent) => {
    // 右クリックと中ボタンでは動かさない。
    if (e.button !== 0) return;
    stop();
    heldRef.current = true;
    onHoldChangeRef.current(true);
    // Immediate single step (covers plain click without a hold).
    actionRef.current();
    delayRef.current = setTimeout(() => {
      intervalRef.current = setInterval(() => {
        actionRef.current();
      }, LONG_PRESS_INTERVAL_MS);
    }, LONG_PRESS_DELAY_MS);
  }, [stop]);

  // Discard residual timers on unmount (教訓 5.2).
  // 押したまま窓が裏へ回ると、離した知らせは届かない。そこでも止める。
  useEffect(() => {
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('blur', stop);
      stop();
    };
  }, [stop]);

  return { onPointerDown: start, onPointerUp: stop, onPointerLeave: stop, onPointerCancel: stop };
}
