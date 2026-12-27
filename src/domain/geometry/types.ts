// U06 の幾何プリミティブ。共通のマルチポリゴン形状モデルを定義する。
//
// 集合演算のラッパー（./boolean-ops）と不変条件の検査処理（./invariants）は、
// 複数のポリゴンを保持できるマルチポリゴンモデルを扱う。
// 各ポリゴンは外周リングと任意の数の穴リングを持つ。これは `polygon-clipping` の `MultiPolygon`
// （[lon, lat] の配列によるリング）に対応するが、呼び出し側がライブラリのタプル形式を直接扱わなくて
// 済むよう、ドメインの型で表現している（仕様 §実装方針「ライブラリへの呼び出しを本ユニットの
// ラッパに一元化」）。
//
// 教訓 5.1（集合演算は複数片を返す前提）に従い、公開境界の型はすべてマルチポリゴンとする。
// 結果を単一のポリゴンやリングに縮約したり、先頭の 1 片だけを残したりしない。
// 空のマルチポリゴン（片が 1 つも無い状態）もエラーではなく正当な値である（教訓 5.18: 空配列は真
// 値）。
//
// 座標は U03 の `WorldCoordinate`（連続した経度）として受け取る。
// 日付変更線をまたぐ場合は、呼び出し側が U05 の `unwrapRing` で経度を連続した値に直した座標を渡す。
// U06 では日付変更線まわりの処理を再実装しない（単一の真実源）。

import type { WorldCoordinate } from '../coordinate';

/**
 * 順序付けられた世界座標のリストで表す閉じたリング。暗黙的に閉じたものとして扱い、
 * 先頭頂点を末尾に繰り返さない。クロージング線は呼び出し側とライブラリのアダプターで扱う。
 * {@link GeoPolygon} 内での位置に応じて、外周または穴を表す。
 */
export type GeoRing = readonly WorldCoordinate[];

/**
 * 単一のポリゴン。インデックス 0 が外周（領土リング）、インデックス 1 以降がそこに開けられた穴
 * リングである。`polygon-clipping` のポリゴン規約と一致するため、アダプターではそのまま値を対応
 * 付けられる。
 */
export type GeoPolygon = readonly GeoRing[];

/**
 * マルチポリゴン。互いに重ならない複数のポリゴンからなり、それぞれが外周リングと穴リングを持つ。
 * 集合演算がすべての片を返せるよう、U06 のすべての公開境界でこの単一の形状モデルを使う
 * （教訓 5.1）。
 */
export type GeoMultiPolygon = readonly GeoPolygon[];

/** 空のマルチポリゴン。「面積なし」を表す正当な値である（教訓 5.18）。 */
export const EMPTY_MULTI_POLYGON: GeoMultiPolygon = [];

/** マルチポリゴンがポリゴン片を 1 つも含まない場合に真を返す。長さで判定する。 */
export function isMultiPolygonEmpty(mp: GeoMultiPolygon): boolean {
  return mp.length === 0;
}

/** 座標の数値と、片・輪の境目（空も含める）の数。計算の控えの大きさを決めるのに使う。共有している配列も重複して数える。 */
export function countValues(mp: GeoMultiPolygon): number {
  let n = 1;
  for (const poly of mp) {
    n += 1;
    for (const ring of poly) n += 1 + 2 * ring.length;
  }
  return n;
}

/** すべてのポリゴン片に含まれるリングの総数（外周と穴の合計）。 */
export function countRings(mp: GeoMultiPolygon): number {
  let n = 0;
  for (const poly of mp) n += poly.length;
  return n;
}
