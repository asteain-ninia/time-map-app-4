// パンの計算。押した位置で掴んだ地点がポインターの下に留まるように、カメラの中心を動かす（FR-09）。
//
// いつも押したときのカメラを基準に計算するので、長いドラッグでも誤差が溜まらない。centerLon は
// 連続した値のまま返す。ここで [-180, 180) に収めると、日付変更線をまたぐパンが途切れる。

import {
  clampLat,
  screenToWorld,
  type Camera,
  type ScreenPoint,
  type Viewport,
} from '../../render';

/** 押したときのカメラ・表示領域・画面座標。移動量は全部ここからの差で計算する。 */
export interface PanReference {
  /** 押下時のカメラ中心とズーム倍率である。以降のすべての移動量の基準となる。 */
  readonly camera: Camera;
  /** 押下時の表示領域である。変換時に 1 度あたりのピクセル数を求める元となる。 */
  readonly viewport: Viewport;
  /** 押下した画面座標である。地図を掴んだ起点となる。 */
  readonly origin: ScreenPoint;
}

/**
 * 押した位置で掴んだ地点が `current` の下に来るカメラの中心を求める。ズーム倍率は変えない。
 * 座標の変換は `screenToWorld` に任せ、倍率で直接割らない。
 */
export function panCameraTo(ref: PanReference, current: ScreenPoint): Camera {
  const { camera, viewport, origin } = ref;
  const worldAtOrigin = screenToWorld(origin, camera, viewport);
  const worldAtCurrent = screenToWorld(
    {
      x: origin.x + wholeDevicePixels(current.x - origin.x, viewport),
      y: origin.y + wholeDevicePixels(current.y - origin.y, viewport),
    },
    camera,
    viewport,
  );
  const dLon = worldAtCurrent.lon - worldAtOrigin.lon;
  const dLat = worldAtCurrent.lat - worldAtOrigin.lat;
  return {
    zoom: camera.zoom,
    // ポインターを右へ動かすと地図も右へ動くように、カメラ中心を左へ移動させるため減算する。
    centerLon: camera.centerLon - dLon,
    // 緯度は周期的でないので、[−90, 90] に収める。収めないと、極を越えて地図が画面の外へ
    // 出てしまう。
    centerLat: clampLat(camera.centerLat - dLat),
  };
}

/**
 * 移動量を、画面の物理ピクセルの整数倍に丸める。整数倍なら、描画済みの領域をずらして使い回せる
 * （`render/shape-layer.ts`）。ポインターとのずれは 0.5 物理ピクセルまで。
 */
function wholeDevicePixels(deltaCss: number, viewport: Viewport): number {
  const dpr = viewport.devicePixelRatio > 0 ? viewport.devicePixelRatio : 1;
  return Math.round(deltaCss * dpr) / dpr;
}
