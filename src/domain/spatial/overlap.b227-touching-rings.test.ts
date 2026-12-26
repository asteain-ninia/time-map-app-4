import { describe, expect, it } from 'vitest';
import { createCoordinate } from '../coordinate';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { asFeatureId } from '../ids';
import { detectTerminalOverlaps } from './overlap';

type Pt = readonly [number, number];
const ring = (points: readonly Pt[]): GeoRing => points.map(([x, y]) => createCoordinate(x, y));
const shape = (r: GeoRing): GeoMultiPolygon => [[r]];
const rect = (x: number, y: number, w: number, h: number): GeoRing =>
  ring([[x, y], [x+w, y], [x+w, y+h], [x, y+h]]);
const outer = rect(0, 0, 10, 10);
const hole = ring([[0, 0], [4, 1], [3, 2]]);
const high = ring([[0, 0], [1, 4], [2, 3]]);
const middle = ring([[0, 0], [4, 3], [3, 4]]);
function compare(a: GeoMultiPolygon, b: GeoMultiPolygon) {
  const terminals = [{ id: asFeatureId('a'), shape: a }, { id: asFeatureId('b'), shape: b }];
  const stock = { count: 0 }, candidate = { count: 0 };
  const expected = detectTerminalOverlaps(terminals, { counter: stock, seamTurns: [0] });
  const actual = detectTerminalOverlaps(terminals, { counter: candidate, seamTurns: [0], proveDisjointBeforeKernel: true });
  expect(actual).toEqual(expected);
  return { actual, stock: stock.count, candidate: candidate.count };
}
describe('B227: 正常な輪どうしの一点接触', () => {
  it('外周に一点で接する穴と同じ形の面は、輪の向きに依存せず積を省く', () => {
    for (const a of [outer, [...outer].reverse()]) for (const h of [hole, [...hole].reverse()]) {
      expect(compare([[a, h]], shape(hole))).toEqual({ actual: [], stock: 1, candidate: 0 });
    }
  });
  it('接点を先頭に持つ2つの穴が接する形を、穴の順序に依存せず省く', () => {
    const h1 = ring([[5, 5], [2, 4], [2, 6]]);
    const h2 = ring([[5, 5], [8, 4], [8, 6]]);
    for (const holes of [[h1, h2], [h2, h1]]) {
      expect(compare([[outer, ...holes]], shape(h1))).toEqual({ actual: [], stock: 1, candidate: 0 });
    }
  });
  it('外周と2つの穴が一点を共有するとき、全部の扇形から土地の有無を決める', () => {
    for (const holes of [[hole, high], [high, hole]]) {
      expect(compare([[outer, ...holes]], shape(hole))).toEqual({ actual: [], stock: 1, candidate: 0 });
      expect(compare([[outer, ...holes]], shape(high))).toEqual({ actual: [], stock: 1, candidate: 0 });
      const result = compare([[outer, ...holes]], shape(middle));
      expect(result.actual).toHaveLength(1); expect(result.candidate).toBe(1);
    }
  });
  it('両方の片が同じ座標で複数の輪を持つときも、実際の土地側で比べる', () => {
    const inner = ring([[0, 0], [2, .6], [2, 1]]);
    const b: GeoMultiPolygon = [[hole, inner]];
    expect(compare([[outer, hole, high]], b)).toEqual({ actual: [], stock: 1, candidate: 0 });
    const overlapping = compare([[outer, hole, high]], [[middle, ring([[0, 0], [2, 1.7], [1.7, 2]])]]);
    expect(overlapping.actual).toHaveLength(1); expect(overlapping.candidate).toBe(1);
  });
  it('複数輪の接点2か所を通るとき、最初の非共有点だけでは見えない重なりを残す', () => {
    const a = ring([[0, 0], [2, 3], [4, 0], [2, -1]]);
    const left = ring([[0, 0], [1, 1.3], [1, 1]]);
    const right = ring([[4, 0], [3, 1.3], [3, 1]]);
    const b = ring([[0, 0], [2, -3], [4, 0], [2, 1]]);
    const result = compare([[a, left, right]], shape(b));
    expect(result.actual).toHaveLength(1); expect(result.candidate).toBe(1);
  });
  it('外周から外へ出る穴・穴の重なり・辺共有・T字・複数点接触は旧経路へ', () => {
    const malformed: GeoRing[][] = [
      [outer, ring([[0, 0], [-2, 1], [-1, 3]])],
      [outer, hole, ring([[0, 0], [3, 1], [2, 3]])],
      [outer, ring([[0, 0], [3, 0], [1, 2]])],
      [outer, ring([[5, 0], [6, 2], [4, 2]])],
      [outer, ring([[0, 0], [5, 2], [10, 0], [5, 4]])],
    ];
    for (const a of malformed) expect(compare([a], shape(rect(1, 1, 1, 1))).candidate).toBe(1);
  });
  it('外周が自分の頂点に触れる形は従来へ', () => {
    const self = ring([[0,0],[5,0],[5,5],[0,5],[0,0],[-5,0],[-5,-5],[0,-5]]);
    expect(compare(shape(self), shape(rect(1,1,1,1))).candidate).toBe(1);
  });
});
