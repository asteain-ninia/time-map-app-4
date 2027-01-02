// 右クリックメニューをウィンドウ内に収める。ウィンドウより高いメニューは CSS の `max-height` で
// 収まるので、ここでは位置だけを決める。

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';

/** メニューと窓の端との余白（px）。CSS の `max-height: calc(100vh - 8px)` と対になる。 */
export const MENU_WINDOW_MARGIN = 4;

export type MenuOpenDirection = 'down' | 'up';

export interface FitMenuInput {
  /** 押した位置（窓の座標）。 */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly windowWidth: number;
  readonly windowHeight: number;
  /** `up` は押した位置の上へ開く（窓の下端に居る時刻レール）。 */
  readonly direction: MenuOpenDirection;
}

export interface MenuPosition {
  readonly left: number;
  readonly top: number;
}

/** 収めた左上の位置。入り切らない向きは上端・左端を優先する。 */
export function fitMenuInWindow(input: FitMenuInput): MenuPosition {
  const { x, y, width, height, windowWidth, windowHeight, direction } = input;
  const wantTop = direction === 'up' ? y - height : y;
  const maxLeft = windowWidth - width - MENU_WINDOW_MARGIN;
  const maxTop = windowHeight - height - MENU_WINDOW_MARGIN;
  return {
    left: Math.max(MENU_WINDOW_MARGIN, Math.min(x, maxLeft)),
    top: Math.max(MENU_WINDOW_MARGIN, Math.min(wantTop, maxTop)),
  };
}

export interface MenuInWindow {
  readonly ref: RefObject<HTMLUListElement>;
  readonly style: CSSProperties;
}

/** 描いた後、見える前に実寸を測って置き直す。 */
export function useMenuInWindow(x: number, y: number, direction: MenuOpenDirection = 'down'): MenuInWindow {
  const ref = useRef<HTMLUListElement>(null);
  const [position, setPosition] = useState<MenuPosition>({ left: x, top: y });

  const place = useCallback(() => {
    const menu = ref.current;
    if (menu === null) return;
    const box = menu.getBoundingClientRect();
    const next = fitMenuInWindow({
      x,
      y,
      width: box.width,
      height: box.height,
      windowWidth: window.innerWidth,
      windowHeight: window.innerHeight,
      direction,
    });
    setPosition((prev) => (prev.left === next.left && prev.top === next.top ? prev : next));
  }, [x, y, direction]);

  // 依存配列を指定しない。開いている間に項目の数が変わり、高さも変わることがある。
  useLayoutEffect(place);

  useEffect(() => {
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [place]);

  return { ref, style: { position: 'fixed', left: position.left, top: position.top } };
}
