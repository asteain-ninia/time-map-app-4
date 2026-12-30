// 世界座標と画面座標の変換。描画と当たり判定の両方が使う。
//
// - 世界座標は度の (lon, lat)。経度は連続する値のままで、[-180, 180) に収めない。
// - 画面座標は CSS px の (x, y)。左上が原点で、y は下向き。`devicePixelRatio` は使わない。
// - `zoom` は 1 度あたりの CSS px で、縦横で同じ。

import { LONGITUDE_PERIOD } from '../domain/geo/seam';

import type { Camera, Viewport, ZoomRange } from './camera';
import { clampLat, clampZoom, WORLD_LAT_SPAN_DEG, WORLD_LON_SPAN_DEG } from './camera';

/**
 * 1 フレームで描く ±360° の写しの数の上限。
 *
 * ふつうは多くても十数個。経度の中心には上限が無いので、2^53 を超えると `t += 1` が進まず、
 * ループが終わらない。倍率が極端に小さいと、写しの数が膨大になってメモリを使い切る。どちらも、
 * ここで打ち切る。
 */
export const MAX_WRAP_REPLICAS = 100_000;

/** CSS ピクセル単位の画面座標上の点である。原点は左上、y は下向きとする。 */
export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

/** 世界座標上の点である。連続した経度と、度単位の緯度を持つ。 */
export interface WorldPoint {
  readonly lon: number;
  readonly lat: number;
}

/** 描画用の点に写す。連続する経度・緯度は丸めも折り返しもせず保持する。 */
export function toWorldPoint(c: WorldPoint): WorldPoint {
  return { lon: c.lon, lat: c.lat };
}

/**
 * 世界座標を画面座標（CSS px）に直す。逆は {@link screenToWorld}。
 *
 * 画面をまだ測れていないときは、カメラの倍率が 0（{@link fitWorldZoom}）で、位置を決められない。
 * そのときは、全部を画面の中心にする。
 */
export function worldToScreen(
  world: WorldPoint,
  camera: Camera,
  viewport: Viewport,
): ScreenPoint {
  const cx = viewport.widthCss / 2;
  const cy = viewport.heightCss / 2;
  if (!Number.isFinite(camera.zoom) || camera.zoom <= 0) {
    return { x: cx, y: cy };
  }
  const x = cx + (world.lon - camera.centerLon) * camera.zoom;
  const y = cy - (world.lat - camera.centerLat) * camera.zoom;
  return { x, y };
}

/**
 * 画面座標（CSS px）を世界座標に直す。{@link worldToScreen} の逆。経度は連続する値で、[-180,
 * 180) の外にも出る。
 *
 * 画面をまだ測れていないときは倍率が 0 で、割ると ∞ になる。測る前に地図を押されても当たり判定が
 * 壊れないよう、カメラの中心を返す。
 */
export function screenToWorld(
  screen: ScreenPoint,
  camera: Camera,
  viewport: Viewport,
): WorldPoint {
  const cx = viewport.widthCss / 2;
  const cy = viewport.heightCss / 2;
  if (!Number.isFinite(camera.zoom) || camera.zoom <= 0) {
    return { lon: camera.centerLon, lat: camera.centerLat };
  }
  const lon = camera.centerLon + (screen.x - cx) / camera.zoom;
  const lat = camera.centerLat - (screen.y - cy) / camera.zoom;
  return { lon, lat };
}

/**
 * 世界全体（360° × 180°）が画面に収まる、最大の倍率。画面の幅か高さが 0 なら 0 を返し、
 * 「まだ測れていない」ことを表す。
 */
export function fitWorldZoom(viewport: Viewport): number {
  const { widthCss, heightCss } = viewport;
  if (
    !Number.isFinite(widthCss) ||
    !Number.isFinite(heightCss) ||
    widthCss <= 0 ||
    heightCss <= 0
  ) {
    return 0;
  }
  const zoomForLon = widthCss / WORLD_LON_SPAN_DEG;
  const zoomForLat = heightCss / WORLD_LAT_SPAN_DEG;
  return Math.min(zoomForLon, zoomForLat);
}

