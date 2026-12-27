// U20 React component tests: draggable panel move + front-most (FR-112,
// 受け入れ基準 5).

/// <reference types="@testing-library/jest-dom" />

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { DraggablePanel } from './DraggablePanel';

describe('DraggablePanel (FR-112, 教訓 5.8)', () => {
  it('moves on header drag (press -> move -> release)', () => {
    render(
      <DraggablePanel id="p1" title="詳細" initialPosition={{ x: 100, y: 100 }} zIndex={1} />,
    );
    const panel = screen.getByTestId('panel-p1');
    const header = screen.getByTestId('panel-header-p1');

    fireEvent.pointerDown(header, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 150, clientY: 130 });
    expect(panel.style.left).toBe('150px');
    expect(panel.style.top).toBe('130px');

    fireEvent.pointerUp(window);
    // After release the position is retained (stateで保持) and drag ended.
    expect(panel.style.left).toBe('150px');
  });

  it('a press without movement (click-only path) ends cleanly', () => {
    render(
      <DraggablePanel id="p2" title="詳細" initialPosition={{ x: 10, y: 20 }} zIndex={1} />,
    );
    const header = screen.getByTestId('panel-header-p2');
    fireEvent.pointerDown(header, { clientX: 10, clientY: 20 });
    fireEvent.pointerUp(window);
    const panel = screen.getByTestId('panel-p2');
    expect(panel.style.left).toBe('10px');
    expect(panel.style.top).toBe('20px');
  });

  it('a press anywhere brings the panel to the front (前面化)', () => {
    const onFocusPanel = vi.fn();
    render(
      <DraggablePanel
        id="p3"
        title="詳細"
        initialPosition={{ x: 0, y: 0 }}
        zIndex={2}
        onFocusPanel={onFocusPanel}
      />,
    );
    fireEvent.pointerDown(screen.getByTestId('panel-p3'), { clientX: 0, clientY: 0 });
    expect(onFocusPanel).toHaveBeenCalledWith('p3');
  });

  it('applies the supplied z-index', () => {
    render(
      <DraggablePanel id="p4" title="詳細" initialPosition={{ x: 0, y: 0 }} zIndex={7} />,
    );
    expect(screen.getByTestId('panel-p4').style.zIndex).toBe('7');
  });

  it('close button invokes onClose with the id', () => {
    const onClose = vi.fn();
    render(
      <DraggablePanel
        id="p5"
        title="詳細"
        initialPosition={{ x: 0, y: 0 }}
        zIndex={1}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByLabelText('閉じる'));
    expect(onClose).toHaveBeenCalledWith('p5');
  });
});

describe('DraggablePanel — 窓の外へ出ない（4 回目の 1-9）', () => {
  it('窓の外まで引いても、見出しの一部が窓の中に残る', () => {
    render(
      <DraggablePanel id="pc" title="詳細" initialPosition={{ x: 100, y: 100 }} zIndex={1} />,
    );
    const panel = screen.getByTestId('panel-pc');
    fireEvent.pointerDown(screen.getByTestId('panel-header-pc'), { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 99999, clientY: 99999 });
    expect(parseFloat(panel.style.left)).toBeLessThan(window.innerWidth);
    expect(parseFloat(panel.style.top)).toBeLessThan(window.innerHeight);
    fireEvent.pointerUp(window);
    // 離したあとも窓の中。
    expect(parseFloat(panel.style.left)).toBeLessThan(window.innerWidth);
    // 引き戻せる（掴んだまま戻すと、窓の中の位置に付いてくる）。
    fireEvent.pointerDown(screen.getByTestId('panel-header-pc'), {
      clientX: parseFloat(panel.style.left),
      clientY: parseFloat(panel.style.top),
    });
    fireEvent.pointerMove(window, { clientX: 300, clientY: 200 });
    expect(parseFloat(panel.style.left)).toBeLessThan(window.innerWidth / 2);
  });

  it('窓が小さくなったら、窓の中へ戻す', () => {
    const original = window.innerWidth;
    render(
      <DraggablePanel id="pr" title="詳細" initialPosition={{ x: 900, y: 100 }} zIndex={1} />,
    );
    const panel = screen.getByTestId('panel-pr');
    expect(panel.style.left).toBe('900px');
    act(() => {
      Object.defineProperty(window, 'innerWidth', { value: 500, configurable: true, writable: true });
      window.dispatchEvent(new Event('resize'));
    });
    expect(parseFloat(panel.style.left)).toBeLessThan(500);
    Object.defineProperty(window, 'innerWidth', { value: original, configurable: true, writable: true });
  });
});

