// Q46: B551 - touching only the end of a drawing must still count as gaining
// contact with a periodically shifted component. Equality at the bbox edge
// is not a disjoint interval.
import { describe, expect, it } from 'vitest';
import { createCoordinate } from '../coordinate';
import { alignMultiPolygon } from '../geo/seam';
import { pointInPolygon, POINT_LOCATION, type GeoMultiPolygon } from '../geometry';
import { hole, leaf, territory, store } from '../ring-edit/fixtures';
import { createOpenKnifeLine } from './knife-line';
import { alignFaceToDrawing, checkSplittable, SPLIT_CHECK_STATUS, SPLIT_REJECT } from './split-geometry';

const rect = (west: number, east: number) => [
  createCoordinate(west, 0), createCoordinate(east, 0),
  createCoordinate(east, 10), createCoordinate(west, 10),
];

describe('片に触れる線の範囲の等号', () => {
  it('線の最後が、別の周にある片の西端にちょうど触れる', () => {
    const mp: GeoMultiPolygon = [[rect(0, 10)], [rect(-170, -160)]];
    const usual = alignMultiPolygon(mp, 5);
    expect(usual[1]?.[0]?.[0]?.lon).toBe(-170);
    const drawing = [createCoordinate(20, 5), createCoordinate(190, 5)];
    const aligned = alignFaceToDrawing(mp, usual, drawing, false);
    expect(aligned[0]).toEqual(usual[0]);
    expect(aligned[1]?.[0]).toEqual(rect(190, 200));
    const short = [createCoordinate(20, 5), createCoordinate(189, 5)];
    expect(alignFaceToDrawing(mp, usual, short, false)).toBe(usual);
  });
});

it('穴の中で終わる線の延長は、全体の弦でなく曲がった刃の最後の辺に沿う（B69）', () => {
  const face = leaf('F', [territory('main', ['a','b','c','d']), hole('lake', ['e','f','g','h'], 'main')]);
  const vertices = store(['a',0,0], ['b',10,0], ['c',10,10], ['d',0,10], ['e',6,1], ['f',9,1], ['g',9,9], ['h',6,9]);
  const line = [createCoordinate(-5,0), createCoordinate(5,5), createCoordinate(8,5)];
  for (const points of [line, [...line].reverse()]) {
    const result = checkSplittable(face, vertices, createOpenKnifeLine(points));
    expect(result.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (result.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(result.reason);
    expect(result.cutsBeyondLine).toBe(true);
    const pieces = (result.pieces ?? [result.sideA,result.sideB]).map(p => p.area);
    const at = (lat: number) => pieces.findIndex(mp => mp.some(poly => pointInPolygon(createCoordinate(9.5,lat), poly) === POINT_LOCATION.Inside));
    expect(at(4.9)).toBeGreaterThanOrEqual(0);
    expect(at(5.1)).toBeGreaterThanOrEqual(0);
    expect(at(4.9)).not.toBe(at(5.1));
  }
});

it('1 本の分断線は、境の上で始まるだけでは外から外への貫通にならない（FR-90）', () => {
  const f = leaf('F', [territory('main', ['a','b','c','d'])]);
  const vs = store(['a',0,0], ['b',10,0], ['c',10,10], ['d',0,10]);
  expect(checkSplittable(f, vs, createOpenKnifeLine([createCoordinate(0,5), createCoordinate(12,5)])))
    .toMatchObject({status:SPLIT_CHECK_STATUS.NotSplittable, reason:SPLIT_REJECT.DoesNotPierce});
  expect(checkSplittable(f, vs, createOpenKnifeLine([createCoordinate(-1,5), createCoordinate(12,5)])).status)
    .toBe(SPLIT_CHECK_STATUS.Splittable);
});
