// U06 の座標量子化処理であり、技術方針 R2 の防御層の前半を担う。
// 集合演算の前に、入力座標を固定の座標の格子へ揃える。これにより、`polygon-clipping` の浮動小数点の
// 計算ライブラリが数値誤差から、つぶれかけた自己交差や長さ 0 の辺、極小の細片を作り出すのを防ぐ。
// 長さ 0 の辺の判定でも同じ座標の格子を使う（単一の真実源、教訓 5.30: 許容値は 1 つだけにして全体で
// 共有する）。
//
// すべての関数は純粋関数である。入力は変更せず、新しい値を返す。

import {
  createCoordinate,
  MAX_COORDINATE_MAGNITUDE,
  type WorldCoordinate,
} from '../coordinate';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from './types';

/**
 * 座標の格子の解像度。1 度あたりの整数セルの数を表す。
 *
 * U06 全体で用いる唯一の許容値定数である（仕様 §実装方針「トレランス定数は本ユニット冒頭で一箇所に
 * 定義」）。格子の倍率は意図的にここだけで定義し、各演算と長さ 0 の辺の判定はすべてここからイン
 * ポートする。
 *
 * 設計上の意図（仕様の注意点）: 座標の格子が粗すぎると正当な細い領域まで消えてしまう。
 * 細かすぎると浮動小数点の誤差が残り、つぶれた形状が再発する。
 * 1e7 セル/度は地球規模の地図の赤道上で約 1.1 cm に相当する。
 * 編集で意味のある地物よりはるかに細かい一方で、倍精度の丸め誤差（約 1e-13 度）だけが異なる 2 つの
 * 座標を同じ格子点へまとめるには十分な粗さである。受け入れ基準 4（極小スリバー）はこの許容値に
 * 合わせて調整してあり、1 セルより細い細片は幅 0 のリングにつぶれ、病的な極小ポリゴンとして
 * 出力されるのではなく拒否または除去される。
 */
export const QUANTIZE_SCALE = 1e7;

// 単一の真実源としての検査であり、不一致なら失敗を例外で明示する。
// 座標生成の境界（../coordinate）は、有限の入力を量子化したときに ±Infinity へあふれないよう、
// この格子の倍率でスカラーの大きさを制限する。層の循環参照を避けるために ../coordinate 側で倍率を再
// 定義しているため、ここで両者の値が食い違っていないことを確認する。
// MAX_COORDINATE_MAGNITUDE は Number.MAX_SAFE_INTEGER / scale で求めているため、
// 同じ式で計算し直して一致しなければならない。
const EXPECTED_MAX_COORDINATE_MAGNITUDE = Number.MAX_SAFE_INTEGER / QUANTIZE_SCALE;
if (MAX_COORDINATE_MAGNITUDE !== EXPECTED_MAX_COORDINATE_MAGNITUDE) {
  throw new Error(
    `quantize: QUANTIZE_SCALE (${QUANTIZE_SCALE}) disagrees with the coordinate ` +
      `magnitude bound (got ${MAX_COORDINATE_MAGNITUDE}, expected ` +
      `${EXPECTED_MAX_COORDINATE_MAGNITUDE}); the two MUST share one grid scale.`,
  );
}

/** 度を保存用の座標の格子の整数へ変換する。丸め方は {@link quantizeScalar} と同じである。 */
export function toCell(degrees: number): number {
  return Math.round(degrees * QUANTIZE_SCALE);
}

/** 格子の整数で座標列を読む。点数と並びは変えない（途中の同一点も検査の対象）。 */
export function toCellCoordinates(ring: GeoRing): GeoRing {
  return ring.map(({ lon, lat }) => ({ lon: toCell(lon), lat: toCell(lat) }));
}

/** 1 つのスカラー値を座標の格子へ丸め、格子上の値を返す。 */
export function quantizeScalar(value: number): number {
  // Math.round は .5 を +∞ 側へ丸める。この偏りは座標の格子の解像度では無視でき、
  // すべての座標に同じ規則で適用されるため相対的な位置関係は保たれる。
  return Math.round(value * QUANTIZE_SCALE) / QUANTIZE_SCALE;
}

