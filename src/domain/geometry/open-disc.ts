// 面から、ほかの面を全部除いた土地に収まる円を 1 つ探す。
//
// 「ほかの面を全部引いても必ず残る」ことを、集合演算を使わずに言うための部品。水平な線を何本か引き、線の上で面の中に
// あってほかの面の外にある区間を求め、長い区間の真ん中から、どの辺にも掛からない円を取る。見つからないことは、
// 残らないことを意味しない（細い土地や、線の掛からない土地は見つけられない）。
//
// ほかの面の内と外は、輪が自分と交わる面でも覆う側に倒して読む: 外周を何回まわるかと、線を何本横切ったかの、どちらかで
// 内側なら覆う。穴は無いものとして覆う。`within` の穴の内側も、同じ読み方で面の外と読む。
//
// 記録の形は日付変更線の所で経度が折り返しているので、引き算（`promotion/subtract-across-seam.ts`）と同じ関数で、
// 経度を連続した値に直して周をそろえてから読む。
//
// 純粋関数で構成され、入力は変更しない。

import { alignMultiPolygon, referenceLonForMultiPolygon, replicateAcrossSeam } from '../geo/seam';
import type { GeoMultiPolygon, GeoRing } from './types';

/** 引く水平な線の数。 */
const SCAN_LINES = 16;
/** 円を取ってみる区間の数の上限（長い順）。 */
const TRIED_SPANS = 32;

interface Outline {
  /** 辺ごとに x1, y1, x2, y2。 */
  readonly ends: readonly number[];
  readonly south: number;
  readonly north: number;
}

function outlineOf(ring: GeoRing): Outline {
  const ends: number[] = [];
  let south = Infinity, north = -Infinity;
  let from = ring[ring.length - 1];
  for (const to of ring) {
    ends.push(from!.lon, from!.lat, to.lon, to.lat);
    south = Math.min(south, to.lat);
    north = Math.max(north, to.lat);
    from = to;
  }
  return { ends, south, north };
}

function perimeterOf({ ends }: Outline): number {
  let sum = 0;
  for (let i = 0; i < ends.length; i += 4) sum += Math.hypot(ends[i + 2]! - ends[i]!, ends[i + 3]! - ends[i + 1]!);
  return sum;
}

/** 緯度 `lat` の水平な線が輪を横切る経度と、その向き（北へ +1、南へ −1）。西から順。 */
function crossingsAt({ ends, south, north }: Outline, lat: number): { readonly x: number; readonly turn: number }[] {
  if (lat < south || lat > north) return [];
  const crossings: { x: number; turn: number }[] = [];
  for (let i = 0; i < ends.length; i += 4) {
    const y1 = ends[i + 1]!, y2 = ends[i + 3]!;
    if (y1 > lat === y2 > lat) continue;
    const x1 = ends[i]!;
    crossings.push({ x: x1 + ((lat - y1) / (y2 - y1)) * (ends[i + 2]! - x1), turn: y2 > y1 ? 1 : -1 });
  }
  return crossings.sort((a, b) => a.x - b.x);
}

/**
 * 緯度 `lat` の水平線上で、輪の内側（まわる回数か横切る本数のいずれかで内側と判定される範囲）へ入る位置と出る
 * 位置。
 */
function coverMarksAt(ring: Outline, lat: number): { readonly x: number; readonly own: number; readonly covered: number }[] {
  let winding = 0;
  return crossingsAt(ring, lat).flatMap(({ x, turn }, i) => {
    const was = winding !== 0 || i % 2 === 1;
    winding += turn;
    const now = winding !== 0 || i % 2 === 0;
    return was === now ? [] : [{ x, own: 0, covered: now ? 1 : -1 }];
  });
}

/** 点から、いちばん近い辺までの距離の 2 乗。 */
function nearestSquared({ ends }: Outline, x: number, y: number): number {
  let nearest = Infinity;
  for (let i = 0; i < ends.length; i += 4) {
    const x1 = ends[i]!, y1 = ends[i + 1]!, dx = ends[i + 2]! - x1, dy = ends[i + 3]! - y1;
    const length = dx * dx + dy * dy;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / length));
    const ex = x1 + t * dx - x, ey = y1 + t * dy - y;
    nearest = Math.min(nearest, ex * ex + ey * ey);
  }
  return nearest;
}

/**
 * 面 `within` の中で、`others` のどれとも重ならない円の面積（度の 2 乗。探した中で最大のもの。見つからなければ 0）
 * と、渡した面のすべての輪の長さの合計（度）。
 */
export function openDisc(
  within: GeoMultiPolygon,
  others: readonly GeoMultiPolygon[],
): { readonly deg2: number; readonly perimeter: number } {
  const ref = referenceLonForMultiPolygon(within);
  const aligned = alignMultiPolygon(within, ref);
  const pieces = aligned.filter((polygon) => polygon.length > 0).map((polygon) => polygon.map(outlineOf));
  const own = pieces.flat();
  let perimeter = own.reduce((sum, ring) => sum + perimeterOf(ring), 0);
  const [south, north] = [Math.min(...own.map((r) => r.south)), Math.max(...own.map((r) => r.north))];
  const near: Outline[] = [];
  for (const shape of others) {
    const placed = alignMultiPolygon(shape, ref);
    for (const polygon of placed) for (const ring of polygon) perimeter += perimeterOf(outlineOf(ring));
    for (const polygon of replicateAcrossSeam(placed, aligned)) {
      const outer = outlineOf(polygon[0]!);
      if (outer.south <= north && outer.north >= south) near.push(outer);
    }
  }

  const spans: { readonly x: number; readonly y: number; readonly length: number }[] = [];
  for (let k = 0; k < SCAN_LINES; k += 1) {
    const y = south + ((k + 0.5) / SCAN_LINES) * (north - south);
    const covers = near.flatMap((ring) => coverMarksAt(ring, y));
    // 片ごとに、線を西から東へたどり、外周の中（own が奇数）にいて、覆う輪の数（covered）が 0 の区間を拾う。その片の
    // 穴も覆う輪として数える。すべての輪をまとめて数えると、穴が外周の外へ出ている壊れたデータで、面の外にある穴の
    // 内側を面の内側と誤判定してしまう。
    for (const [outer, ...holes] of pieces) {
      const crossings = crossingsAt(outer!, y);
      // 線の掛からない片は、並べ直しても区間が無い（島の多い国では、ほとんどの片がこれに当たる）。
      if (crossings.length === 0) continue;
      const marks = [
        ...crossings.map(({ x }) => ({ x, own: 1, covered: 0 })),
        ...holes.flatMap((ring) => coverMarksAt(ring, y)),
        ...covers,
      ].sort((a, b) => a.x - b.x);
      let crossed = 0, covered = 0;
      marks.forEach((mark, i) => {
        crossed += mark.own;
        covered += mark.covered;
        const next = marks[i + 1];
        if (next !== undefined && crossed % 2 === 1 && covered === 0) {
          spans.push({ x: (mark.x + next.x) / 2, y, length: next.x - mark.x });
        }
      });
    }
  }
  let widest = 0;
  for (const { x, y, length } of spans.sort((a, b) => b.length - a.length).slice(0, TRIED_SPANS)) {
    // 円は区間の両端を越えないので、残りの区間からはもう広い円を取れない。
    if ((length / 2) ** 2 <= widest) break;
    let squared = Infinity;
    for (const ring of [...own, ...near]) if (squared > widest) squared = Math.min(squared, nearestSquared(ring, x, y));
    widest = Math.max(widest, squared);
  }
  return { deg2: Math.PI * widest, perimeter };
}
