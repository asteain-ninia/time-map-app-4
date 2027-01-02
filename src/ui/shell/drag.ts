// ドラッグの状態の移り変わり。動かさずに離したときも、離せば必ず元の状態に戻る。

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type DragState =
  | { readonly status: 'idle' }
  | {
      readonly status: 'dragging';
      /** 押し始めたポインタの位置。 */
      readonly origin: Point;
      /** 押し始めたときのパネルの位置。 */
      readonly startPosition: Point;
      /** いまのパネルの位置。 */
      readonly position: Point;
      /** しきい値を超えて動いたか。 */
      readonly moved: boolean;
    };

export const IDLE_DRAG: DragState = { status: 'idle' };

export type DragEvent =
  | { readonly type: 'press'; readonly pointer: Point; readonly panelPosition: Point }
  | { readonly type: 'move'; readonly pointer: Point }
  | { readonly type: 'release' };

/** ドラッグとみなす移動量（px）。 */
export const DRAG_THRESHOLD_PX = 3;

/** 順序の合わないイベント（押していないのに動く・離す）は無視する。 */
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
      return IDLE_DRAG;
    default: {
      const _never: never = event;
      return _never;
    }
  }
}

/** パネルを窓の中央に置く位置。大きさの分からない（0 以下の）向きは 0。 */
export function centeredPanelPosition(
  panel: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
): Point {
  const along = (view: number, size: number): number => (view > 0 && size > 0 ? Math.round((view - size) / 2) : 0);
  return { x: along(viewport.width, panel.width), y: along(viewport.height, panel.height) };
}

/** フローティングパネルの見出しが、ウィンドウの端から最低限ウィンドウ内に残る幅（px。4 回目の 1-9）。 */
export const PANEL_MIN_VISIBLE_PX = 48;

/**
 * パネルの見出しの一部が、必ずウィンドウの中に残る位置へ収める。大きさが分からない（0 以下の）
 * 方向は制限しない。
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
 * 開いたばかりのパネルを、入るなら丸ごとウィンドウの中に置く。入らない向きは左端・上端を
 * ウィンドウに合わせ、見出しと閉じるボタンを残す。大きさが分からない（0 以下の）向きは動かさない。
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
