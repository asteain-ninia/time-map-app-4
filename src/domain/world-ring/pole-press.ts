// 地図の上の端より外を押したら北極、下の端より外なら南極とみなす。面の輪郭と分断線の点だけに使う
// （技術方針 §6.27）。押した経度は、国境の場所には使わない（`pole-corner.ts`）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { SNAP_MAX_WORLD_DEGREES } from '../editing/snap';
import { isWorldLatitude } from '../geo/latitude';
import { isPole, POLE_LAT } from './pole-corner';

/** 押した点を極とみなすなら、極の点を返す。地図の外と、端から `reachDeg` 度以内が極になる。 */
export function pressedPole(point: WorldCoordinate, reachDeg: number): WorldCoordinate | undefined {
  const reach = Math.min(reachDeg, SNAP_MAX_WORLD_DEGREES);
  return Math.abs(point.lat) >= POLE_LAT - reach
    ? createCoordinate(point.lon, Math.sign(point.lat) * POLE_LAT)
    : undefined;
}

/**
 * 面の輪郭として押した点を読む。地図の外は極で、極の頂点にだけ吸着する。地図の中では、既存の
 * 頂点への吸着を極より優先する。`nearest` は、近くの頂点を返す関数。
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
