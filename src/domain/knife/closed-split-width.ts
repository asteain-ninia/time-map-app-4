// 独立した土地の幅を確かめる。閉じた分断線が切り出した側（B724）と、重なりの解決で削った残り（B921）に使う。
// 斜めの海岸線をなぞる点の丸めで、細長い正面積の三角形ができる。面積や外接矩形の
// 縦横では幅 1 目盛り未満か分からない。輪を挟む平行な 2 直線の最小の間隔を見る。
// 曲がった土地の一部分の細さや穴の縁の細さは判定しない。土地を削る処理でもない。

import { toCell } from '../geometry/quantize';
import type { GeoRing } from '../geometry/types';

type Cell = readonly [bigint, bigint];

const cell = ({ lon, lat }: GeoRing[number]): Cell => [BigInt(toCell(lon)), BigInt(toCell(lat))];
const cross = (a: Cell, b: Cell, p: Cell): bigint =>
  (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const distance2 = (a: Cell, b: Cell): bigint =>
  (b[0] - a[0]) ** 2n + (b[1] - a[1]) ** 2n;

/** 3 点が作る三角形の、最も長い辺に対する高さが 1 目盛り以上なら、その輪も必ずその幅を持つ。 */
function triangleHasWidth(a: Cell, b: Cell, p: Cell): boolean {
  const lengths = [distance2(a, b), distance2(b, p), distance2(p, a)];
  const longest = lengths.reduce((max, len) => len > max ? len : max, 0n);
  return longest > 0n && cross(a, b, p) ** 2n >= longest;
}

/** 凸包の片側を作る。一直線上の通過点・重複点は端だけ残す。 */
function halfHull(points: readonly Cell[]): Cell[] {
  const hull: Cell[] = [];
  for (const p of points) {
    while (hull.length >= 2 && cross(hull[hull.length - 2]!, hull[hull.length - 1]!, p) <= 0n) hull.pop();
    hull.push(p);
  }
  return hull;
}

/** 連続経度の普通の外周の最小幅が、保存座標の格子 1 つ分以上か。等号は通す。
 * 幅の最小は凸包の辺に平行な 2 直線の間に現れる。対向頂点までの外積の二乗を
 * 辺長の二乗と格子の整数で比べれば、長い斜辺でも丸めによる境界の食い違いがない。
 */
export function ringHasOneCellWidth(ring: GeoRing): boolean {
  if (ring.length < 3) return false;
  // 普通の太い輪は凸包を作るまでもない。極値の頂点が作る三角形を先に見る。
  let west = ring[0]!, east = west, south = west, north = west;
  for (const p of ring) {
    if (p.lon < west.lon) west = p;
    if (p.lon > east.lon) east = p;
    if (p.lat < south.lat) south = p;
    if (p.lat > north.lat) north = p;
  }
  const w = cell(west), e = cell(east), s = cell(south), n = cell(north);
  if (triangleHasWidth(w, e, s) || triangleHasWidth(w, e, n) ||
      triangleHasWidth(s, n, w) || triangleHasWidth(s, n, e)) return true;

  const sorted = ring.map(cell).sort(([ax, ay], [bx, by]) =>
    ax < bx ? -1 : ax > bx ? 1 : ay < by ? -1 : ay > by ? 1 : 0,
  );
  const lower = halfHull(sorted);
  const upper = halfHull([...sorted].reverse());
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  if (hull.length < 3) return false;

  // 凸包に沿って向きを変えると対向頂点も同じ向きに進む。全辺×全頂点を探さない。
  let opposite = 1;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i]!, b = hull[(i + 1) % hull.length]!;
    let area = cross(a, b, hull[opposite]!);
    while (true) {
      const next = (opposite + 1) % hull.length;
      const nextArea = cross(a, b, hull[next]!);
      if (nextArea <= area) break;
      opposite = next;
      area = nextArea;
    }
    if (area * area < distance2(a, b)) return false;
  }
  return true;
}
