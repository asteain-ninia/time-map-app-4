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

  it('外周の外へ出ている穴の中を、面の中と読まない', () => {
    const cover = [box(-1, -1, 11, 11)];
    const outside: GeoMultiPolygon = [[...box(0, 0, 10, 10)[0]!, ...box(20, 0, 30, 10)[0]!]];
    const across: GeoMultiPolygon = [[...box(0, 0, 10, 10)[0]!, ...box(5, -5, 15, 15)[0]!]];
    expect(openDiscDeg2(outside, cover)).toBe(0);
    expect(openDiscDeg2(across, cover)).toBe(0);
    // 穴が 2 つ重なっていても、重なりの中は面の中ではない。
    const twoHoles: GeoMultiPolygon = [[...box(0, 0, 10, 10)[0]!, ...box(-1, -1, 7, 11)[0]!, ...box(3, -1, 11, 11)[0]!]];
    expect(openDiscDeg2(twoHoles, [])).toBe(0);
  });

  it('ほかの面の、輪が自分と重なって 2 重に囲む所と、穴の中も、覆われていると読む', () => {
    // 外周が (3,3)-(7,7) を 2 重にまわる。
    const twice: GeoMultiPolygon = [[ring([[-1, -1], [11, -1], [11, 11], [-1, 11], [-1, 3], [7, 3], [7, 7], [3, 7], [3, -1]])]];
    const holed: GeoMultiPolygon = [[...box(-1, -1, 11, 11)[0]!, ring([[4, 4], [4, 6], [6, 6], [6, 4]])]];
    expect(openDiscDeg2(box(3.5, 3.5, 6.5, 6.5), [twice])).toBe(0);
    expect(openDiscDeg2(box(0, 0, 10, 10), [holed])).toBe(0);
  });

  it('輪の無い片と、頂点の無い輪は、無いものとして読む', () => {
    const cover = [box(50, 0, 51, 1)];
    for (const empty of [[], [[]], [[], []], [[[]]]] as GeoMultiPolygon[]) {
      expect(openDisc(empty, [])).toEqual({ deg2: 0, perimeter: 0 });
      expect(openDisc(empty, cover)).toEqual({ deg2: 0, perimeter: openDisc([], cover).perimeter });
      expect(openDisc(box(0, 0, 10, 10), [empty])).toEqual(openDisc(box(0, 0, 10, 10), []));
      expect(openDisc([...box(0, 0, 10, 10), ...empty], cover)).toEqual(openDisc(box(0, 0, 10, 10), cover));
    }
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

  // 片と穴をでたらめに置く（穴が外周の外へ出る形・片どうしが重なる形を含む）。
  it('穴や片の置き方が壊れていても、見つけた円の広さは、本当に残る土地の広さを超えない', () => {
    const boxArb = fc.tuple(fc.nat(9), fc.nat(9), fc.integer({ min: 1, max: 8 }), fc.integer({ min: 1, max: 8 }));
    const pieceArb = fc.record({ outer: boxArb, holes: fc.array(boxArb, { maxLength: 3 }) });
    type Box = readonly [number, number, number, number];
    const holds = ([x, y, w, h]: Box, i: number, j: number): boolean => i >= x && i < x + w && j >= y && j < y + h;
    const ringOf = ([x, y, w, h]: Box): WorldCoordinate[] => [...box(x, y, x + w, y + h)[0]![0]!];
    let withLand = 0;
    fc.assert(fc.property(fc.array(pieceArb, { minLength: 1, maxLength: 3 }), fc.array(boxArb, { maxLength: 4 }), (pieces, list) => {
      let left = 0;
      for (let i = 0; i < 18; i += 1) for (let j = 0; j < 18; j += 1) {
        const own = pieces.some(({ outer, holes }) => holds(outer, i, j) && !holes.some((hole) => holds(hole, i, j)));
        if (own && !list.some((other) => holds(other, i, j))) left += 1;
      }
      const within = pieces.map(({ outer, holes }) => [ringOf(outer), ...holes.map(ringOf)]);
      const found = openDiscDeg2(within, list.map((other) => [[ringOf(other)]]));
      expect(found).toBeLessThanOrEqual(left + 1e-9);
      if (found > 0) withLand += 1;
    }), { numRuns: 500 });
    expect(withLand).toBeGreaterThan(50);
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
