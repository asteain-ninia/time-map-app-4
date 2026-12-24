// Q46: Test the exact half-open representative branch, not just random
// coordinates in its interior.
import { describe, expect, it } from 'vitest';
import { createCoordinate } from '../coordinate';
import { isRepresentativeRing, foldedCoordinate, referenceLonForPair, unwrapRingClosed, maxAdjacentLonGap, anchorLonToRef, wholeTurnsOver, ringLonExtentCenter, alignMultiPolygon, replicateAcrossSeam, commonLonFrame } from './seam';

describe('経度の代表範囲の両端', () => {
  it('−180 は代表範囲に入り、+180 は入らない', () => {
    const west = createCoordinate(-180, 12);
    const east = createCoordinate(180, 12);
    expect(isRepresentativeRing([west, createCoordinate(-179.9999999, 0), createCoordinate(179.9999999, 0)])).toBe(true);
    expect(isRepresentativeRing([west, east])).toBe(false);
    expect(isRepresentativeRing([createCoordinate(-180.0000001, 0)])).toBe(false);
    expect(foldedCoordinate(east)).toEqual(west);
  });
});

it('空の第1面からは周の基準を取らず、第2面の外周を使う', () => {
  const ring = [createCoordinate(40, 0), createCoordinate(44, 0), createCoordinate(44, 4), createCoordinate(40, 4)];
  expect(referenceLonForPair([], [[ring]])).toBe(42);
  expect(referenceLonForPair([[ring]], [])).toBe(42);
  expect(referenceLonForPair([], [])).toBe(0);
});
it('空の閉じた輪は先頭の無いまま空の輪を返す', () => {
  expect(unwrapRingClosed([])).toEqual([]);
  expect(unwrapRingClosed([createCoordinate(-180, 1)])).toEqual([createCoordinate(-180, 1)]);
});

it('空の輪の中心と隣り合う経度差を、値そのものから返す', () => {
  expect(ringLonExtentCenter([])).toBe(0);
  expect(maxAdjacentLonGap([])).toBe(0);
  expect(maxAdjacentLonGap([createCoordinate(0, 0)])).toBe(0);
  expect(maxAdjacentLonGap([createCoordinate(0, 0), createCoordinate(10, 0), createCoordinate(-20, 0)])).toBe(30);
});
it('非有限の周の範囲は空、有限の角を非有限な基準へ動かさない', () => {
  expect(anchorLonToRef(10, Infinity)).toBe(10);
  expect(anchorLonToRef(10, NaN)).toBe(10);
  expect(wholeTurnsOver(0, 10, -Infinity, 20)).toEqual([]);
  expect(wholeTurnsOver(0, 10, 0, Infinity)).toEqual([]);
  expect(wholeTurnsOver(0, 10, 10, 20)).toEqual([0]); // 接するだけでもかかる
});

it('外周の無い片を無理に整列・複製せず、空の周の基準は0', () => {
  expect(alignMultiPolygon([[]], 0)).toEqual([[]]);
  expect(replicateAcrossSeam([[]])).toEqual([]);
  expect(commonLonFrame([[[]]])).toEqual({ ref:0, wraps:false });
});
it('引く面の写しは対象の経度範囲に触れるものだけ作る', () => {
  const rect = (west: number, east: number) => [
    [createCoordinate(west,0), createCoordinate(east,0), createCoordinate(east,4), createCoordinate(west,4)],
  ];
  const clip = [rect(10,20)];
  expect(replicateAcrossSeam(clip,[rect(20,25)])).toEqual(clip);
  expect(replicateAcrossSeam(clip,[rect(380,385)])).toEqual([rect(370,380)]);
  expect(replicateAcrossSeam(clip,[rect(30,35)])).toEqual([]);
});
