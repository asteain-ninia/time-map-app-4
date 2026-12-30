// 設定の値の範囲と、大小の順の決まり。設定画面の検査と、ファイルの読み込みが使う。
// 片方だけで確かめると、画面では入れられない値が、ファイルからは入る。

import { isGridSpacing } from '../basemap/grid';

/** 透明度の範囲。 */
export const OPACITY_MIN = 0;
export const OPACITY_MAX = 1;

/** 面積ラベルを出す、画面に占める割合の範囲。 */
export const OCCUPANCY_MIN = 0;
export const OCCUPANCY_MAX = 1;

/** 吸着の距離の下限（ピクセル）。0 なら吸着しない。 */
export const SNAP_DISTANCE_MIN = 0;

/** 頂点の印の数の上限の、下限。0 なら出さない。 */
export const VERTEX_MARKER_CAP_MIN = 0;

/** 元に戻せる回数の下限。 */
export const UNDO_STACK_SIZE_MIN = 1;

/** 描画の頻度の範囲（FPS）。 */
export const MIN_RENDER_FPS = 1;
export const MAX_RENDER_FPS = 60;

/** 扁平率の範囲。0 は球。1 では極の半径が 0 になり、1 に近いと距離と面積が正確に計算できない。 */
export const FLATTENING_MIN = 0;
export const FLATTENING_MAX = 0.99;

/** 拡大率の範囲。 */
export const ZOOM_LIMIT_FLOOR = 0.1;
export const ZOOM_LIMIT_CEIL = 10000;

function isFiniteNumber(n: number): boolean {
  return typeof n === 'number' && Number.isFinite(n);
}

/** 赤道長（km）として正しいか。 */
export function isValidEquatorKm(equatorKm: number): boolean {
  return isFiniteNumber(equatorKm) && equatorKm > 0;
}

/** 扁平率として正しいか。 */
export function isValidFlattening(flattening: number): boolean {
  return (
    isFiniteNumber(flattening) &&
    flattening >= FLATTENING_MIN &&
    flattening <= FLATTENING_MAX
  );
}

/** 0 以上 1 以下か。 */
export function isValidUnitFraction(v: number): boolean {
  return isFiniteNumber(v) && v >= OPACITY_MIN && v <= OPACITY_MAX;
}

/** 選べる経緯線の間隔か。 */
export function isValidGridSpacing(spacingDeg: number): boolean {
  return isGridSpacing(spacingDeg);
}

/** 描画の頻度として正しいか。 */
export function isValidRenderFps(fps: number): boolean {
  return isFiniteNumber(fps) && fps >= MIN_RENDER_FPS && fps <= MAX_RENDER_FPS;
}

/** 吸着の距離として正しいか。 */
export function isValidSnapDistancePx(px: number): boolean {
  return isFiniteNumber(px) && px >= SNAP_DISTANCE_MIN;
}

/** 頂点の印の数の上限として正しいか。 */
export function isValidVertexMarkerCap(cap: number): boolean {
  return isFiniteNumber(cap) && Number.isInteger(cap) && cap >= VERTEX_MARKER_CAP_MIN;
}

/** 元に戻せる回数として正しいか。 */
export function isValidUndoStackSize(size: number): boolean {
  return isFiniteNumber(size) && Number.isInteger(size) && size >= UNDO_STACK_SIZE_MIN;
}

/**
 * 右サイドバーの「地物一覧」の高さ（ピクセル）として正しいか。画面に入りきらない分は、
 * 表示するときに縮める。
 */
export function isValidSidebarListHeight(px: number): boolean {
  return Number.isInteger(px) && px > 0 && px <= 100_000;
}

/** 拡大率が範囲の中か。 */
export function isWithinZoomBoundary(v: number): boolean {
  return isFiniteNumber(v) && v >= ZOOM_LIMIT_FLOOR && v <= ZOOM_LIMIT_CEIL;
}

/** タイムラインの下限の年が、上限の年より小さいか。同じ年も認めない。 */
export function isValidTimelineOrder(minYear: number, maxYear: number): boolean {
  return isFiniteNumber(minYear) && isFiniteNumber(maxYear) && minYear < maxYear;
}

/** 拡大率の下限が、上限以下か。それぞれの範囲は {@link isWithinZoomBoundary} で確かめる。 */
export function isValidZoomOrder(zoomMin: number, zoomMax: number): boolean {
  return isFiniteNumber(zoomMin) && isFiniteNumber(zoomMax) && zoomMin <= zoomMax;
}
