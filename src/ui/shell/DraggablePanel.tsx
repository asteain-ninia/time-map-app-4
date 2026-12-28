// UI layer (U20 / shell): the draggable floating-panel container (FR-112).
//
// The "器" for modal detail panels / floating panels: a header drag handle, a
// body slot for later units' content, and bring-to-front on press (z-order.ts).
// Dragging is driven by the pure reducer via useDrag (教訓 5.8). The panel is an
// INPUT-CAPTURING front layer (教訓 5.14): pointer events on it do NOT reach the
// map input layer behind it; the layering is expressed via z-index + an overlay
// the caller can place. Content is provided by later units (spec スコープ).

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { useDrag } from './useDrag';
import { centeredPanelPosition, clampPanelPosition, fitPanelInViewport, type Point } from './drag';
import { SHELL_TEXT } from './strings';

export interface DraggablePanelProps {
  /** Stable id used for z-order / front-most tracking. */
  readonly id: string;
  readonly title: string;
  /**
   * 開いたときの配置位置。`'center'` はウィンドウの中央で、利用者がドラッグするまで、ウィンドウや中身の大きさが
   * 変わっても中央に配置し直す。
   */
  readonly initialPosition: Point | 'center';
  /** CSS z-index derived from the z-order model (front-most = highest). */
  readonly zIndex: number;
  /** Bring this panel to the front (called on header press). */
  readonly onFocusPanel?: (id: string) => void;
  readonly onClose?: (id: string) => void;
  readonly children?: ReactNode;
}

export function DraggablePanel(props: DraggablePanelProps): JSX.Element {
  const { id, title, initialPosition, zIndex, onFocusPanel, onClose, children } = props;
  // 窓の外まで引けて戻せなくなるのを防ぐ（4 回目の 1-9）。見出しの一部は窓の中に残す。
  const panelRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const centered = initialPosition === 'center';
  // 利用者がパネルをドラッグするまでは、パネル全体をウィンドウ内に収める（`fitPanelInViewport`）。
  // ドラッグした後は、移動先を見出しの一部が残る範囲に制限するだけにする（ウィンドウの端へ寄せて置く操作を
  // 妨げない）。見出しを押しただけではドラッグした扱いにしない。ドラッグ扱いにすると、その後に中身が増えた
  // パネルの下端がウィンドウの外へ出てしまう。
  const clamp = useCallback((p: Point, everMoved: boolean): Point => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const panel = panelRef.current;
    const size = { width: panel?.offsetWidth ?? 0, height: panel?.offsetHeight ?? 0 };
    const kept = clampPanelPosition(
      centered && !everMoved ? centeredPanelPosition(size, viewport) : p,
      { width: size.width, headerHeight: headerRef.current?.offsetHeight ?? 0 },
      viewport,
    );
    if (everMoved) return kept;
    return fitPanelInViewport(kept, size, viewport);
  }, [centered]);
  const drag = useDrag(initialPosition === 'center' ? { x: 0, y: 0 } : initialPosition, undefined, clamp);
  // 最初の描画ではパネルの大きさがまだ測れない（`ref` が付く前）。描画直後に計測し、ウィンドウ内に収まる位置へ
  // 配置し直す（画面に表示される前なので、ちらつかない）。位置を変えると幅が変わって高さも変わり得るため、
  // 位置が変わらなくなるまで繰り返す（寄せるだけで広げないので、数回で止まる）。
  const [, setPlaced] = useState(0);
  useLayoutEffect(() => {
    if (drag.everMoved) return;
    const fitted = clamp(drag.position, false);
    if (fitted.x !== drag.position.x || fitted.y !== drag.position.y) setPlaced((n) => n + 1);
  });

  return (
    <div
      ref={panelRef}
      className="draggable-panel"
      data-testid={`panel-${id}`}
      data-panel-id={id}
      style={{
        position: 'absolute',
        left: drag.position.x,
        top: drag.position.y,
        zIndex,
      }}
      // A press anywhere on the panel brings it to the front (前面化, FR-112).
      onPointerDownCapture={() => onFocusPanel?.(id)}
    >
      <div
        ref={headerRef}
        className="draggable-panel__header"
        data-testid={`panel-header-${id}`}
        onPointerDown={drag.onPointerDown}
      >
        <span className="draggable-panel__title">{title}</span>
        {onClose !== undefined && (
          <button
            type="button"
            className="draggable-panel__close"
            aria-label={SHELL_TEXT.panelCloseAriaLabel}
            onClick={() => onClose(id)}
          >
            ×
          </button>
        )}
      </div>
      <div className="draggable-panel__body">{children}</div>
    </div>
  );
}
