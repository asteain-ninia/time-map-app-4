// 元の線分の内側を、端から順に細分するだけかを調べる。
import { orient2d } from 'robust-predicates';

import type { WorldCoordinate } from '../coordinate';
import { isOnQuantizeGrid, toCell } from '../geometry/quantize';
import { gridInteriorParameter } from './grid-edge';
import { hasLongEdge } from './long-edge';
import { unwrapRing } from './seam';

/** U05 で置いた連続経度を U06 の格子上で比べる。半周以上の線分はこの証明の対象にしない。 */
export function continuousGridSubdivision(
  start: WorldCoordinate, end: WorldCoordinate, middle: readonly WorldCoordinate[],
): boolean {
  if (hasLongEdge([start, end], false)) return false;
  const cell = (p: WorldCoordinate) => ({ lon: toCell(p.lon), lat: toCell(p.lat) });
  const a = cell(start);
  const b = cell(end);
  let last = 0n;
  return middle.every((p) => {
    const parameter = gridInteriorParameter(a, b, cell(p));
    if (parameter === undefined || parameter <= last) return false;
    last = parameter;
    return true;
  });
}

/** 格子外の古い記録は、元の連続座標でも線から離れていないことを確かめる。 */
export function continuousRawSubdivision(
  start: WorldCoordinate, end: WorldCoordinate, middle: readonly WorldCoordinate[],
): boolean {
  const axis = (p: WorldCoordinate): number => end.lon !== start.lon ? p.lon : p.lat;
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

/** 独立した辺の証明。輪の検査は輪全体を連続経度に置いてから上の述語を呼ぶ。 */
export function isStrictEdgeSubdivision(
  start: WorldCoordinate, end: WorldCoordinate, middle: readonly WorldCoordinate[],
): boolean {
  const [a, b] = unwrapRing([start, end]);
  const subdivided = unwrapRing([start, ...middle, end]);
  const m = subdivided.slice(1, -1);
  if (toCell(b!.lon) !== toCell(subdivided.at(-1)!.lon) || !continuousGridSubdivision(a!, b!, m)) return false;
  return [start, end, ...middle].every(isOnQuantizeGrid) || continuousRawSubdivision(a!, b!, m);
}
