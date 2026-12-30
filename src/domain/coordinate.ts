// 世界の座標（正距円筒図法）。
//
// 経度は連続した値で、[-180, 180) の外も取れる。±180 度の境をまたぐ線を、途切れずに表すため。
//
// 有限でない値と、大きすぎる値は、作るときに例外にする。
//
// - NaN や無限大は JSON で `null` になり、保存したファイル全体が開けなくなる。
// - 大きすぎる値は、座標を丸めるときに無限大になる。

export interface WorldCoordinate {
  /** 連続した経度（度）。[-180, 180) の外でもよい。 */
  readonly lon: number;
  readonly lat: number;
}

/**
 * 座標の目盛り（1 度あたりの数）。`geometry/quantize.ts` の `QUANTIZE_SCALE` と同じ値で、値が
 * 異なると `geometry/quantize.ts` の読み込み時に例外を投げる。読み込むと循環参照になるため、
 * ここにも書く。
 */
const COORDINATE_QUANTIZE_SCALE = 1e7;

/**
 * 座標の絶対値の上限（度）。目盛りの番号が `Number.MAX_SAFE_INTEGER` を超えない、最大の値（約
 * 9 億度）。
 */
export const MAX_COORDINATE_MAGNITUDE =
  Number.MAX_SAFE_INTEGER / COORDINATE_QUANTIZE_SCALE;

/**
 * `-0` を `+0` に直す。JSON で保存すると `-0` は `0` になるので、直さないと、開き直したときに
 * 変わったように見える。
 */
function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

export function createCoordinate(lon: number, lat: number): WorldCoordinate {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
    throw new RangeError(
      `createCoordinate: coordinates must be finite, got (${lon}, ${lat})`,
    );
  }
  if (Math.abs(lon) > MAX_COORDINATE_MAGNITUDE || Math.abs(lat) > MAX_COORDINATE_MAGNITUDE) {
    throw new RangeError(
      `createCoordinate: coordinates must have magnitude <= ${MAX_COORDINATE_MAGNITUDE}, got (${lon}, ${lat})`,
    );
  }
  return { lon: normalizeZero(lon), lat: normalizeZero(lat) };
}

export function coordinatesEqual(a: WorldCoordinate, b: WorldCoordinate): boolean {
  return a.lon === b.lon && a.lat === b.lat;
}

