// 末端地物の重なり検査で共有する四角形と輪のテストデータ、および集合演算の前に判定を行うかどうかを
// 比べる手順。

import { expect } from 'vitest';

import { createCoordinate } from '../coordinate';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { detectTerminalOverlaps, type TerminalShape } from './overlap';

export const ring = (points: readonly (readonly [number, number])[]): GeoRing =>
  points.map(([x, y]) => createCoordinate(x, y));

/** 穴の無い 1 片の面。 */
export const shape = (outer: GeoRing): GeoMultiPolygon => [[outer]];

/** 角 (x, y) から幅 w・高さ h の四角の輪。 */
export const rect = (x: number, y: number, w: number, h: number): GeoRing =>
  ring([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);

/** 角 (x, y) から 1 辺 size の正方形の面。 */
export const square = (x: number, y: number, size: number): GeoMultiPolygon => shape(rect(x, y, size, size));

/** 集合演算の前に離れていると判定する場合としない場合で、同じ答えになることを確かめ、集合演算の回数を返す。 */
export function compareWithProof(terminals: readonly TerminalShape[], seamTurns: readonly number[] = [0]) {
  const stock = { count: 0 };
  const candidate = { count: 0 };
  const expected = detectTerminalOverlaps(terminals, { counter: stock, seamTurns });
  const actual = detectTerminalOverlaps(terminals, { counter: candidate, seamTurns, proveDisjointBeforeKernel: true });
  expect(actual).toEqual(expected);
  return { actual, stock: stock.count, candidate: candidate.count };
}
