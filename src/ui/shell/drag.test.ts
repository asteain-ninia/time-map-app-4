// U20 pure-logic tests: the drag state machine on ALL paths (教訓 5.8,
// 受け入れ基準 5).

import { describe, expect, it } from 'vitest';

import {
  IDLE_DRAG,
  PANEL_MIN_VISIBLE_PX,
  clampPanelPosition,
  dragReducer,
  fitPanelInViewport,
  wasClick,
  type DragState,
} from './drag';

const at = (x: number, y: number) => ({ x, y });

describe('dragReducer (教訓 5.8: 全パスで開始・更新・終了)', () => {
  it('press enters dragging with origin recorded', () => {
    const s = dragReducer(IDLE_DRAG, {
      type: 'press',
      pointer: at(10, 10),
      panelPosition: at(100, 100),
    });
    expect(s.status).toBe('dragging');
    if (s.status === 'dragging') {
      expect(s.position).toEqual(at(100, 100));
      expect(s.moved).toBe(false);
    }
  });

  it('move past threshold flips moved and tracks position', () => {
    let s: DragState = dragReducer(IDLE_DRAG, {
      type: 'press',
      pointer: at(0, 0),
      panelPosition: at(50, 50),
    });
    s = dragReducer(s, { type: 'move', pointer: at(20, 5) });
    expect(s.status).toBe('dragging');
    if (s.status === 'dragging') {
      expect(s.moved).toBe(true);
      expect(s.position).toEqual(at(70, 55));
    }
  });

  it('a tiny move under threshold does NOT count as a drag', () => {
    let s: DragState = dragReducer(IDLE_DRAG, {
      type: 'press',
      pointer: at(0, 0),
      panelPosition: at(0, 0),
    });
    s = dragReducer(s, { type: 'move', pointer: at(1, 1) });
    expect(s.status === 'dragging' && s.moved).toBe(false);
  });

  it('release ALWAYS clears to idle — drag path', () => {
    let s: DragState = dragReducer(IDLE_DRAG, {
      type: 'press',
      pointer: at(0, 0),
      panelPosition: at(0, 0),
    });
    s = dragReducer(s, { type: 'move', pointer: at(40, 40) });
    s = dragReducer(s, { type: 'release' });
    expect(s).toEqual(IDLE_DRAG);
  });

  it('release ALWAYS clears to idle — click-only path (no move, 教訓 5.8)', () => {
    let s: DragState = dragReducer(IDLE_DRAG, {
      type: 'press',
      pointer: at(5, 5),
      panelPosition: at(0, 0),
    });
    // The click path: detect it BEFORE release clears the state.
    expect(wasClick(s)).toBe(true);
    s = dragReducer(s, { type: 'release' });
    expect(s).toEqual(IDLE_DRAG);
  });

  it('move/release while idle are no-ops (lost pointer-up never sticks)', () => {
    expect(dragReducer(IDLE_DRAG, { type: 'move', pointer: at(1, 1) })).toEqual(IDLE_DRAG);
    expect(dragReducer(IDLE_DRAG, { type: 'release' })).toEqual(IDLE_DRAG);
  });

  it('wasClick is false once a real drag occurred', () => {
    let s: DragState = dragReducer(IDLE_DRAG, {
      type: 'press',
      pointer: at(0, 0),
      panelPosition: at(0, 0),
    });
    s = dragReducer(s, { type: 'move', pointer: at(50, 0) });
    expect(wasClick(s)).toBe(false);
  });
});

// バグ狩り 2026-11-08-4 の 1-9: 浮かぶパネルを窓の外まで引けて、見出しも閉じるボタンも掴めなくなった。
describe('clampPanelPosition（見出しの一部を窓の中に残す。4 回目の 1-9）', () => {
  const viewport = { width: 1280, height: 800 };
  const panel = { width: 360, headerHeight: 28 };

  it('窓の中なら動かさない', () => {
    expect(clampPanelPosition({ x: 100, y: 120 }, panel, viewport)).toEqual({ x: 100, y: 120 });
  });

  it('右下へ大きく引いても、見出しの一部が窓の中に残る', () => {
    const p = clampPanelPosition({ x: 2904, y: 1904 }, panel, viewport);
    expect(p.x).toBeLessThanOrEqual(viewport.width - PANEL_MIN_VISIBLE_PX);
    expect(p.y).toBeLessThanOrEqual(viewport.height - panel.headerHeight);
  });

  it('左上へ引いても、上へは出ず、左は見出しの一部が残る', () => {
    const p = clampPanelPosition({ x: -5000, y: -300 }, panel, viewport);
    expect(p.y).toBe(0);
    expect(p.x + panel.width).toBeGreaterThanOrEqual(PANEL_MIN_VISIBLE_PX);
  });

  it('大きさが分からない（0）ときは、分からない向きを縛らない', () => {
    expect(clampPanelPosition({ x: -50, y: 10 }, { width: 0, headerHeight: 0 }, viewport)).toEqual({
      x: -50,
      y: 10,
    });
  });
});

describe('fitPanelInViewport（開いたばかりの板を丸ごと窓の中に置く）', () => {
  const viewport = { width: 800, height: 600 };

  it('入っていればそのまま', () => {
    expect(fitPanelInViewport({ x: 420, y: 100 }, { width: 348, height: 300 }, viewport)).toEqual({ x: 420, y: 100 });
  });

  it('下へはみ出すぶんだけ上へ寄せる（保存の前の確認の板: y=260 で高さ 343 は 600 の窓に入らない）', () => {
    expect(fitPanelInViewport({ x: 420, y: 260 }, { width: 348, height: 343 }, viewport)).toEqual({ x: 420, y: 257 });
  });

  it('右へはみ出すぶんだけ左へ寄せる', () => {
    expect(fitPanelInViewport({ x: 500, y: 0 }, { width: 520, height: 100 }, viewport)).toEqual({ x: 280, y: 0 });
  });

  it('窓より大きい向きは、左端・上端を窓に合わせる（見出しを窓の中に残す）', () => {
    expect(fitPanelInViewport({ x: 100, y: 200 }, { width: 900, height: 700 }, viewport)).toEqual({ x: 0, y: 0 });
  });

  it('大きさの分からない向きは動かさない', () => {
    expect(fitPanelInViewport({ x: 2000, y: 2000 }, { width: 0, height: 0 }, viewport)).toEqual({ x: 2000, y: 2000 });
  });
});
