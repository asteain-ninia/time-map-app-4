// 打った点を、直前の点から短いほうでつながる周へ置く決まり（FR-07）。点を打つ道具と、カーソルを追う点の描画が
// 同じ 1 本を呼ぶ。
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { hasLongEdge, placedShortWay } from './long-edge';

const place = (previous: number, lon: number): number =>
  placedShortWay(createCoordinate(previous, 0), createCoordinate(lon, 5)).lon;

describe('placedShortWay', () => {
  it.each([
    ['右端から左端へ', 170, -170, 190],
    ['左端から右端へ', -170, 170, -190],
    ['端の外にある点から', 190, -160, 200],
    ['何周も離れた点', 1000, -100, 980],
    ['目盛りの上で 180 度をわずかに超える', 0, 180.0000001, -179.9999999],
  ])('180 度を超えたら短いほうへ置く: %s', (_name, previous, lon, expected) => {
    expect(place(previous, lon)).toBe(expected);
  });

  it.each([
    ['続けて打った点', 170, 190],
    ['180 度にわずかに足りない', 0, 179.9999999],
    ['東へちょうど 180 度', 0, 180],
    ['西へちょうど 180 度', 0, -180],
    ['目盛りの上でちょうど 180 度', 89.9, 269.9],
  ])('180 度以下なら、渡した点をそのまま返す: %s', (_name, previous, lon) => {
    const point = createCoordinate(lon, 5);
    expect(placedShortWay(createCoordinate(previous, 0), point)).toBe(point);
  });

  it('最初の点は動かさない', () => {
    const point = createCoordinate(530, 5);
    expect(placedShortWay(undefined, point)).toBe(point);
  });

  it('目盛りの上の点は、ずらしても目盛りの上に残る', () => {
    expect(place(170, -176.1234567)).toBe(183.8765433);
  });

  it('ちょうど 180 度の辺は、長い辺として残る', () => {
    const a = createCoordinate(89.9, 0);
    expect(hasLongEdge([a, placedShortWay(a, createCoordinate(269.9, 0))], false)).toBe(true);
  });
});
