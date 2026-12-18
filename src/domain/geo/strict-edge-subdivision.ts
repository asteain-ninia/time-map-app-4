// 分割の隣接面で、共有辺に頂点を足しただけかを判定する。許容誤差で辺の曲がりを隠さない。
import { orient2d } from 'robust-predicates';

import type { WorldCoordinate } from '../coordinate';
import { isOnQuantizeGrid } from '../geometry/quantize';
import { gridInteriorParameter, toCell } from './grid-edge';
import { anchorLonToRef } from './seam';

/**
 * 中間点が始点・終点の間の同じ直線上を順に進むか。保存格子の座標は連続経度に置いてから整数で
 * 比べる。180 度の辺はどちらへ伸ばすか一意でないので対象外。格子外の古い記録は丸めず、
 * 継ぎ目をまたがない場合の厳密な判定だけを残す。
 */
export function isStrictEdgeSubdivision(
  start: WorldCoordinate, end: WorldCoordinate, middle: readonly WorldCoordinate[],
): boolean {
  const grid = gridSubdivision(start, end, middle, true);
  if (grid !== undefined) return grid;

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


/** 格子の上で証明できるか。旧座標・経度差がちょうど半周の辺は呼び出し側の従来の判定に任せる。 */
export function gridSubdivision(
  start: WorldCoordinate, end: WorldCoordinate, middle: readonly WorldCoordinate[], rejectAmbiguous = false,
): boolean | undefined {
  if (![start, end, ...middle].every((p) => Math.abs(p.lon) <= 180 && isOnQuantizeGrid(p))) return undefined;
  const cell = (p: WorldCoordinate) => ({ lon: toCell(anchorLonToRef(p.lon, start.lon)), lat: toCell(p.lat) });
  const a = cell(start);
  const b = cell(end);
  if (Math.abs(b.lon - a.lon) >= toCell(180)) return rejectAmbiguous ? false : undefined;
  let last = 0n;
  return middle.every((p) => {
    const t = gridInteriorParameter(a, b, cell(p));
    if (t === undefined || t <= last) return false;
    last = t;
    return true;
  });
}
