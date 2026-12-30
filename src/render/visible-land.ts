// 地図の画面に見えている土地。名前の置き方を、見えている所だけで選び直すために、土地を長方形で切る（FR-86）。
//
// 切り口は長方形の辺に重なる。1 つの土地が画面の中で 2 つに分かれるときも輪は 1 つのままで、切り口を往復する
// 辺が残る。名前の計算は偶奇の規則で塗るので、結果は変わらない。集合演算としては使えない。

import { LONGITUDE_PERIOD } from '../domain/geo/seam';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from '../domain/geometry/types';
import type { WorldArea } from '../domain/world-ring/world-ring';

import { boundsOf, ringsForView } from './visible-area-name';
import type { WorldRect } from './visible-extent';

/** 辺 1 本で切り、内側を残す。 */
function clipSide(ring: GeoRing, axis: 'lon' | 'lat', edge: number, sign: 1 | -1): GeoRing {
  const kept: { lon: number; lat: number }[] = [];
  let a = ring.at(-1);
  if (a === undefined) return kept;
  for (const b of ring) {
    const aInside = sign * (a[axis] - edge) >= 0;
    const bInside = sign * (b[axis] - edge) >= 0;
    if (aInside !== bInside) {
      const t = (edge - a[axis]) / (b[axis] - a[axis]);
      kept.push(axis === 'lon'
        ? { lon: edge, lat: a.lat + (b.lat - a.lat) * t }
        : { lon: a.lon + (b.lon - a.lon) * t, lat: edge });
    }
    if (bInside) kept.push(b);
    a = b;
  }
  return kept;
}

/** 輪を `turn` 度ずらしてから長方形で切る。掛からなければ null。 */
function clipRing(ring: GeoRing, rect: WorldRect, turn: number): GeoRing | null {
  if (ring.length < 3) return null;
  const b = boundsOf(ring);
  const west = b.minLon + turn;
  const east = b.maxLon + turn;
  if (west >= rect.maxLon || east <= rect.minLon || b.minLat >= rect.maxLat || b.maxLat <= rect.minLat) return null;
  let kept = turn === 0 ? ring : ring.map(({ lon, lat }) => ({ lon: lon + turn, lat }));
  if (west < rect.minLon) kept = clipSide(kept, 'lon', rect.minLon, 1);
  if (east > rect.maxLon) kept = clipSide(kept, 'lon', rect.maxLon, -1);
  if (b.minLat < rect.minLat) kept = clipSide(kept, 'lat', rect.minLat, 1);
  if (b.maxLat > rect.maxLat) kept = clipSide(kept, 'lat', rect.maxLat, -1);
  return kept.length < 3 ? null : kept;
}

/**
 * 土地のうち `rect` に入る部分。経度は `rect` と同じ周にそろえる。`rect` の幅は 360 度まで。
 * 世界を一周する輪は、`rect` の範囲へ広げてから切るので、返す形はどれもふつうの片になる。
 */
export function clipLand(shape: GeoMultiPolygon, world: WorldArea | undefined, rect: WorldRect): GeoMultiPolygon {
  const clipped: GeoPolygon[] = [];
  const add = (piece: GeoPolygon, turn: number): void => {
    const outer = piece[0] === undefined ? null : clipRing(piece[0], rect, turn);
    if (outer === null) return;
    const holes = piece.slice(1).map((hole) => clipRing(hole, rect, turn)).filter((hole): hole is GeoRing => hole !== null);
    clipped.push([outer, ...holes]);
  };
  if (world !== undefined) {
    // 広げる計算は 1 周の中の経度で行い、後で `rect` の周へ戻す。
    const shift = LONGITUDE_PERIOD * Math.round((rect.minLon + rect.maxLon) / (2 * LONGITUDE_PERIOD));
    for (const piece of ringsForView(world, rect.minLon - shift, rect.maxLon - shift)) add(piece, shift);
    return clipped;
  }
  for (const piece of shape) {
    if (piece[0] === undefined || piece[0].length < 3) continue;
    const b = boundsOf(piece[0]);
    const first = Math.ceil((rect.minLon - b.maxLon) / LONGITUDE_PERIOD);
    const last = Math.floor((rect.maxLon - b.minLon) / LONGITUDE_PERIOD);
    for (let k = first; k <= last; k += 1) add(piece, k * LONGITUDE_PERIOD);
  }
  return clipped;
}
