// 計算ライブラリを呼ばずに答えの分かる組（B454・B820）。
import { afterEach, describe, expect, it, vi } from 'vitest';

import { difference, intersection, union } from './boolean-ops';
import polygonClipping from './polygon-clipping/polygon-clipping.js';
import type { GeoMultiPolygon } from './types';

const box = (west: number, south: number, east: number, north: number): GeoMultiPolygon => [[[
  { lon: west, lat: south }, { lon: east, lat: south }, { lon: east, lat: north }, { lon: west, lat: north },
]]];

afterEach(() => vi.restoreAllMocks());

describe('集合演算の近道', () => {
  it('外接矩形が離れている面の共通部分は、ライブラリを呼ばずに空と答える', () => {
    const spy = vi.spyOn(polygonClipping, 'intersection');
    const a = box(0, 0, 10, 10);
    for (const apart of [box(11, 0, 20, 10), box(-20, 0, -1, 10), box(0, 11, 10, 20), box(0, -20, 10, -1)]) {
      expect(intersection(a, apart)).toMatchObject({ status: 'ok', result: [] });
    }
    expect(spy).not.toHaveBeenCalled();
    expect(intersection(a, box(9, 9, 20, 20))).toMatchObject({ status: 'ok', result: box(9, 9, 10, 10) });
    expect(intersection(a, box(10, 0, 20, 10))).toMatchObject({ status: 'ok', result: [] });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('空の面との和と差は、引数 1 つで揃える', () => {
    const [unite, subtract] = [vi.spyOn(polygonClipping, 'union'), vi.spyOn(polygonClipping, 'difference')];
    // 重なる 2 片は、空の面との差でも 1 つにまとまる。
    const overlapping = [...box(0, 0, 10, 10), ...box(5, 0, 15, 10)];
    const whole = difference(overlapping, []);
    expect(whole).toEqual(union(overlapping, []));
    expect(whole).toMatchObject({ status: 'ok', result: [{ length: 1 }] });
    expect(subtract).not.toHaveBeenCalled();
    expect(unite.mock.calls.every((args) => args.length === 1)).toBe(true);
  });
});
