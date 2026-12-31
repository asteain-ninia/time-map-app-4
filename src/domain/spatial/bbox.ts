// 外接矩形。X は連続した経度、Y は緯度。日付変更線での折り返しは扱わない。頂点が無ければ、
// つぶれた矩形ではなく `undefined` を返す。

import type { WorldCoordinate } from '../coordinate';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';

/** 連続した座標（lon が X、lat が Y）における、軸に平行な外接矩形。 */
export interface BBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** `a` と `b` が重なるか、境界で接しているか。RBush の `search` と同じ決め方である。 */
export function bboxesIntersect(a: BBox, b: BBox): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/** 外接矩形の各辺を同じ余白だけ広げる。検索用の矩形を広げるときに使う。 */
export function expandBBox(box: BBox, margin: number): BBox {
  return {
    minX: box.minX - margin,
    minY: box.minY - margin,
    maxX: box.maxX + margin,
    maxY: box.maxY + margin,
  };
}

function foldCoordinate(
  acc: { minX: number; minY: number; maxX: number; maxY: number } | undefined,
  c: WorldCoordinate,
): { minX: number; minY: number; maxX: number; maxY: number } {
  if (acc === undefined) {
    return { minX: c.lon, minY: c.lat, maxX: c.lon, maxY: c.lat };
  }
  return {
    minX: Math.min(acc.minX, c.lon),
    minY: Math.min(acc.minY, c.lat),
    maxX: Math.max(acc.maxX, c.lon),
    maxY: Math.max(acc.maxY, c.lat),
  };
}

/** 輪 1 つの外接矩形。経度は連続した値に直してから渡す。 */
export function ringBBox(ring: GeoRing): BBox | undefined {
  let acc: { minX: number; minY: number; maxX: number; maxY: number } | undefined;
  for (const c of ring) acc = foldCoordinate(acc, c);
  return acc;
}

/** すべての輪の外接矩形。 */
export function multiPolygonBBox(mp: GeoMultiPolygon): BBox | undefined {
  let acc: { minX: number; minY: number; maxX: number; maxY: number } | undefined;
  for (const poly of mp) {
    for (const ring of poly) {
      for (const c of ring) acc = foldCoordinate(acc, c);
    }
  }
  return acc;
}
