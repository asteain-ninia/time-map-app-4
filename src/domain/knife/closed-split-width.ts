// 土地の幅を確かめる。閉じた分断線で切り出した土地と、重なりの解決で削った残りに使う。
//
// 点の座標を丸めると、面積はあるのに 1 目盛りの幅も無い三角形ができることがある。面積や外接矩形では
// 見分けられないので、輪を挟む平行な 2 直線の、いちばん狭い間隔で測る。土地の一部だけが細いものや、
// 穴の縁の細さは調べない。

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

/**
 * 外周のいちばん狭い幅が、保存する座標の 1 目盛り以上か。ちょうど 1 目盛りも真。いちばん狭い
 * 幅は、凸包の辺に平行な 2 直線の間にある。割り算をせず整数で比べるので、長い斜めの辺でも誤差が
 * 出ない。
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
