// 頂点・辺の中点・点・線を掴める距離。
//
// 世界全体を表示する倍率の 64 倍までは 8px、そこから倍率に比例して広げ、128 倍で 16px に止める。
// 既定のズームの範囲では 8px のままになる。
//
// - 隣の頂点までの距離に合わせる案は採らない。密な所で 1px ほどに縮み、狙えない。
// - もっと低い倍率から広げる案も採らない。隣までの距離も倍率に比例して広がるので、
//   どこまで拡大しても隣の頂点が
//   範囲に残り、クリックのたびに候補の一覧が出る。

import type { Camera, Viewport } from '../../render';

/** 掴める距離の下限（px）。 */
export const GRAB_RADIUS_MIN_PX = 8;
/** 掴める距離の上限（px）。 */
export const GRAB_RADIUS_MAX_PX = 16;
/** ここまでの倍率（世界全体表示の何倍か）では下限のまま。既定のズーム範囲はこの内側。 */
export const GRAB_RADIUS_GROW_FROM_RATIO = 64;

/**
 * 世界全体（360°×180°）がちょうど収まる倍率（CSS px / 度）。地図の大きさだけで決まり、
 * ズーム範囲の設定は見ない。大きさが測れていなければ 0。
 */
export function worldFitZoom(viewport: Viewport): number {
  const w = viewport.widthCss;
  const h = viewport.heightCss;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return 0;
  return Math.min(w / 360, h / 180);
}

/** いまの画面での掴める距離（CSS px）。カメラか地図の大きさが測れていなければ下限を返す。 */
export function grabRadiusPx(camera: Camera, viewport: Viewport): number {
  const fit = worldFitZoom(viewport);
  const zoom = camera.zoom;
  if (fit <= 0 || !Number.isFinite(zoom) || zoom <= 0) return GRAB_RADIUS_MIN_PX;
  const ratio = zoom / fit;
  const grown = (GRAB_RADIUS_MIN_PX * ratio) / GRAB_RADIUS_GROW_FROM_RATIO;
  return Math.min(GRAB_RADIUS_MAX_PX, Math.max(GRAB_RADIUS_MIN_PX, grown));
}
