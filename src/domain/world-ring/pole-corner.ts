// 普通の輪郭が極に触れる角の、読み方と書き方。決まりはこのモジュールの中だけにある。
//
// 極は 1 つの点で、経度を持たない。緯度がちょうど ±90 度の頂点は「極に触れる角」と読み、書いてある経度は使わない。
//   - 角へ入る辺と、角から出る辺は、隣の頂点の経線に沿う（{@link alongMeridian}）。
//   - 続けて並ぶ同じ極の頂点は、1 つの角にまとめる。
//   - 1 つの輪は、同じ極に 1 度だけ触れる（1 つの輪は同じ頂点を 2 度参照しない。FR-32）。
//   - 両方の極に触れる輪は、どちらの極でも内側の幅が半周未満のものだけを読む。片方の極にだけ触れる輪は、触れない極が
//     外側にあるので内側が決まるが、両方に触れる輪は、点の並びだけでは、線のどちら側が内側かが決まらない。
//
// 純粋（I/O・時計・乱数なし）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { LONGITUDE_PERIOD, unwrapRing, unwrapRingClosed } from '../geo/seam';
import { hasLongEdge, subdivideLongEdges } from '../geo/long-edge';
import { quantizeCoordinate, QUANTIZE_SCALE, quantizeScalar, toCell } from '../geometry/quantize';
import type { GeoRing } from '../geometry/types';

export const POLE_LAT = 90;
const HALF_TURN_CELLS = (LONGITUDE_PERIOD / 2) * QUANTIZE_SCALE;

export const isPole = (point: WorldCoordinate): boolean => Math.abs(point.lat) === POLE_LAT;

/** 経度を `turns` 周ずらす。目盛りの上の値は、ずらしても目盛りの上に残す。 */
export function shiftTurns(points: readonly WorldCoordinate[], turns: number): WorldCoordinate[] {
  return points.map((p) => createCoordinate(quantizeScalar(p.lon + turns * LONGITUDE_PERIOD), p.lat));
}

/** 辺 `a`→`b` の両端。片方が極なら、もう片方の経線に沿わせる。両方が極の辺は経度が決まらないので undefined。 */
export function alongMeridian(
  a: WorldCoordinate,
  b: WorldCoordinate,
): readonly [WorldCoordinate, WorldCoordinate] | undefined {
  if (isPole(a) && isPole(b)) return undefined;
  return [
    isPole(a) ? createCoordinate(b.lon, a.lat) : a,
    isPole(b) ? createCoordinate(a.lon, b.lat) : b,
  ];
}

/** 続けて並ぶ同じ極の頂点を、先頭の 1 つにまとめる。輪の終わりと始まりも続きと見る。 */
export function mergedPoleCorners(ring: readonly WorldCoordinate[]): WorldCoordinate[] {
  return ring.filter((p, i) => !isPole(p) || ring[(i + ring.length - 1) % ring.length]!.lat !== p.lat);
}

/**
 * 極に触れる角の、両隣の辺が経線に沿っているか。沿わない角は、平らな地図では斜めの辺に見え、極の読み方では経線に
 * 沿って読まれるので、2 つの読み方で土地が違う。
 */
export function cornersFollowMeridians(ring: readonly WorldCoordinate[]): boolean {
  return ring.every((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    return isPole(p) === isPole(q) || (toCell(q.lon) - toCell(p.lon)) % (2 * HALF_TURN_CELLS) === 0;
  });
}

/**
 * 普通の輪郭を、記録に書く点の並びにする。極に触れる角は、両隣の経線の上の極の点に開き、間は経度 180 度未満の間隔の
 * 極の点でつなぐ。平らな地図での読み方と、角を 1 つにまとめる読み方が同じ土地になる。読めない輪は undefined。
 */
export function writtenCorners(points: readonly WorldCoordinate[]): readonly WorldCoordinate[] | undefined {
  if (!points.some(isPole)) return points;
  const developed = developedCorners(points);
  return developed === undefined ? undefined : subdivideLongEdges([[developed]])[0]![0]!;
}

/** 輪が極で進む経度（目盛りの整数。触れる角ごとに 1 つ）から、点の並びだけで内側が決まるかを答える。 */
export function cornersAreReadable(sweeps: readonly number[]): boolean {
  return sweeps.length < 2 || (sweeps.length === 2 && sweeps.every((cells) => Math.abs(cells) < HALF_TURN_CELLS));
}

/**
 * 普通の輪郭を連続の経度へ直す。極に触れる角は、両隣の経線と、その間の極の線に開く。上の決まりで読めない輪、
 * 3 点に足りない輪、ちょうど半周の辺を持つ輪、短いほうでつなぐと世界を一周する輪は undefined。
 */
export function developedCorners(stored: readonly WorldCoordinate[]): GeoRing | undefined {
  const points = mergedPoleCorners(stored.map(quantizeCoordinate));
  if (points.length < 3) return undefined;
  const corners = points.flatMap((p, i) => (isPole(p) ? [i] : []));
  if (corners.length === 0) {
    const ring = unwrapRingClosed(points).map(quantizeCoordinate);
    return hasLongEdge(ring, true) ? undefined : ring;
  }
  if (corners.length > 2 || (corners.length === 2 && points[corners[0]!]!.lat === points[corners[1]!]!.lat)) {
    return undefined;
  }
  const out: WorldCoordinate[] = [];
  const sweeps: number[] = [];
  for (const [k, corner] of corners.entries()) {
    const next = corners[(k + 1) % corners.length]!;
    const until = next > corner ? next : next + points.length;
    let chain = unwrapRing(Array.from({ length: until - corner - 1 }, (_, i) => points[(corner + 1 + i) % points.length]!))
      .map(quantizeCoordinate);
    if (chain.length === 0 || hasLongEdge(chain, false)) return undefined;
    const last = out[out.length - 1];
    if (last !== undefined) {
      chain = shiftTurns(chain, Math.round((last.lon - chain[0]!.lon) / LONGITUDE_PERIOD));
      sweeps.push(toCell(chain[0]!.lon) - toCell(last.lon));
    }
    out.push(alongMeridian(points[corner]!, chain[0]!)![0], ...chain);
    out.push(alongMeridian(chain[chain.length - 1]!, points[next]!)![1]);
  }
  sweeps.push(toCell(out[0]!.lon) - toCell(out[out.length - 1]!.lon));
  return cornersAreReadable(sweeps) ? out : undefined;
}