describe('DraggablePanel — 開いたときは丸ごと窓の中に置く', () => {
  function withPanelSize(width: number, height: number, run: () => void): void {
    const w = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    const h = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => width });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      // 見出しは 28px、パネル全体は `height`。
      get(this: HTMLElement) {
        return this.classList.contains('draggable-panel__header') ? 28 : height;
      },
    });
    try {
      run();
    } finally {
      if (w !== undefined) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', w);
      if (h !== undefined) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', h);
    }
  }

  it('決め打ちの位置では下へはみ出す板を、窓の下端に収まるところまで上げる', () => {
    withPanelSize(300, 400, () => {
      render(<DraggablePanel id="fit" title="確認" initialPosition={{ x: 100, y: window.innerHeight - 100 }} zIndex={1} />);
      const panel = screen.getByTestId('panel-fit');
      expect(parseFloat(panel.style.top)).toBe(window.innerHeight - 400);
      expect(parseFloat(panel.style.left)).toBe(100);
    });
  });

  it('中央に置くパネルは、窓の大きさと中身の大きさが変わっても中央に置く。引いた後は動かさない', () => {
    const original = window.innerWidth;
    const board = <DraggablePanel id="mid" title="確認" initialPosition="center" zIndex={1} />;
    const at = () => {
      const { left, top } = screen.getByTestId('panel-mid').style;
      return [parseFloat(left), parseFloat(top)];
    };
    try {
      withPanelSize(300, 200, () => {
        render(board);
        expect(at()).toEqual([(window.innerWidth - 300) / 2, (window.innerHeight - 200) / 2]);
        act(() => {
          Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true, writable: true });
          window.dispatchEvent(new Event('resize'));
        });
        expect(at()).toEqual([250, (window.innerHeight - 200) / 2]);
        fireEvent.pointerDown(screen.getByTestId('panel-header-mid'), { clientX: 300, clientY: 300 });
        fireEvent.pointerMove(window, { clientX: 340, clientY: 300 });
        fireEvent.pointerUp(window);
        expect(at()).toEqual([290, (window.innerHeight - 200) / 2]);
      });
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: original, configurable: true, writable: true });
    }
  });

  it('利用者が見出しを掴んだ後は、窓の端へはみ出す位置にも置ける（見出しの一部が残れば良い）', () => {
    withPanelSize(300, 400, () => {
      render(<DraggablePanel id="grab" title="確認" initialPosition={{ x: 100, y: 100 }} zIndex={1} />);
      const panel = screen.getByTestId('panel-grab');
      fireEvent.pointerDown(screen.getByTestId('panel-header-grab'), { clientX: 100, clientY: 100 });
      fireEvent.pointerMove(window, { clientX: 100, clientY: window.innerHeight - 50 });
      fireEvent.pointerUp(window);
      expect(parseFloat(panel.style.top)).toBeGreaterThan(window.innerHeight - 400);
    });
  });

  it('見出しを押しただけ（動かしていない）の板は、中身が増えても丸ごと窓の中へ置き直す（B314）', () => {
    const board = (): JSX.Element => (
      <DraggablePanel id="press" title="詳細" initialPosition={{ x: 100, y: 100 }} zIndex={1} />
    );
    let rerender: (ui: JSX.Element) => void = () => undefined;
    withPanelSize(300, 200, () => {
      rerender = render(board()).rerender;
      fireEvent.pointerDown(screen.getByTestId('panel-header-press'), { clientX: 110, clientY: 110 });
      // 手の震えほどの動き（`DRAG_THRESHOLD_PX` 未満）は、引いたうちに数えない。
      fireEvent.pointerMove(window, { clientX: 111, clientY: 110 });
      fireEvent.pointerUp(window);
    });
    const grown = window.innerHeight - 50;
    withPanelSize(300, grown, () => {
      rerender(board());
      expect(parseFloat(screen.getByTestId('panel-press').style.top)).toBe(window.innerHeight - grown);
    });
  });

  it('一度引いた板は、その後に見出しを押しただけでも、引いた先に置いたまま（B314）', () => {
    withPanelSize(300, 400, () => {
      render(<DraggablePanel id="kept" title="詳細" initialPosition={{ x: 100, y: 100 }} zIndex={1} />);
      const header = screen.getByTestId('panel-header-kept');
      const panel = screen.getByTestId('panel-kept');
      fireEvent.pointerDown(header, { clientX: 100, clientY: 100 });
      fireEvent.pointerMove(window, { clientX: 100, clientY: window.innerHeight - 50 });
      fireEvent.pointerUp(window);
      const placed = panel.style.top;
      fireEvent.pointerDown(header, { clientX: 100, clientY: window.innerHeight - 50 });
      fireEvent.pointerUp(window);
      expect(panel.style.top).toBe(placed);
    });
  });
});
