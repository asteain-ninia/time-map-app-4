// 押し続けている間、送りを繰り返す。離す・領域外へ出る・中断・ウィンドウが非
// アクティブになる・コンポーネントがアンマウントされる、のいずれかで止める。

import { useCallback, useEffect, useRef, type PointerEvent } from 'react';

/** 繰り返しが始まるまでの時間と、間隔（ms）。 */
export const LONG_PRESS_DELAY_MS = 350;
export const LONG_PRESS_INTERVAL_MS = 120;

export interface LongPressHandlers {
  readonly onPointerDown: (e: PointerEvent) => void;
  readonly onPointerUp: () => void;
  readonly onPointerLeave: () => void;
  readonly onPointerCancel: () => void;
}

/**
 * 押したときに `action` を 1 回呼び、押している間は繰り返す。`onHoldChange` は、
 * 押したとき（最初の `action` より前）に真、終わったときに偽で呼ぶ。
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
    // 押した時点で 1 回。
    actionRef.current();
    delayRef.current = setTimeout(() => {
      intervalRef.current = setInterval(() => {
        actionRef.current();
      }, LONG_PRESS_INTERVAL_MS);
    }, LONG_PRESS_DELAY_MS);
  }, [stop]);

  // ウィンドウが裏へ回ると、離したことが届かないので、そこでも止める。
  useEffect(() => {
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('blur', stop);
      stop();
    };
  }, [stop]);

  return { onPointerDown: start, onPointerUp: stop, onPointerLeave: stop, onPointerCancel: stop };
}
