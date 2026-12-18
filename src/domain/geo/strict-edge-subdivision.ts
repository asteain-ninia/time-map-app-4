// 分割の隣接面で、共有辺に頂点を足しただけかを判定する。許容誤差で辺の曲がりを隠さない。
import { orient2d } from 'robust-predicates';

import type { WorldCoordinate } from '../coordinate';
import { isOnQuantizeGrid, QUANTIZE_SCALE } from '../geometry/quantize';
import { anchorLonToRef } from './seam';

/**
 * 中間点が始点・終点の間の同じ直線上を順に進むか。保存格子の座標は連続経度に置いてから整数で
 * 比べる。180 度の辺はどちらへ伸ばすか一意でないので対象外。格子外の古い記録は丸めず、
 * 継ぎ目をまたがない場合の厳密な判定だけを残す。
 */
export function isStrictEdgeSubdivision(
  start: WorldCoordinate, end: WorldCoordinate, middle: readonly WorldCoordinate[],
): boolean {
  if ([start, end, ...middle].every((p) => Math.abs(p.lon) <= 180 && isOnQuantizeGrid(p))) {
    const grid = (n: number): bigint => BigInt(Math.round(n * QUANTIZE_SCALE));
    const lon = (p: WorldCoordinate): bigint => grid(anchorLonToRef(p.lon, start.lon));
    const origin = grid(start.lon);
    const baseLat = grid(start.lat);
    const dx = lon(end) - origin;
    const dy = grid(end.lat) - baseLat;
    const half = grid(180);
    if (dx <= -half || dx >= half || (dx === 0n && dy === 0n)) return false;
    const limit = dx === 0n ? dy : dx;
    const direction = limit < 0n ? -1n : 1n;
    let last = 0n;
    return middle.every((p) => {
      const x = lon(p) - origin;
      const y = grid(p.lat) - baseLat;
      const step = dx === 0n ? y : x;
      if (dx * y !== dy * x || direction * (step - last) <= 0n || direction * (limit - step) <= 0n) return false;
      last = step;
      return true;
    });
  }

  if (Math.abs(end.lon - start.lon) >= 180) return false;
  const useLon = start.lon !== end.lon;
  const axis = (p: WorldCoordinate): number => useLon ? p.lon : p.lat;
  const direction = Math.sign(axis(end) - axis(start));
  let last = axis(start);
  return middle.every((p) => {
    const step = axis(p);
    if (orient2d(start.lon, start.lat, end.lon, end.lat, p.lon, p.lat) !== 0 ||
        direction * (step - last) <= 0 || direction * (axis(end) - step) <= 0) return false;
    last = step;
    return true;
  });
}
