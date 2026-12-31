// 描画層が使う、カメラと表示領域の値。値の置き場はセッションの
// ストア（`src/ui/state/session.ts`）にあり、ここでは持たない。描画層は `ui` を読み込めないので、
// 変換に要る項目だけを型にする。
//
// `Viewport` の大きさは CSS px。座標の変換は CSS px だけで行い、`devicePixelRatio` はキャンバスの
// 実寸を決めるときだけに使う。

import { clampWorldLat } from '../domain/geo/latitude';

/** カメラ。ストアの `Camera` は項目が多いが、そのまま渡せる。 */
export interface Camera {
  /** カメラの中心経度。連続した値であり、ここでは範囲 [-180, 180) に収めない。 */
  readonly centerLon: number;
  /** カメラの中心緯度（度）。 */
  readonly centerLat: number;
  /** 1 度あたりの CSS px。縦横で同じ。 */
  readonly zoom: number;
}

/**
 * 描画領域（CSS px）。`devicePixelRatio` を座標の変換に混ぜると、画面上の大きさが端末ごとに
 * 変わる。
 */
export interface Viewport {
  /** 描画領域の幅（CSS px）。 */
  readonly widthCss: number;
  /** 描画領域の高さ（CSS px）。 */
  readonly heightCss: number;
  /** デバイスピクセル比。バッキングバッファの縮尺専用であり、座標変換には使わない。 */
  readonly devicePixelRatio: number;
}

/** 両端を含むズーム値の制限範囲。ズームは経度・緯度 1 度あたりの CSS px。 */
export interface ZoomRange {
  readonly minZoom: number;
  readonly maxZoom: number;
}

/** ズームの範囲を渡されないときの既定。 */
export const DEFAULT_ZOOM_RANGE: ZoomRange = {
  minZoom: 1,
  maxZoom: 50,
};

/** 世界の経度の幅（度）。 */
export const WORLD_LON_SPAN_DEG = 360;
/** 世界の緯度幅（度）。-90° 〜 +90° の範囲を表す。 */
export const WORLD_LAT_SPAN_DEG = 180;

/**
 * ズームを範囲に収める。戻り値は必ず有限で、0 より大きい。
 *
 * `zoomAtCursor` はこの値で割るので、NaN・∞・0 を返すと、カメラの中心が壊れて戻せなくなる。
 *
 * - 上限・下限が有限でないか 0 以下なら、既定の値を使う。`min > max` なら `min` にまとめる。
 * - 有限でない `zoom` は、+∞ なら上限、-∞ と NaN なら下限にする。+∞ を下限にすると、
 *   拡大し続けたときに、いちばん小さい縮尺へ飛ぶ。
 */
export function clampZoom(zoom: number, range: ZoomRange = DEFAULT_ZOOM_RANGE): number {
  const safeMin =
    Number.isFinite(range.minZoom) && range.minZoom > 0
      ? range.minZoom
      : DEFAULT_ZOOM_RANGE.minZoom;
  const safeMaxRaw =
    Number.isFinite(range.maxZoom) && range.maxZoom > 0
      ? range.maxZoom
      : DEFAULT_ZOOM_RANGE.maxZoom;
  const safeMax = safeMaxRaw < safeMin ? safeMin : safeMaxRaw;
  // NaN は大小の比較がどれも偽になるので、先に有限かを見る。
  if (!Number.isFinite(zoom)) {
    return zoom === Number.POSITIVE_INFINITY ? safeMax : safeMin;
  }
  if (zoom < safeMin) return safeMin;
  if (zoom > safeMax) return safeMax;
  return zoom;
}

/**
 * カメラの中心の緯度を [-90, +90] に収める。経度と違い、緯度は周回しない。収めないと、
 * 極の近くでの拡大や移動で世界が画面の外へ出て、戻せなくなる。カメラを動かす処理は、どれもここを
 * 通る。
 */
export function clampLat(lat: number): number {
  return clampWorldLat(lat);
}
