// 見出しをドラッグして動かせるパネル（FR-112）。地図より上に重なり、パネルの上の操作は地図へ
// 届かない。

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { useDrag } from './useDrag';
import { centeredPanelPosition, clampPanelPosition, fitPanelInViewport, type Point } from './drag';
import { SHELL_TEXT } from './strings';

export interface DraggablePanelProps {
  readonly id: string;
  readonly title: string;
  /**
   * 開いたときの位置。`'center'` はウィンドウの中央で、利用者がドラッグするまで、
   * 大きさが変わっても中央へ置き直す。
   */
  readonly initialPosition: Point | 'center';
  readonly zIndex: number;
  readonly onFocusPanel?: (id: string) => void;
  readonly onClose?: (id: string) => void;
  readonly children?: ReactNode;
}

export function DraggablePanel(props: DraggablePanelProps): JSX.Element {
  const { id, title, initialPosition, zIndex, onFocusPanel, onClose, children } = props;
  // ウィンドウの外までドラッグして戻せなくなるのを防ぐ（4 回目の 1-9）。見出しの一部はウィンドウ
  // 内に残す。
  const panelRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const centered = initialPosition === 'center';
  // 利用者がドラッグするまでは、パネル全体をウィンドウに収める。ドラッグした後は、見出しの一部が
  // 残る範囲に制限するだけにする。見出しを押しただけではドラッグと数えない（数えると、後で中身が
  // 増えたときに下端が外へ出る）。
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
  const drag = useDrag(initialPosition === 'center' ? { x: 0, y: 0 } : initialPosition, clamp);
  // 最初の描画では大きさが分からないので、描画の直後に測って置き直す。位置で幅と高さが
  // 変わりうるので、位置が変わらなくなるまで繰り返す。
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