/** 起動のときのカメラ。中心は (0, 0)、倍率は {@link fitWorldZoom}。 */
export function initialCamera(viewport: Viewport): Camera {
  return {
    centerLon: 0,
    centerLat: 0,
    zoom: fitWorldZoom(viewport),
  };
}

/**
 * カーソルの下の世界座標を動かさずに、倍率を変える。倍率は `range` に収める。経度の中心は
 * 連続する値のまま返す。
 */
export function zoomAtCursor(
  camera: Camera,
  viewport: Viewport,
  cursor: ScreenPoint,
  nextZoom: number,
  range?: ZoomRange,
): Camera {
  // 画面をまだ測れていないとき（倍率が 0）は、何もしない。割ると、カメラの中心が
  // ∞ になって戻せなくなる。
  if (!Number.isFinite(camera.zoom) || camera.zoom <= 0) {
    return camera;
  }
  const world = screenToWorld(cursor, camera, viewport);
  const clampedZoom = clampZoom(nextZoom, range);
  const cx = viewport.widthCss / 2;
  const cy = viewport.heightCss / 2;
  return {
    zoom: clampedZoom,
    centerLon: world.lon - (cursor.x - cx) / clampedZoom,
    // 極の近くで拡大縮小しても、世界が画面の外へ出ないようにする。
    centerLat: clampLat(world.lat + (cursor.y - cy) / clampedZoom),
  };
}

/** 倍率を `factor` 倍にする。カーソルの下は動かさない（{@link zoomAtCursor}）。 */
export function zoomStepAtCursor(
  camera: Camera,
  viewport: Viewport,
  cursor: ScreenPoint,
  factor: number,
  range?: ZoomRange,
): Camera {
  return zoomAtCursor(camera, viewport, cursor, camera.zoom * factor, range);
}

/**
 * 経度 `[lonMin, lonMax]` の描画要素を、画面に入る全部の写しで描くための ±360° の番号。
 *
 * 地物の経度は [-180, 180) に収まらないので、要素自身の範囲から求める。画面の範囲から求めると、
 * 拡大したときに、経度 360 の地物などが消える。
 *
 * 画面をまだ測れていないとき・値が有限でないとき・どの写しも画面に掛からないときは、
 * `[0]`（元の位置だけ）を返す。
 */
export function wrapTurnsForLonSpan(
  lonMin: number,
  lonMax: number,
  camera: Camera,
  viewport: Viewport,
): number[] {
  if (
    !Number.isFinite(viewport.widthCss) ||
    viewport.widthCss <= 0 ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0 ||
    // 有限でないと、下のループが終わらない。
    !Number.isFinite(camera.centerLon) ||
    !Number.isFinite(lonMin) ||
    !Number.isFinite(lonMax) ||
    lonMin > lonMax
  ) {
    return [0];
  }
  const leftLon = screenToWorld({ x: 0, y: 0 }, camera, viewport).lon;
  const rightLon = screenToWorld({ x: viewport.widthCss, y: 0 }, camera, viewport).lon;
  const minTurn = Math.ceil((leftLon - lonMax) / LONGITUDE_PERIOD);
  const maxTurn = Math.floor((rightLon - lonMin) / LONGITUDE_PERIOD);
  // 写しの数の上限（{@link MAX_WRAP_REPLICAS}）。超えたら、元の位置だけを返す。
  if (
    !Number.isSafeInteger(minTurn) ||
    !Number.isSafeInteger(maxTurn) ||
    maxTurn - minTurn >= MAX_WRAP_REPLICAS
  ) {
    return [0];
  }
  const turns: number[] = [];
  for (let t = minTurn; t <= maxTurn; t += 1) turns.push(t);
  return turns.length === 0 ? [0] : turns;
}
