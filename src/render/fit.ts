// 世界座標の範囲を画面に収めるカメラを求める。選んだ地物へ移動するときと、全体表示に使う。
//
// 経度は連続する値で受け取り、そのまま返す（日付変更線をまたぐ地物なら [170, 190]）。緯度は
// `clampLat` で収める。

import { clampLat, clampZoom, type Camera, type Viewport, type ZoomRange } from './camera';
import { initialCamera } from './vtransform';

/** 世界座標の範囲。`minLon <= maxLon`、`minLat <= maxLat`。点のように幅が 0 でもよい。 */
export interface WorldBounds {
  readonly minLon: number;
  readonly maxLon: number;
  readonly minLat: number;
  readonly maxLat: number;
}

/** 各辺に足す余白の、対象の幅に対する割合。 */
export const DEFAULT_FIT_PADDING_RATIO = 0.2;

export interface FitOptions {
  /** 各辺の余白の割合。既定は {@link DEFAULT_FIT_PADDING_RATIO}。 */
  readonly paddingRatio?: number;
  /** ズームの範囲（両端を含む）。 */
  readonly range?: ZoomRange;
}

/**
 * `bounds` に余白を足したものが、縦横とも収まる最大の倍率のカメラを返す。
 *
 * 幅が 0 の軸は、倍率を制限しない。両方とも 0（点）なら、範囲の中の最大の倍率になる。
 */
export function cameraForBounds(
  bounds: WorldBounds,
  viewport: Viewport,
  options: FitOptions = {},
): Camera {
  const paddingRatio =
    Number.isFinite(options.paddingRatio) && (options.paddingRatio as number) >= 0
      ? (options.paddingRatio as number)
      : DEFAULT_FIT_PADDING_RATIO;

  const centerLon = (bounds.minLon + bounds.maxLon) / 2;
  const centerLat = clampLat((bounds.minLat + bounds.maxLat) / 2);

  // 余白込みの幅を求める。対象の幅の両側に `paddingRatio` 分を加える。
  const spanFactor = 1 + 2 * paddingRatio;
  const paddedLon = Math.max(0, bounds.maxLon - bounds.minLon) * spanFactor;
  const paddedLat = Math.max(0, bounds.maxLat - bounds.minLat) * spanFactor;

  // 幅が 0 の軸は +∞ にする。割ると NaN になる。
  const zoomForLon =
    paddedLon > 0 && Number.isFinite(viewport.widthCss) && viewport.widthCss > 0
      ? viewport.widthCss / paddedLon
      : Number.POSITIVE_INFINITY;
  const zoomForLat =
    paddedLat > 0 && Number.isFinite(viewport.heightCss) && viewport.heightCss > 0
      ? viewport.heightCss / paddedLat
      : Number.POSITIVE_INFINITY;

  // 小さいほうに合わせる。両方とも +∞ なら、範囲の最大になる。
  const zoom = clampZoom(Math.min(zoomForLon, zoomForLat), options.range);

  return { centerLon, centerLat, zoom };
}

/**
 * 収める範囲があれば {@link cameraForBounds}、無ければ（`null`）世界全体を収めるカメラを返す。
 *
 * 世界全体のカメラも、必ず範囲に収める。そのまま使うと、設定の上限を超えていたときに、
 * 次のホイール操作が逆向きになる。画面をまだ測れていないときは、倍率が 0 になって何も
 * 描かれない。
 */
export function cameraForFit(
  bounds: WorldBounds | null,
  viewport: Viewport,
  options: FitOptions = {},
): Camera {
  if (bounds !== null) return cameraForBounds(bounds, viewport, options);
  const world = initialCamera(viewport);
  return { ...world, zoom: clampZoom(world.zoom, options.range) };
}
