// 地図の上の端より外を押したら北極、下の端より外を押したら南極と読む。面の輪郭と分断線の点に使う（技術方針 §6.27）。
//
// 極は 1 つの点なので、押した経度は国境の場所に使わない（`pole-corner.ts`）。線情報・点情報・頂点の移動には使わない。
//
// 純粋（I/O・時計・乱数なし）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { SNAP_MAX_WORLD_DEGREES } from '../editing/snap';
import { isWorldLatitude } from '../geo/latitude';
import { isPole, POLE_LAT } from './pole-corner';

/**
 * 押した点を極とみなすなら、極の点を返す。地図の外と、端から `reachDeg` 度以内を極とみなす。`reachDeg` は頂点に
 * 吸着する距離のしきい値で、頂点と同じ上限を持つ。0 なら、地図の外だけを極とみなす。
 */
export function pressedPole(point: WorldCoordinate, reachDeg: number): WorldCoordinate | undefined {
  const reach = Math.min(reachDeg, SNAP_MAX_WORLD_DEGREES);
  return Math.abs(point.lat) >= POLE_LAT - reach
    ? createCoordinate(point.lon, Math.sign(point.lat) * POLE_LAT)
    : undefined;
}

/**
 * 面の輪郭の点として押した点を解釈する。地図の外は極で、吸着するのは極の頂点だけにする。地図の中では、既存の頂点への
 * 吸着を極より優先する。`nearest` は、点のそばの既存の頂点を返す。
 */
export function readOutlinePress<Near extends { readonly coordinate: WorldCoordinate }>(
  raw: WorldCoordinate,
  reachDeg: number,
  nearest: (point: WorldCoordinate) => Near | null,
): { readonly point: WorldCoordinate; readonly near: Near | null } {
  if (isWorldLatitude(raw.lat)) {
    const near = nearest(raw);
    return { point: near === null ? (pressedPole(raw, reachDeg) ?? raw) : raw, near };
  }
  const point = pressedPole(raw, 0) ?? raw;
  const near = nearest(point);
  return { point, near: near !== null && isPole(near.coordinate) ? near : null };
}
