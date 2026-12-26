import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { openDisc } from './open-disc';
import type { GeoMultiPolygon } from './types';

const openDiscDeg2 = (within: GeoMultiPolygon, others: readonly GeoMultiPolygon[]): number => openDisc(within, others).deg2;
const ring = (points: readonly (readonly [number, number])[]): WorldCoordinate[] =>
  points.map(([lon, lat]) => ({ ...createCoordinate(0, lat), lon }));
const box = (w: number, s: number, e: number, n: number): GeoMultiPolygon => [[ring([[w, s], [e, s], [e, n], [w, n]])]];

describe('ほかの面を全部除いた土地に収まる円', () => {
  it('ほかの面が無ければ、面の中に円を取る', () => {
    const found = openDiscDeg2(box(0, 0, 10, 10), []);
    expect(found).toBeGreaterThan(50);
    expect(found).toBeLessThanOrEqual(25 * Math.PI + 1e-9);
  });

  it('1 枚で、または合わせて全部覆われる面では 0', () => {
    expect(openDiscDeg2(box(0, 0, 10, 10), [box(-1, -1, 11, 11)])).toBe(0);
    expect(openDiscDeg2(box(0, 0, 10, 10), [box(-1, -1, 6, 11), box(5, -1, 11, 11)])).toBe(0);
  });

  it('穴の中には取らない', () => {
    const holed: GeoMultiPolygon = [[box(0, 0, 10, 10)[0]![0]!, ring([[1, 1], [1, 9], [9, 9], [9, 1]])]];
    expect(openDiscDeg2(holed, [])).toBeLessThanOrEqual(Math.PI * 0.25 + 1e-9);
  });

  it('ほかの面の、輪が自分と重なって 2 重に囲む所と、穴の中も、覆われていると読む', () => {
    // 外周が (3,3)-(7,7) を 2 重にまわる。
    const twice: GeoMultiPolygon = [[ring([[-1, -1], [11, -1], [11, 11], [-1, 11], [-1, 3], [7, 3], [7, 7], [3, 7], [3, -1]])]];
    const holed: GeoMultiPolygon = [[...box(-1, -1, 11, 11)[0]!, ring([[4, 4], [4, 6], [6, 6], [6, 4]])]];
    expect(openDiscDeg2(box(3.5, 3.5, 6.5, 6.5), [twice])).toBe(0);
    expect(openDiscDeg2(box(0, 0, 10, 10), [holed])).toBe(0);
  });

  it('輪の長さの合計は、離れたほかの面と穴の分も数える', () => {
    expect(openDisc(box(0, 0, 10, 10), [box(50, 0, 51, 1)]).perimeter).toBeCloseTo(44);
  });

  it('日付変更線をまたぐ面どうしは、経度を折り返して書いても、連続した値で書いても、同じ土地として除く', () => {
    const folded = (w: number, s: number, e: number, n: number): GeoMultiPolygon =>
      [[box(w, s, e, n)[0]![0]!.map((c) => (c.lon >= 180 ? { ...c, lon: c.lon - 360 } : c))]];
    const cover = [170, -1, 190, 11] as const, open = [160, -1, 182, 11] as const;
    for (const within of [box(175, 0, 185, 10), folded(175, 0, 185, 10)]) {
      for (const write of [box, folded]) {
        expect(openDiscDeg2(within, [write(...cover)])).toBe(0);
        expect(openDiscDeg2(within, [write(...open)])).toBeCloseTo(Math.PI * 1.5 ** 2, 5);
      }
    }
    expect(openDiscDeg2(folded(175, 0, 185, 10), [box(-190, -1, -170, 11)])).toBe(0);
  });

  // 格子にそろった四角で、覆われていない升の数を数えて突き合わせる。
  it('見つけた円の広さは、本当に残る土地の広さを超えない', () => {
    const boxArb = fc.tuple(fc.nat(9), fc.nat(9), fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 8 }));
    fc.assert(fc.property(fc.array(boxArb, { maxLength: 9 }), fc.integer({ min: -1, max: 1 }), (list, turn) => {
      let left = 0;
      for (let i = 0; i < 10; i += 1) for (let j = 0; j < 10; j += 1) {
        if (!list.some(([x, y, w, h]) => i >= x && i < x + w && j >= y && j < y + h)) left += 1;
      }
      const others = list.map(([x, y, w, h]) => box(x + turn * 360, y, x + w + turn * 360, y + h));
      const found = openDiscDeg2(box(0, 0, 10, 10), others);
      expect(found).toBeLessThanOrEqual(left + 1e-9);
      // 升 1 つでも残れば、16 本の線のどれかがその升を通る。
      if (left > 0) expect(found).toBeGreaterThan(0);
    }));
  });
});
