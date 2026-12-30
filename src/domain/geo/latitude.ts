// 緯度の範囲。経度と違って周期が無く、極の外に場所は無い。画面の座標から求めた緯度は、
// 範囲を超えることがある。
//
// 頂点を範囲の外に置くのは断る。範囲へ切り詰めると、押した所と違う位置に置かれる。ただし面の輪郭と
// 分断線の点は、地図の外を極とみなす（`domain/world-ring/pole-press.ts`）。極は 1 つの点なので、
// 経度が違っても同じ場所になる。
//
// 記録に残らない値は切り詰めてよい（カメラの中心と、測量の端点）。

/** 世界の緯度の下限・上限（度）。南極 −90 / 北極 +90 を含む。 */
export const WORLD_LAT_MIN_DEG = -90;
export const WORLD_LAT_MAX_DEG = 90;

/** 緯度が範囲の中か。±90° ちょうどは中。有限でない値は外。 */
export function isWorldLatitude(lat: number): boolean {
  return Number.isFinite(lat) && lat >= WORLD_LAT_MIN_DEG && lat <= WORLD_LAT_MAX_DEG;
}

/** 緯度を範囲へ切り詰める。頂点の座標には使わない。 */
export function clampWorldLat(lat: number): number {
  if (lat < WORLD_LAT_MIN_DEG) return WORLD_LAT_MIN_DEG;
  if (lat > WORLD_LAT_MAX_DEG) return WORLD_LAT_MAX_DEG;
  return lat;
}
