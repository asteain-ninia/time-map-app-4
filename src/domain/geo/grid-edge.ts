// 保存格子の整数座標で、直線とその内側を厳密に判定する。経度の周は呼び出し側でそろえる。
import { QUANTIZE_SCALE } from '../geometry/quantize';

export interface CellPoint {
  readonly lon: number;
  readonly lat: number;
}

export function toCell(degrees: number): number {
  return Math.round(degrees * QUANTIZE_SCALE);
}

/** 線分の内部なら始点からの格子距離（比較用）。端・線の外・長さ 0 の辺は undefined。 */
export function gridInteriorParameter(a: CellPoint, b: CellPoint, p: CellPoint): bigint | undefined {
  if (p.lon < Math.min(a.lon, b.lon) || p.lon > Math.max(a.lon, b.lon) ||
      p.lat < Math.min(a.lat, b.lat) || p.lat > Math.max(a.lat, b.lat) ||
      (p.lon === a.lon && p.lat === a.lat) || (p.lon === b.lon && p.lat === b.lat)) return undefined;
  const x = BigInt(p.lon) - BigInt(a.lon);
  const y = BigInt(p.lat) - BigInt(a.lat);
  if ((BigInt(b.lon) - BigInt(a.lon)) * y !== (BigInt(b.lat) - BigInt(a.lat)) * x) return undefined;
  return (x < 0n ? -x : x) + (y < 0n ? -y : y);
}
