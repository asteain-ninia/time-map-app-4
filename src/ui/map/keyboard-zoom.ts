// キーボードズーム（表示 → 拡大 / 縮小、Ctrl+= / Ctrl+-）を算出する。
//
// ズームの算出にはホイールと同じく U17 の `zoomStepAtCursor`（倍率ステップと FR-10 のクランプ）を
// 使う。このモジュールが追加するのは次の 2 点だけである。
//
// - 基準点をカーソルではなく表示領域の中心にする。キーボード操作にはカーソルが無いためであり、
//   中心を固定すればキーを押し続けても視点が移動しない。
// - 1 回の押下をホイール {@link KEYBOARD_ZOOM_NOTCHES} ノッチ分の倍率にする。
//   独自の倍率定数は作らず、ホイールの 1 ノッチ倍率の整数乗を使う（単一真実源）。
//
// Electron 既定メニューの zoomIn と zoomOut のロールはページズームであり、CSS px の尺度そのものを
// 変えるため、FR-16 の座標対応と地図ズームの単一の真実源を壊す。
// 本アプリでは同じショートカットキーを地図ズームに割り当てており、app-menu.ts が既定メニューを
// 外すことでキー入力が届く。

import { WHEEL_ZOOM_FACTOR } from './PointerDispatcher';
import {
  zoomStepAtCursor,
  type Camera,
  type ScreenPoint,
  type Viewport,
  type ZoomRange,
} from '../../render';

/** 1 回の押下に相当するホイールノッチ数。1 ノッチだと変化が細かすぎるため 3 ノッチにする。 */
export const KEYBOARD_ZOOM_NOTCHES = 3;

export type ZoomDirection = 'in' | 'out';

/** 1 回の押下ぶんの倍率。`in` と `out` は互いに逆数であり、往復すると元の倍率に戻る。 */
export function keyboardZoomFactor(direction: ZoomDirection): number {
  const notches = direction === 'in' ? KEYBOARD_ZOOM_NOTCHES : -KEYBOARD_ZOOM_NOTCHES;
  return Math.pow(WHEEL_ZOOM_FACTOR, notches);
}

/** ズームの基準点となる表示領域の CSS px 中心。未計測（0×0）でも有限値を返す。 */
export function viewportCentre(viewport: Viewport): ScreenPoint {
  return { x: viewport.widthCss / 2, y: viewport.heightCss / 2 };
}

/**
 * キーボード 1 押下ぶんズームした新しいカメラを返す純粋関数。
 * `zoomStepAtCursor` の基準点不変条件により、中心の世界座標は変わらない。
 * `range` を渡せば FR-10 のクランプが適用される。
 */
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