/**
 * 座標の経度と緯度を座標の格子へ丸める。ここでは経度を単なる連続したスカラー値として扱う。
 * 日付変更線をまたぐ経度を連続した値に直す処理は上流の U05 の役割であり、U06 では経度を ±360°
 * ずらして折り返す処理は行わない（役割を 1 か所にまとめるため）。
 */
export function quantizeCoordinate(coord: WorldCoordinate): WorldCoordinate {
  if (!Number.isFinite(coord.lon) || !Number.isFinite(coord.lat)) {
    // 異常時は例外を投げる。NaN や Infinity の座標が黙って 0 に丸められ、集合演算に
    // 混入してはならない（不正入力による不具合を防ぐため）。
    throw new RangeError(
      `quantizeCoordinate: coordinates must be finite, got (${coord.lon}, ${coord.lat})`,
    );
  }
  return createCoordinate(quantizeScalar(coord.lon), quantizeScalar(coord.lat));
}

/**
 * 座標が座標の格子上にあるか、つまり量子化しても 1 ビットも変化しないかを返す。
 * B148 以降、新規に記録される頂点は座標の格子上に揃う。偽になるのは、修正前に保存されたファイルの
 * 頂点と、それらを吸着で写した頂点である。
 */
export function isOnQuantizeGrid(coord: WorldCoordinate): boolean {
  const q = quantizeCoordinate(coord);
  return q.lon === coord.lon && q.lat === coord.lat;
}

/** 2 つの座標が量子化後に同じ格子点へ揃う場合に真を返す。 */
export function quantizedEqual(a: WorldCoordinate, b: WorldCoordinate): boolean {
  const qa = quantizeCoordinate(a);
  const qb = quantizeCoordinate(b);
  return qa.lon === qb.lon && qa.lat === qb.lat;
}

/**
 * リングを量子化し、その際に生じ得る長さ 0 の辺を除去する。
 * 元々異なっていた 2 つの頂点が同じ格子点へ丸められると、その間の辺は長さ 0 になるため、
 * 重複した頂点を削除する。
 *
 * リングは暗黙的に閉じたものとして扱う。そのため、先頭と同じ座標を持つ末尾の頂点も削除する。
 * 元々重複していた場合だけでなく、量子化によって一致した場合も対象となる。
 * U06 のリングのモデルでは先頭頂点を末尾に繰り返さない（./types を参照）。
 *
 * 教訓 5.18 により、空の入力に対しては長さで判定して空のリングを返し、falsy 判定による短絡は
 * 使わない。入力配列は変更しない。
 */
export function quantizeRing(ring: GeoRing): WorldCoordinate[] {
  const out: WorldCoordinate[] = [];
  for (const coord of ring) {
    const q = quantizeCoordinate(coord);
    const prev = out[out.length - 1];
    // 直前の頂点と一致する頂点は読み飛ばす。量子化で生じた長さ 0 の辺や、入力時点で既に重複している
    // 頂点が対象である。
    if (prev !== undefined && prev.lon === q.lon && prev.lat === q.lat) {
      continue;
    }
    out.push(q);
  }
  // 先頭と一致する末尾の頂点を削除する。クロージング線は暗黙的に扱うため、先頭と末尾が同じだと長さ
  // 0 のクロージング線になる。
  while (out.length >= 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (first !== undefined && last !== undefined && first.lon === last.lon && first.lat === last.lat) {
      out.pop();
    } else {
      break;
    }
  }
  return out;
}

/**
 * ポリゴンのすべてのリングを量子化する。頂点が 3 未満につぶれたリングはここでは削除しない。
 * つぶれたリングの扱いは不変条件の検査処理で判断するため、ここでは量子化と重複削除だけを行い、
 * 検査処理がつぶれたリングを見つけて拒否できるようにする。
 */
export function quantizePolygon(polygon: GeoPolygon): WorldCoordinate[][] {
  return polygon.map((ring) => quantizeRing(ring));
}

/** マルチポリゴン内のすべてのポリゴンの各リングを量子化する。どの片も削除しない（教訓 5.1）。 */
export function quantizeMultiPolygon(mp: GeoMultiPolygon): WorldCoordinate[][][] {
  return mp.map((poly) => quantizePolygon(poly));
}
