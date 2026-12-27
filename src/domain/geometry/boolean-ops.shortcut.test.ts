// 計算ライブラリを呼ばずに答えの分かる組（B454・B510・B820）。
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

describe('計算ライブラリが終わらずに打ち切った組', () => {
  const ring = (...at: readonly (readonly [number, number])[]): GeoMultiPolygon => [[at.map(([lon, lat]) => ({ lon, lat }))]];
  const a = ring([97, 54], [94, 50], [90, 47], [93, 47], [102, 44], [104, 40]);
  // 2 つ目の頂点 (94, 50) と 3 つ目の頂点 (93, 47) は a の頂点で、1 つ目との辺が a の辺とほぼ平行に交わる。
  const b = ring([103.1564804, 41.6870392], [94, 50], [93, 47]);

  it('同じ組の 2 回目からは、和・差・共通部分のどれでも、ライブラリを呼ばずに同じ断りを返す', () => {
    const spies = (['union', 'difference', 'intersection'] as const).map((op) => vi.spyOn(polygonClipping, op));
    const calls = () => spies.reduce((n, spy) => n + spy.mock.calls.length, 0);
    expect(intersection(a, b)).toEqual({ status: 'rejected', op: 'intersection', violations: [] });
    expect(calls()).toBe(1);
    expect(intersection(a, b)).toEqual({ status: 'rejected', op: 'intersection', violations: [] });
    expect(difference(a, b)).toEqual({ status: 'rejected', op: 'difference', violations: [] });
    expect(union(a, b)).toEqual({ status: 'rejected', op: 'union', violations: [] });
    expect(calls()).toBe(1);
  });

  it('座標が 1 目盛りでも違う組・入れ替えた組は計算し、覚える組は 8 つまで', () => {
    const endless = vi.spyOn(polygonClipping, 'intersection').mockImplementation(() => {
      throw new Error('Infinite loop when passing sweep line over endpoints (queue size too big).');
    });
    const pair = (i: number) => [box(0, 0, 10, 10), box(5, 5, 20 + i * 1e-7, 20)] as const;
    for (let i = 0; i < 9; i += 1) intersection(...pair(i));
    expect(endless).toHaveBeenCalledTimes(9);
    intersection(pair(8)[1], pair(8)[0]);
    expect(endless).toHaveBeenCalledTimes(10);
    intersection(...pair(8));
    expect(endless).toHaveBeenCalledTimes(10);
    intersection(...pair(0));
    expect(endless).toHaveBeenCalledTimes(11);
  });

  it('ほかの例外と、外接矩形が離れた組は覚えない', () => {
    const unite = vi.spyOn(polygonClipping, 'union').mockImplementation(() => {
      throw new Error('Unable to complete output ring');
    });
    union(box(0, 0, 10, 10), box(5, 5, 30, 30));
    union(box(0, 0, 10, 10), box(5, 5, 30, 30));
    expect(unite).toHaveBeenCalledTimes(2);
    unite.mockImplementation(() => {
      throw new Error('Infinite loop when passing sweep line over endpoints (queue size too big).');
    });
    union(box(0, 0, 10, 10), box(50, 50, 60, 60));
    expect(difference(box(0, 0, 10, 10), box(50, 50, 60, 60))).toMatchObject({ status: 'ok' });
  });
});
