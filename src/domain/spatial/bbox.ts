// U10 の外接矩形を扱う。末端地物の形状を囲む最小の矩形であり、RBush が受け取るのと同じ
// `{minX, minY, maxX, maxY}` の形式を用いる。これは仕様書 §実装方針「{minX, minY, maxX, maxY,
// ref}」に基づく。X 座標には連続した経度（U05）、Y 座標には世界座標の緯度を使う。
// U10 では経度を範囲 [-180, 180) に収めない。日付変更線の処理は U05 だけに委ねる。
//
// すべての関数は純粋関数である。空の形状は有限の範囲を持たないため、つぶれた 0 や Infinity の外接
// 矩形ではなく `undefined` を返す。教訓 5.18 に従い、値がないことは数値の中に隠した偽値の番兵
// 値ではなく明示的に表す。

import type { WorldCoordinate } from '../coordinate';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';

/** 連続した座標（lon が X、lat が Y）における、軸に平行な外接矩形。 */
export interface BBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/**
 * `a` と `b` が重なるか境界で接触しているときに真を返す。
 * 境界を含み、RBush の `search` と同じ仕様である。
 */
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

/**
 * 単一のリングの外接矩形を返す。空のリングでは `undefined` を返す。
 * リングの座標は U05 で経度が連続した値になっている前提でそのまま読む。
 * ここでは日付変更線の処理をやり直さない。
 */
export function ringBBox(ring: GeoRing): BBox | undefined {
  let acc: { minX: number; minY: number; maxX: number; maxY: number } | undefined;
  for (const c of ring) acc = foldCoordinate(acc, c);
  return acc;
}

/**
 * マルチポリゴン全体の外接矩形を返す。すべての部分とすべてのリングを対象にし、穴リングも含める。
 * 穴リングは外周からはみ出さないが、1 回の走査で均一に処理するために含める。
 * 頂点が 1 つもない形状では `undefined` を返す（教訓 5.18）。穴は外接矩形を縮めない。
 * 外接矩形は保守的な上位集合であり、候補の事前絞り込みが求める性質そのものである。
 */
export function multiPolygonBBox(mp: GeoMultiPolygon): BBox | undefined {
  let acc: { minX: number; minY: number; maxX: number; maxY: number } | undefined;
  for (const poly of mp) {
    for (const ring of poly) {
      for (const c of ring) acc = foldCoordinate(acc, c);
    }
  }
  return acc;
}
