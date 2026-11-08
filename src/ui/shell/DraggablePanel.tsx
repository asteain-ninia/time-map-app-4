// UI layer (U20 / shell): the draggable floating-panel container (FR-112).
//
// The "器" for modal detail panels / floating panels: a header drag handle, a
// body slot for later units' content, and bring-to-front on press (z-order.ts).
// Dragging is driven by the pure reducer via useDrag (教訓 5.8). The panel is an
// INPUT-CAPTURING front layer (教訓 5.14): pointer events on it do NOT reach the
// map input layer behind it; the layering is expressed via z-index + an overlay
// the caller can place. Content is provided by later units (spec スコープ).

import { useCallback, useRef, type ReactNode } from 'react';

import { useDrag } from './useDrag';
import { clampPanelPosition, type Point } from './drag';
import { SHELL_TEXT } from './strings';

export interface DraggablePanelProps {
  /** Stable id used for z-order / front-most tracking. */
  readonly id: string;
  readonly title: string;
  readonly initialPosition: Point;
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
  const clamp = useCallback(
    (p: Point): Point =>
      clampPanelPosition(
        p,
        {
          width: panelRef.current?.offsetWidth ?? 0,
          headerHeight: headerRef.current?.offsetHeight ?? 0,
        },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    [],
  );
  const drag = useDrag(initialPosition, undefined, clamp);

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
        onPointerDown={(e) => drag.onPointerDown(e)}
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
