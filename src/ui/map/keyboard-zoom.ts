// キーボードの拡大・縮小（Ctrl+=・Ctrl+-）。計算はホイールと同じ `zoomStepAtCursor` を使い、次の
// 2 つだけが違う。
//
// - 基準は画面の中心（カーソルが無いため）。
// - 1 回でホイール {@link KEYBOARD_ZOOM_NOTCHES} 目盛り分を動かす。
//
// Electron の既定のメニューが持つページのズームは使わない。CSS px の尺度が変わり、座標の対応が
// 壊れる。app-menu.ts が既定のメニューを外しているので、キーがここへ届く。

import { WHEEL_ZOOM_FACTOR } from './PointerDispatcher';
import {
  zoomStepAtCursor,
  type Camera,
  type ScreenPoint,
  type Viewport,
  type ZoomRange,
} from '../../render';

/** 1 目盛りだと変化が細かすぎる。 */
export const KEYBOARD_ZOOM_NOTCHES = 3;

export type ZoomDirection = 'in' | 'out';

/** 1 回分の倍率。拡大と縮小は逆数なので、往復すると元に戻る。 */
export function keyboardZoomFactor(direction: ZoomDirection): number {
  const notches = direction === 'in' ? KEYBOARD_ZOOM_NOTCHES : -KEYBOARD_ZOOM_NOTCHES;
  return Math.pow(WHEEL_ZOOM_FACTOR, notches);
}

/** ズームの基準点となる表示領域の CSS px 中心。未計測（0×0）でも有限値を返す。 */
export function viewportCentre(viewport: Viewport): ScreenPoint {
  return { x: viewport.widthCss / 2, y: viewport.heightCss / 2 };
}

/** 1 回分ズームしたカメラを返す。中心の位置は変わらない。`range` で範囲を制限する。 */
export function keyboardZoomCamera(
  camera: Camera,
  viewport: Viewport,
  direction: ZoomDirection,
  range?: ZoomRange,
): Camera {
  return zoomStepAtCursor(
    camera,
    viewport,
    viewportCentre(viewport),
    keyboardZoomFactor(direction),
    range,
  );
}
