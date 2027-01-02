// 点が線分の上にちょうどあるかを、座標の格子の整数で調べる。経度の周回は、呼び出し側でそろえる。

export interface CellPoint {
  readonly lon: number;
  readonly lat: number;
}

/**
 * 線分の途中にあれば、始点からの格子上の距離（比較用）を返す。端点・線分の外・長さ 0 の辺なら
 * undefined。
 */
export function gridInteriorParameter(a: CellPoint, b: CellPoint, p: CellPoint): bigint | undefined {
  if (p.lon < Math.min(a.lon, b.lon) || p.lon > Math.max(a.lon, b.lon) ||
      p.lat < Math.min(a.lat, b.lat) || p.lat > Math.max(a.lat, b.lat) ||
      (p.lon === a.lon && p.lat === a.lat) || (p.lon === b.lon && p.lat === b.lat)) return undefined;
  const x = BigInt(p.lon) - BigInt(a.lon);
  const y = BigInt(p.lat) - BigInt(a.lat);
  if ((BigInt(b.lon) - BigInt(a.lon)) * y !== (BigInt(b.lat) - BigInt(a.lat)) * x) return undefined;
  return (x < 0n ? -x : x) + (y < 0n ? -y : y);
}
