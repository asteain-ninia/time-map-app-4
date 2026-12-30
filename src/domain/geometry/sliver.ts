// 面の全体が細いかを調べる。丸めでできた切れ端（`promotion/subtract-across-seam.ts`）と、
// 1 目盛りより細い重なり（`boolean-ops.ts`）を見分けるのに使う。

/** [横, 縦] の点で表した輪。単位は何でもよい。末尾に先頭の点を繰り返してもよい。 */
type PlanarRing = readonly (readonly [number, number])[];

/**
 * 面のどこも、幅が `maxWidth` 以下か。頂点の縦の位置で台形に分け、台形ごとに幅（面積 × 2 ÷
 * 周）を見る。面の全体で計算すると、長い切れ端に付いた小さな土地を見落とす。
 *
 * 帯なら帯の幅、細長い三角形なら高さの半分になる。
 */
export function isSliverPolygon(polygon: readonly PlanarRing[], maxWidth: number): boolean {
  const levels = [...new Set(polygon.flatMap((ring) => ring.map(([, y]) => y)))].sort((a, b) => a - b);
  // 辺を南の端の順に並べ、今の台形に掛かる辺だけを見る。全部を見ると、頂点が 1 万個で数秒かかる。
  const edges = polygon
    .flatMap((ring) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]!] as const))
    .filter(([a, b]) => a[1] !== b[1])
    .sort(([a, b], [c, d]) => Math.min(a[1], b[1]) - Math.min(c[1], d[1]));
  let next = 0;
  let crossing: typeof edges = [];
  for (let k = 0; k + 1 < levels.length; k += 1) {
    const south = levels[k]!;
    const north = levels[k + 1]!;
    crossing = crossing.filter(([a, b]) => Math.max(a[1], b[1]) >= north);
    for (; next < edges.length && Math.min(edges[next]![0][1], edges[next]![1][1]) <= south; next += 1) {
      crossing.push(edges[next]!);
    }
    const sides = crossing.map(([[ax, ay], [bx, by]]) => {
      const xAt = (y: number): number => ax + ((bx - ax) * (y - ay)) / (by - ay);
      return { south: xAt(south), north: xAt(north) };
    });
    sides.sort((p, q) => p.south + p.north - (q.south + q.north));
    const height = north - south;
    for (let i = 0; i + 1 < sides.length; i += 2) {
      const west = sides[i]!;
      const east = sides[i + 1]!;
      const widths = Math.abs(east.south - west.south) + Math.abs(east.north - west.north);
      const around = widths + Math.hypot(height, west.north - west.south) + Math.hypot(height, east.north - east.south);
      if (widths * height > maxWidth * around) return false;
    }
  }
  return true;
}
