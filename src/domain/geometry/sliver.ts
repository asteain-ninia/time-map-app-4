// 多角形が細片だけか（どの所も決まった幅より細いか）を見る物差し。丸めの細片の見分け（`promotion/subtract-across-seam.ts`）と、
// 座標の目盛りより細い重なりの見分け（`boolean-ops.ts`）が使う。
//
// 純粋（I/O・時計・乱数なし）。

/** 輪。点は [横, 縦]。単位は呼び手が決める（度でも目盛りでもよい）。終わりに始点を繰り返しても、繰り返さなくてもよい。 */
type PlanarRing = readonly (readonly [number, number])[];

/**
 * 多角形（外周と穴）の全部の所が、幅 `maxWidth` 以下か。`maxWidth` は点と同じ単位。頂点の縦の位置で台形に切り、
 * 台形ごとの幅（面積 × 2 ÷ 周）を見る。多角形 1 つの面積を周や最も長い辺で割ると、長い細片につながった小さな土地を
 * 見落とす。
 *
 * この幅は、帯では帯の幅、細長い三角では高さ（いちばん太い所）の半分になる。
 */
export function isSliverPolygon(polygon: readonly PlanarRing[], maxWidth: number): boolean {
  const levels = [...new Set(polygon.flatMap((ring) => ring.map(([, y]) => y)))].sort((a, b) => a - b);
  // 台形ごとに全部の辺を見ると、頂点 1 万個で数秒かかる。辺を南の端の順に並べ、いまの台形にかかる辺だけを持ち越す。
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
