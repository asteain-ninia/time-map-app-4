// 変異検査で見つかったテストの漏れ（M14）。coordinate・ids・attributes のうち、既存の検査では
// 片側だけのケースや境界ちょうどが確認できていなかった箇所をテストで固定する。

import { describe, expect, it } from 'vitest';

import { DECORATIVE_OPEN_END_YEAR, envelopeOfPeriods } from './attributes';
import { MAX_COORDINATE_MAGNITUDE, coordinatesEqual, createCoordinate } from './coordinate';
import { sameStringList } from './ids';

describe('createCoordinate の片側だけの不正', () => {
  it('経度だけ・緯度だけが有限でなければ断る', () => {
    expect(() => createCoordinate(Number.NaN, 0)).toThrow(RangeError);
    expect(() => createCoordinate(0, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => createCoordinate(Number.NEGATIVE_INFINITY, 0)).toThrow(RangeError);
    expect(() => createCoordinate(0, Number.NaN)).toThrow(RangeError);
  });

  it('経度だけ・緯度だけが上限を超えれば断る', () => {
    expect(() => createCoordinate(MAX_COORDINATE_MAGNITUDE + 1, 0)).toThrow(RangeError);
    expect(() => createCoordinate(0, -(MAX_COORDINATE_MAGNITUDE + 1))).toThrow(RangeError);
  });

  it('上限ちょうどは受け付ける', () => {
    expect(createCoordinate(MAX_COORDINATE_MAGNITUDE, -MAX_COORDINATE_MAGNITUDE)).toEqual({
      lon: MAX_COORDINATE_MAGNITUDE,
      lat: -MAX_COORDINATE_MAGNITUDE,
    });
  });
});

describe('coordinatesEqual', () => {
  it('両方同じなら真、片方だけ違えば偽', () => {
    const a = createCoordinate(10, 20);
    expect(coordinatesEqual(a, createCoordinate(10, 20))).toBe(true);
    expect(coordinatesEqual(a, createCoordinate(11, 20))).toBe(false);
    expect(coordinatesEqual(a, createCoordinate(10, 21))).toBe(false);
  });
});

describe('sameStringList', () => {
  it('同じ配列・同じ並びの別の配列・空同士は真', () => {
    const a = ['x', 'y'];
    expect(sameStringList(a, a)).toBe(true);
    expect(sameStringList(a, ['x', 'y'])).toBe(true);
    expect(sameStringList([], [])).toBe(true);
  });

  it('長さが違う・要素が違う・順序が違えば偽', () => {
    expect(sameStringList(['x'], ['x', 'y'])).toBe(false);
    expect(sameStringList(['x', 'y'], ['x'])).toBe(false);
    expect(sameStringList(['x', 'y'], ['x', 'z'])).toBe(false);
    expect(sameStringList(['x', 'y'], ['y', 'x'])).toBe(false);
  });
});

describe('envelopeOfPeriods の片側だけ有限でない形', () => {
  it('開始だけ・終了だけが有限でなければ既定の包絡になる', () => {
    expect(
      envelopeOfPeriods([{ startYear: Number.POSITIVE_INFINITY, endYear: 500 }]),
    ).toEqual({ startYear: 0, endYear: DECORATIVE_OPEN_END_YEAR });
    expect(
      envelopeOfPeriods([{ startYear: 100, endYear: Number.NEGATIVE_INFINITY }]),
    ).toEqual({ startYear: 0, endYear: DECORATIVE_OPEN_END_YEAR });
  });
});
