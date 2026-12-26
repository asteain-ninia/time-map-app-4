// 集合演算へ渡す面から、相手に届かない頂点を省く。
//
// 頂点の多い海岸線を多くの相手と比べるとき、相手の近くを通る辺だけが共通部分を決める。相手の外接矩形より北・南・
// 矩形どうしの間の経度のどれか 1 つの中を続けて通る頂点は、両端だけにしても、つなぐ辺が同じ範囲の中に収まる（どの範囲も
// 凸である）。矩形の中の点から見た輪の回り方は変わらないので、共通部分も変わらない。残る頂点は座標の実体のままで、切り口の
// 新しい点を作らない。省いた輪は矩形の外で自分と交わりうるので、共通部分の計算だけに使う。
//
// 純粋（I/O・時計・乱数なし）。

import type { WorldCoordinate } from '../coordinate';
import { QUANTIZE_SCALE } from '../geometry/quantize';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';

/** 相手の外接矩形を広げる幅（度）。目盛りへ丸めた頂点が矩形の縁に乗ることがないようにする。 */
const MARGIN_DEG = 10 / QUANTIZE_SCALE;

interface Span {
  west: number;
  east: number;
}

/** 相手のある範囲。`spans` は互いに離れた経度の範囲で、西から順に並ぶ。 */
interface Windows {
  readonly south: number;
  readonly north: number;
  readonly spans: readonly Span[];
}

function windowsOf(area: GeoMultiPolygon): Windows {
  let south = Infinity;
  let north = -Infinity;
  const boxes: Span[] = [];
  for (const [outer] of area) {
    const box: Span = { west: Infinity, east: -Infinity };
    for (const { lon, lat } of outer ?? []) {
      box.west = Math.min(box.west, lon - MARGIN_DEG);
      box.east = Math.max(box.east, lon + MARGIN_DEG);
      south = Math.min(south, lat - MARGIN_DEG);
      north = Math.max(north, lat + MARGIN_DEG);
    }
    if (box.west <= box.east) boxes.push(box);
  }
  const spans: Span[] = [];
  for (const box of boxes.sort((a, b) => a.west - b.west)) {
    const last = spans[spans.length - 1];
    if (last !== undefined && box.west <= last.east) last.east = Math.max(last.east, box.east);
    else spans.push(box);
  }
  return { south, north, spans };
}

/** 頂点のある、相手に届かない範囲。`gap` は何番目の間か（いちばん西が 0）で、相手と同じ経度なら -1。 */
interface Clear {
  readonly south: boolean;
  readonly north: boolean;
  readonly gap: number;
}

function clearOf({ lon, lat }: WorldCoordinate, { south, north, spans }: Windows): Clear {
  let gap = 0;
  while (gap < spans.length && lon > spans[gap]!.east) gap += 1;
  if (gap < spans.length && lon >= spans[gap]!.west) gap = -1;
  return { south: lat < south, north: lat > north, gap };
}

/** 両方の頂点が入る範囲。無ければ undefined。 */
function shared(a: Clear, b: Clear): Clear | undefined {
  const both = { south: a.south && b.south, north: a.north && b.north, gap: a.gap === b.gap ? a.gap : -1 };
  return both.south || both.north || both.gap >= 0 ? both : undefined;
}

/** 輪の、相手に届きうる所だけを残した輪。輪の全部が相手に届かなければ undefined。 */
function nearRing(ring: GeoRing, windows: Windows): GeoRing | undefined {
  const kept: WorldCoordinate[] = [];
  /** 最後に残した頂点までの、同じ範囲を続けて通る列。 */
  let run: Clear | undefined;
  let length = 0;
  for (const point of ring) {
    const clear = clearOf(point, windows);
    const next = run === undefined ? undefined : shared(run, clear);
    if (next === undefined) {
      run = clear;
      length = 1;
    } else {
      run = next;
      length += 1;
      if (length > 2) kept.pop();
    }
    kept.push(point);
  }
  // 1 つの範囲だけを通る輪は、相手を囲まない。
  if (kept.length < 3) return undefined;
  return kept.length === ring.length ? ring : kept;
}

/** `area` から、`other` に届かない頂点・輪・片を省いた形。`other` との共通部分は変わらない。 */
export function nearWindows(area: GeoMultiPolygon, other: GeoMultiPolygon): GeoMultiPolygon {
  const windows = windowsOf(other);
  return area.flatMap(([outer, ...holes]) => {
    const near = outer === undefined ? undefined : nearRing(outer, windows);
    return near === undefined ? [] : [[near, ...holes.flatMap((hole) => {
      const ring = nearRing(hole, windows);
      return ring === undefined ? [] : [ring];
    })]];
  });
}
