// 地物のうち、画面に入っている部分の長さと面積（FR-86 の「可視長」と「画面占有率」の分子）。
//
// 純粋関数だけを置く。計算は世界座標（度）のまま行い、最後に倍率を掛ける。画面は、地物の経度に
// 合わせてずらした世界座標の矩形として扱う。同じ土地が何周分も見えているときも 1 度しか数えないので、
// 結果は地物の全体の長さ・面積を超えない。
//
// 毎フレーム、画面に掛かる地物の全部の頂点を通るので、配列を作らない。

import { LONGITUDE_PERIOD } from '../domain/geo/seam';

import type { Camera, Viewport } from './camera';
import type { WorldPoint } from './vtransform';
import { screenToWorld, wrapTurnsForLonSpan } from './vtransform';

/** 軸に平行な世界座標の矩形。X 軸は連続した経度、Y 軸は緯度とする。 */
export interface WorldRect {
  readonly minLon: number;
  readonly minLat: number;
  readonly maxLon: number;
  readonly maxLat: number;
}

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

/**
 * `bounds` に収まる地物から見た画面の矩形ごとに `measure` を合計する。地図が東西に繰り返すので、画面が日付変更線を
 * またぐと矩形は 2 つになる。画面の幅が 1 周以上なら、どの経度も 1 度は見えているので、緯度だけで切った
 * 1 つにする。画面かカメラがまだ計測されていなければ 0 を返す。
 */
function sumOverScreen(
  bounds: WorldRect,
  camera: Camera,
  viewport: Viewport,
  measure: (screen: WorldRect) => number,
): number {
  const { zoom } = camera;
  if (!(zoom > 0) || !(viewport.widthCss > 0) || !(viewport.heightCss > 0)) return 0;
  const northWest = screenToWorld({ x: 0, y: 0 }, camera, viewport);
  const southEast = screenToWorld({ x: viewport.widthCss, y: viewport.heightCss }, camera, viewport);
  if (!(southEast.lat <= bounds.maxLat && northWest.lat >= bounds.minLat)) return 0;
  const inside = (minLon: number, maxLon: number): number =>
    maxLon >= bounds.minLon && minLon <= bounds.maxLon
      ? measure({ minLon, maxLon, minLat: southEast.lat, maxLat: northWest.lat })
      : 0;
  if (southEast.lon - northWest.lon >= LONGITUDE_PERIOD) return inside(-Infinity, Infinity);
  let total = 0;
  for (const turn of wrapTurnsForLonSpan(bounds.minLon, bounds.maxLon, camera, viewport)) {
    const shift = turn * LONGITUDE_PERIOD;
    total += inside(northWest.lon - shift, southEast.lon - shift);
  }
  return total;
}

/** 線分 `a`〜`b` のうち、`rect` に入っている部分の割合（0〜1）。 */
function shareInside(a: WorldPoint, b: WorldPoint, rect: WorldRect): number {
  let from = 0;
  let to = 1;
  const dLon = b.lon - a.lon;
  const dLat = b.lat - a.lat;
  if (dLon === 0) {
    if (a.lon < rect.minLon || a.lon > rect.maxLon) return 0;
  } else {
    const west = (rect.minLon - a.lon) / dLon;
    const east = (rect.maxLon - a.lon) / dLon;
    from = Math.max(from, Math.min(west, east));
    to = Math.min(to, Math.max(west, east));
  }
  if (dLat === 0) {
    if (a.lat < rect.minLat || a.lat > rect.maxLat) return 0;
  } else {
    const south = (rect.minLat - a.lat) / dLat;
    const north = (rect.maxLat - a.lat) / dLat;
    from = Math.max(from, Math.min(south, north));
    to = Math.min(to, Math.max(south, north));
  }
  return Math.max(0, to - from);
}

/** 折れ線のうち、画面に入っている部分の長さ（CSS px）。`bounds` は `points` の外接矩形。 */
export function visibleLengthPx(
  points: readonly WorldPoint[],
  bounds: WorldRect,
  camera: Camera,
  viewport: Viewport,
): number {
  if (points.length < 2) return 0;
  const length = sumOverScreen(bounds, camera, viewport, (screen) => {
    let total = 0;
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const share = shareInside(a, b, screen);
      if (share > 0) total += share * Math.hypot(b.lon - a.lon, b.lat - a.lat);
    }
    return total;
  });
  return length === 0 ? 0 : length * camera.zoom;
}

/**
 * リングの内側のうち、画面に入っている部分の面積（CSS px²）。`bounds` は `ring` の外接矩形。穴は引かない。
 * 頂点の向きに依存しない。
 *
 * 辺ごとに、画面の下端からその辺までの帯の面積を、画面の中へ押し込めて足す。画面で切った多角形を作らずに、
 * 切った後の面積と同じ値になる（画面の外にある辺は、画面の縁に沿う辺として数えられる）。
 */
export function visibleRingAreaPx(
  ring: readonly WorldPoint[],
  bounds: WorldRect,
  camera: Camera,
  viewport: Viewport,
): number {
  if (ring.length < 3) return 0;
  const area = sumOverScreen(bounds, camera, viewport, (screen) => {
    const { minLon, maxLon, minLat } = screen;
    const height = screen.maxLat - minLat;
    let total = 0;
    let a = ring[ring.length - 1]!;
    let west = clamp(a.lon, minLon, maxLon);
    for (const b of ring) {
      const east = clamp(b.lon, minLon, maxLon);
      if (east !== west) {
        const slope = (b.lat - a.lat) / (b.lon - a.lon);
        const lat = a.lat - minLat;
        total += (east - west) * meanClamped(lat + (west - a.lon) * slope, lat + (east - a.lon) * slope, height);
      }
      a = b;
      west = east;
    }
    return Math.abs(total);
  });
  return area === 0 ? 0 : area * camera.zoom ** 2;
}

/** `from` から `to` まで一様に動く値を 0〜`max` に押し込めたときの平均。 */
function meanClamped(from: number, to: number, max: number): number {
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  if (low >= 0 && high <= max) return (low + high) / 2;
  if (high <= 0) return 0;
  if (low >= max) return max;
  const start = Math.max(low, 0);
  const end = Math.min(high, max);
  return ((end * end - start * start) / 2 + (high - end) * max) / (high - low);
}
