// 四角でない面を描く E2E のための、国の輪郭に似た形と、画面の点へ直す関数。
//
// 座標は簡略化したもので、測量の値ではない。値はここに直書きし、通信に頼らない。
// 輪は閉じて扱う（先頭の頂点を末尾に繰り返さない）。

import type { GeoMultiPolygon, GeoRing } from '../../src/domain/geometry/types';
import type { WorldCoordinate } from '../../src/domain/coordinate';

/** Build a [lon, lat] world coordinate literal (no runtime validation needed). */
function c(lon: number, lat: number): WorldCoordinate {
  return { lon, lat };
}

// ── Italy — the classic concave "boot" (single polygon, reflex vertices). ──────
// Exercises: concavity. The instep/heel create reflex (>180°) interior angles, so
// a renderer/clipper that assumes convex rings will mis-handle it.
export const ITALY: GeoMultiPolygon = [
  [
    [
      c(7.0, 45.9), // Alpine north-west
      c(13.6, 46.5), // north-east
      c(13.1, 45.6), // Adriatic coast
      c(16.2, 41.9), // heel start (Gargano spur)
      c(18.5, 40.1), // heel tip (Salento)
      c(17.9, 40.5), // up the inside of the heel  ← reflex
      c(16.5, 39.8), // instep (Gulf of Taranto)   ← reflex
      c(15.9, 38.0), // toe (Calabria)
      c(15.6, 38.2), // up the shin (Tyrrhenian)   ← reflex
      c(13.0, 40.9), // west coast
      c(10.3, 43.5), // Tuscany
      c(8.8, 44.4), // Ligurian coast
    ],
  ],
];

/**
 * The first outer ring of a country, as a screen-pixel polygon fitted into a
 * bounding box — convenience for E2E add-flows that click pixel corners (cf.
 * `commitOneFace`, which draws a plain square). Maps the ring's lon/lat extent
 * into [x..x+w] × [y..y+h], FLIPPING latitude so north renders up. Holes and
 * extra polygon pieces are dropped (the live area tool draws one outer ring).
 */
export function outerRingToPixels(
  shape: GeoMultiPolygon,
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): ReadonlyArray<readonly [number, number]> {
  const firstPoly = shape[0];
  const ring: GeoRing | undefined = firstPoly?.[0];
  if (ring === undefined || ring.length === 0) return [];
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const p of ring) {
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
  }
  const lonSpan = maxLon - minLon || 1;
  const latSpan = maxLat - minLat || 1;
  return ring.map((p): readonly [number, number] => {
    const fx = (p.lon - minLon) / lonSpan;
    const fy = (p.lat - minLat) / latSpan;
    const px = box.x + fx * box.width;
    const py = box.y + (1 - fy) * box.height; // flip: north = up
    return [px, py];
  });
}
