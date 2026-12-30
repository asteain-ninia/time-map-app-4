// パネルのドラッグ。移動と解放は、ドラッグの間だけ `window` で聞く。

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  dragReducer,
  IDLE_DRAG,
  type DragState,
  type Point,
} from './drag';

export interface UseDragResult {
  readonly position: Point;
  /** 利用者が一度でもドラッグしたか。押しただけなら偽。 */
  readonly everMoved: boolean;
  readonly onPointerDown: (e: { clientX: number; clientY: number }) => void;
}

export function useDrag(
  initial: Point,
  /**
   * 位置をウィンドウ内に収める関数。ドラッグ中、離した後、ウィンドウサイズが
   * 変わったときのいずれでも適用する。`everMoved` は {@link UseDragResult.everMoved}。
   */
  clamp?: (position: Point, everMoved: boolean) => Point,
): UseDragResult {
  const [state, setState] = useState<DragState>(IDLE_DRAG);
  const positionRef = useRef<Point>(initial);
  const everMovedRef = useRef(false);
  if (state.status === 'dragging') {
    if (state.moved) everMovedRef.current = true;
    positionRef.current = clamp !== undefined ? clamp(state.position, everMovedRef.current) : state.position;
  }
  // 窓の大きさが変わったら、窓の中へ戻す。
  const [, setResizeTick] = useState(0);
  useEffect(() => {
    if (clamp === undefined) return undefined;
    const onResize = (): void => setResizeTick((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [clamp !== undefined]);
  if (clamp !== undefined && state.status !== 'dragging') {
    positionRef.current = clamp(positionRef.current, everMovedRef.current);
  }

  const onPointerDown = useCallback(
    (e: { clientX: number; clientY: number }) => {
      setState((s) =>
        dragReducer(s, {
          type: 'press',
          pointer: { x: e.clientX, y: e.clientY },
          panelPosition: positionRef.current,
        }),
      );
    },
    [],
  );

  useEffect(() => {
    if (state.status !== 'dragging') return;

    const onMove = (e: PointerEvent): void => {
      setState((s) => dragReducer(s, { type: 'move', pointer: { x: e.clientX, y: e.clientY } }));
    };
    const onUp = (): void => {
      setState((s) => dragReducer(s, { type: 'release' }));
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [state.status]);

  return {
    position: positionRef.current,
    everMoved: everMovedRef.current,
    onPointerDown,
  };
}
