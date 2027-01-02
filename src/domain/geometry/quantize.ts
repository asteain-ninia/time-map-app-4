// 座標を格子に丸める。集合演算の前に丸めて、つぶれた形や細い切れ端ができるのを防ぐ。

import {
  createCoordinate,
  MAX_COORDINATE_MAGNITUDE,
  type WorldCoordinate,
} from '../coordinate';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from './types';

/**
 * 1 度あたりの目盛りの数。1 目盛りは、地球なら赤道で約 1.1 cm。許容差はこれ 1 つだけにする。
 *
 * 粗いと細い土地が消え、細かいと丸め誤差が残る。1e7 なら、誤差（約 1e-13 度）だけ違う
 * 2 点は同じ点になる。
 */
export const QUANTIZE_SCALE = 1e7;

// 座標の上限は ../coordinate にあり、循環参照を避けるため、そちらにも同じ倍率を書いてある。食い
// 違ったら、ここで止める。
const EXPECTED_MAX_COORDINATE_MAGNITUDE = Number.MAX_SAFE_INTEGER / QUANTIZE_SCALE;
if (MAX_COORDINATE_MAGNITUDE !== EXPECTED_MAX_COORDINATE_MAGNITUDE) {
  throw new Error(
    `quantize: QUANTIZE_SCALE (${QUANTIZE_SCALE}) disagrees with the coordinate ` +
      `magnitude bound (got ${MAX_COORDINATE_MAGNITUDE}, expected ` +
      `${EXPECTED_MAX_COORDINATE_MAGNITUDE}); the two MUST share one grid scale.`,
  );
}

/** 度を格子の整数にする。丸め方は {@link quantizeScalar} と同じ。 */
export function toCell(degrees: number): number {
  return Math.round(degrees * QUANTIZE_SCALE);
}

/** 格子の整数で座標列を読む。点数と並びは変えない（途中の同一点も検査の対象）。 */
export function toCellCoordinates(ring: GeoRing): GeoRing {
  return ring.map(({ lon, lat }) => ({ lon: toCell(lon), lat: toCell(lat) }));
}

/** 1 つのスカラー値を座標の格子へ丸め、格子上の値を返す。 */
export function quantizeScalar(value: number): number {
  // ちょうど半分は +∞ の側へ丸める。どの座標も同じ規則で丸めるため、位置の関係は変わらない。
  return Math.round(value * QUANTIZE_SCALE) / QUANTIZE_SCALE;
}

/** 経度と緯度を格子に丸める。経度は折り返さない。 */
export function quantizeCoordinate(coord: WorldCoordinate): WorldCoordinate {
  if (!Number.isFinite(coord.lon) || !Number.isFinite(coord.lat)) {
    // NaN などを 0 にしてしまわないよう、例外を投げる。
    throw new RangeError(
      `quantizeCoordinate: coordinates must be finite, got (${coord.lon}, ${coord.lat})`,
    );
  }
  return createCoordinate(quantizeScalar(coord.lon), quantizeScalar(coord.lat));
}

/**
 * 座標が格子の上にあるか。記録する頂点は必ず格子の上にあり、外れたファイルは読み込み時に拒否する。
 * 計算の途中の座標にも使う。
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
 * 輪を丸め、同じ点になった隣の頂点を 1 つにする。末尾が先頭と同じになったときも消す。
 * 空の輪なら空を返す。
 */
export function quantizeRing(ring: GeoRing): WorldCoordinate[] {
  const out: WorldCoordinate[] = [];
  for (const coord of ring) {
    const q = quantizeCoordinate(coord);
    const prev = out[out.length - 1];
    // 隣と同じ点になった頂点は飛ばす。
    if (prev !== undefined && prev.lon === q.lon && prev.lat === q.lat) {
      continue;
    }
    out.push(q);
  }
  // 先頭と同じになった末尾を消す。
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

/** 面の全部の輪を丸める。頂点が 3 つ未満になった輪も残し、検査で弾くようにする。 */
export function quantizePolygon(polygon: GeoPolygon): WorldCoordinate[][] {
  return polygon.map((ring) => quantizeRing(ring));
}

/** マルチポリゴン内のすべてのポリゴンの各リングを量子化する。どの片も削除しない。 */
export function quantizeMultiPolygon(mp: GeoMultiPolygon): WorldCoordinate[][][] {
  return mp.map((poly) => quantizePolygon(poly));
}
