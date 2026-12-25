// 元の線分の内側を、端から順に細分するだけかを調べる。
import { orient2d } from 'robust-predicates';

import type { WorldCoordinate } from '../coordinate';
import { isOnQuantizeGrid, toCell } from '../geometry/quantize';
import { gridInteriorParameter } from './grid-edge';
import { unwrapRing } from './seam';

const HALF_WORLD = toCell(180);

/**
 * U05 で連続した値に直した経度を U06 の座標の格子上で比較する。
 * 半周以上の線分はこの証明の対象にしない。
 */
export function continuousGridSubdivision(
  start: WorldCoordinate, end: WorldCoordinate, middle: readonly WorldCoordinate[],
): boolean {
  const cell = (p: WorldCoordinate) => ({ lon: toCell(p.lon), lat: toCell(p.lat) });
  const a = cell(start);
  const b = cell(end);
  if (Math.abs(a.lon - b.lon) >= HALF_WORLD) return false;
  let last = 0n;
  return middle.every((p) => {
    const parameter = gridInteriorParameter(a, b, cell(p));
    if (parameter === undefined || parameter <= last) return false;
    last = parameter;
    return true;
  });
}

/** 座標の格子上にない古い記録では、元の連続した座標でも線分から外れていないことを確認する。 */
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

/**
 * 独立した辺の証明。リングを検査するときは、リング全体の経度を連続した値に直してから上の述語を
 * 呼ぶ。
 */
export function isStrictEdgeSubdivision(
  start: WorldCoordinate, end: WorldCoordinate, middle: readonly WorldCoordinate[],
): boolean {
  const [a, b] = unwrapRing([start, end]);
  const subdivided = unwrapRing([start, ...middle, end]);
  const m = subdivided.slice(1, -1);
  if (toCell(b!.lon) !== toCell(subdivided.at(-1)!.lon) || !continuousGridSubdivision(a!, b!, m)) return false;
  return [start, end, ...middle].every(isOnQuantizeGrid) || continuousRawSubdivision(a!, b!, m);
}
