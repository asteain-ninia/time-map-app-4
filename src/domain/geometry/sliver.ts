// ポリゴンが細片だけからなるか（すべての箇所が指定幅より細いか）を調べる判定処理。
// 丸めによる細片の判定（`promotion/subtract-across-seam.ts`）と、座標の格子の 1 セルより細い
// 重なりの判定（`boolean-ops.ts`）で使う。
//
// 純粋関数で構成され、I/O・時刻・乱数は使わない。

/**
 * [横, 縦] の点配列で表すリング。単位は呼び出し側が決める（度でも座標の格子の整数でもよい）。
 * 末尾に始点を繰り返していてもいなくてもよい。
 */
type PlanarRing = readonly (readonly [number, number])[];

/**
 * ポリゴン（外周と穴）のすべての箇所の幅が `maxWidth` 以下かを返す。
 * `maxWidth` は頂点座標と同じ単位である。頂点の縦座標で台形に分割し、台形ごとに幅（面積 × 2 ÷
 * 周）を調べる。ポリゴン全体の面積を周長や最長の辺で割ると、長い細片につながった小さな領域を
 * 見落とすためである。
 *
 * この指標は、帯状なら帯の幅、細長い三角形なら高さ（最も太い箇所）の半分になる。
 */
export function isSliverPolygon(polygon: readonly PlanarRing[], maxWidth: number): boolean {
  const levels = [...new Set(polygon.flatMap((ring) => ring.map(([, y]) => y)))].sort((a, b) => a - b);
  // 台形ごとにすべての辺を調べると、頂点 1 万個で数秒かかる。
  // 辺を南端の順に並べ替え、現在の台形にかかる辺だけを次の反復へ持ち越す。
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
