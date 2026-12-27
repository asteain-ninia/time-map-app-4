// UI layer (U20 / shell): the drag state machine (FR-112, 教訓 5.8).
//
// 教訓 5.8「押下→移動→解放シーケンスを全パスで保証する」: a draggable panel must
// start / update / end correctly on BOTH the drag path (pointer moved) and the
// click path (pointer pressed then released without moving). State set on press
// is ALWAYS cleared on release. This module is a PURE reducer over pointer
// events so every path — including "no movement" — is unit-tested without the
// DOM (受け入れ基準 5; 教訓 5.41).

/** A 2D point in screen pixels. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** The drag state: either idle, or active with the origin + accumulated offset. */
export type DragState =
  | { readonly status: 'idle' }
  | {
      readonly status: 'dragging';
      /** Pointer position where the press began. */
      readonly origin: Point;
      /** Panel position when the press began. */
      readonly startPosition: Point;
      /** Current panel position (startPosition + pointer delta). */
      readonly position: Point;
      /** True once the pointer has moved past the threshold (a real drag). */
      readonly moved: boolean;
    };

export const IDLE_DRAG: DragState = { status: 'idle' };

/** Pointer events the reducer understands. */
export type DragEvent =
  | { readonly type: 'press'; readonly pointer: Point; readonly panelPosition: Point }
  | { readonly type: 'move'; readonly pointer: Point }
  | { readonly type: 'release' };

/** Default movement threshold (px) before a press is considered a drag. */
export const DRAG_THRESHOLD_PX = 3;

/**
 * The pure drag reducer. Guarantees the full sequence on every path:
 *   - press: enters `dragging` with the origin recorded (state SET on press).
 *   - move: updates `position`; flips `moved` once past the threshold.
 *   - release: ALWAYS returns to `idle` (state CLEARED on release), whether or
 *     not any movement occurred (the click-only path, 教訓 5.8).
 * Out-of-sequence events (e.g. move/release while idle) are no-ops, so a lost
 * pointer-up never leaves the panel stuck in a half-dragged state.
 */
export function dragReducer(
  state: DragState,
  event: DragEvent,
  threshold: number = DRAG_THRESHOLD_PX,
): DragState {
  switch (event.type) {
    case 'press':
      return {
        status: 'dragging',
        origin: event.pointer,
        startPosition: event.panelPosition,
        position: event.panelPosition,
        moved: false,
      };
    case 'move': {
      if (state.status !== 'dragging') return state;
      const dx = event.pointer.x - state.origin.x;
      const dy = event.pointer.y - state.origin.y;
      const moved = state.moved || Math.abs(dx) >= threshold || Math.abs(dy) >= threshold;
      return {
        ...state,
        position: { x: state.startPosition.x + dx, y: state.startPosition.y + dy },
        moved,
      };
    }
    case 'release':
      // ALWAYS clear (教訓 5.8). The click-only path (no move) lands here too.
      return IDLE_DRAG;
    default: {
      const _never: never = event;
      return _never;
    }
  }
}

/**
 * Whether a completed press-release was a click (no movement) rather than a
 * drag. Computed from the LAST dragging state captured before release, so a
 * caller can distinguish "clicked the panel" from "dragged the panel" — both
 * paths end idle, but only one is a click (教訓 5.8: 全パスを区別して扱う).
 */
export function wasClick(lastDragging: DragState): boolean {
  return lastDragging.status === 'dragging' && !lastDragging.moved;
}

/** パネルを窓の中央に置く位置。大きさの分からない（0 以下の）向きは 0。 */
export function centeredPanelPosition(
  panel: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
): Point {
  const along = (view: number, size: number): number => (view > 0 && size > 0 ? Math.round((view - size) / 2) : 0);
  return { x: along(viewport.width, panel.width), y: along(viewport.height, panel.height) };
}

/** 浮かぶパネルの見出しが、窓の端から最低これだけは窓の中に残る（px。4 回目の 1-9）。 */
export const PANEL_MIN_VISIBLE_PX = 48;

/**
 * 浮かぶパネルの位置を **窓の中に収める**（バグ狩り 2026-11-08-4 の 1-9。窓の外まで引けて、見出しも
 * 閉じるボタンも掴めなくなった）。見出しの一部は必ず窓の中に残す: 上は窓の上端、下は見出しの高さ、
 * 右は {@link PANEL_MIN_VISIBLE_PX}、左はパネルの右端がそれだけ窓に残るところまで。パネルの大きさや
 * 窓の大きさが分からない（0 以下）向きは縛らない。
 */
export function clampPanelPosition(
  position: Point,
  panel: { readonly width: number; readonly headerHeight: number },
  viewport: { readonly width: number; readonly height: number },
): Point {
  let { x, y } = position;
  if (viewport.width > 0) {
    x = Math.min(x, viewport.width - PANEL_MIN_VISIBLE_PX);
    if (panel.width > 0) x = Math.max(x, PANEL_MIN_VISIBLE_PX - panel.width);
  }
  if (viewport.height > 0) {
    y = Math.min(y, viewport.height - Math.max(panel.headerHeight, 1));
  }
  y = Math.max(y, 0);
  return { x, y };
}

/**
 * 開いたばかりのパネルを、**入るなら丸ごと窓の中に置く**。右と下へはみ出すぶんだけ左と上へ寄せ、
 * それでも入らない向きは左端・上端を窓に合わせる（見出しと閉じるボタンを窓の中に残す）。大きさの
 * 分からない（0 以下の）向きは動かさない。
 *
 * パネルの置き場所は各板が決め打ちで渡す（例: 保存の前の確認の板は y=260）ので、小さな窓（800×600）で
 * 中身の多い板を開くと、確定の列が窓の下へ出て届かなかった（保存の前の確認の板で、行が 2 つになったとき）。
 * {@link clampPanelPosition} は利用者が引いた先を縛る（見出しの一部が残れば良い）ので、それとは別に置く。
 */
export function fitPanelInViewport(
  position: Point,
  panel: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
): Point {
  let { x, y } = position;
  if (viewport.width > 0 && panel.width > 0) x = Math.max(0, Math.min(x, viewport.width - panel.width));
  if (viewport.height > 0 && panel.height > 0) y = Math.max(0, Math.min(y, viewport.height - panel.height));
  return { x, y };
}
