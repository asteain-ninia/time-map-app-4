// 面の形。いくつもの面と穴を持てる。集合演算はいくつもの面を返すので、先頭の
// 1 つだけを使ってはいけない。空も正しい形。
//
// 経度は連続した値で渡す。日付変更線をまたぐ輪は、先に `unwrapRing` で直しておく。

import type { WorldCoordinate } from '../coordinate';

/**
 * 閉じた輪。先頭の頂点を末尾に繰り返さない。外周か穴かは、{@link GeoPolygon} の中の位置で
 * 決まる。
 */
export type GeoRing = readonly WorldCoordinate[];

/** 1 つの面。0 番目が外周、1 番目からが穴。 */
export type GeoPolygon = readonly GeoRing[];

/** 互いに重ならない面の集まり。 */
export type GeoMultiPolygon = readonly GeoPolygon[];

/** 空のマルチポリゴン。「面積なし」を表す正当な値である。 */
export const EMPTY_MULTI_POLYGON: GeoMultiPolygon = [];

/** マルチポリゴンがポリゴン片を 1 つも含まない場合に真を返す。長さで判定する。 */
export function isMultiPolygonEmpty(mp: GeoMultiPolygon): boolean {
  return mp.length === 0;
}

/** 座標の数と、面・輪の数の合計。覚えておく計算結果の大きさを決めるのに使う。 */
export function countValues(mp: GeoMultiPolygon): number {
  let n = 1;
  for (const poly of mp) {
    n += 1;
    for (const ring of poly) n += 1 + 2 * ring.length;
  }
  return n;
}
