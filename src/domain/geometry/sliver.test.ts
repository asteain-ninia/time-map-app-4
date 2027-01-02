import { describe, expect, it } from 'vitest';

import { isSliverPolygon } from './sliver';

type Point = readonly [number, number];

/**
 * 長さ 1000・幅 `width` の帯を、`angle` 度だけ回転させた形。`land` があれば、帯の終わりに一辺がその長さの四角を
 * 付ける。
 */
const strip = (width: number, angle: number, land?: number): readonly Point[] => {
  const turn = (angle * Math.PI) / 180;
  const flat: Point[] =
    land === undefined
      ? [[0, 0], [1000, 0], [1000, width], [0, width]]
      : [[0, 0], [1000, 0], [1000, -land / 2], [1000 + land, -land / 2], [1000 + land, land / 2], [1000, land / 2], [1000, width], [0, width]];
  return flat.map(([x, y]) => [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)]);
};

describe('isSliverPolygon: 多角形の全部の所が決まった幅より細いか', () => {
  it('頂点が 2 万個ある細長い帯も、すぐに判定する', () => {
    const west = Array.from({ length: 10_000 }, (_, k): [number, number] => [Math.sin(k / 9) * 40, k * 50]);
    const band = [...west, ...west.map(([x, y]): [number, number] => [x + 0.4, y]).reverse()];
    const started = performance.now();
    expect(isSliverPolygon([band], 0.5)).toBe(true);
    // 台形ごとに全部の辺を見る形では 10 秒を超える。
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  const angles = [0, 1, 40, 45, 89, 90, 135];

  it.each(angles)('%d 度の向きの帯は、帯の幅で見分ける', (angle) => {
    expect(isSliverPolygon([strip(0.4, angle)], 0.5)).toBe(true);
    expect(isSliverPolygon([strip(0.6, angle)], 0.5)).toBe(false);
  });

  it.each(angles)('%d 度の向きの細い帯の端に小さな土地が付いていれば、細片と言わない', (angle) => {
    expect(isSliverPolygon([strip(0.4, angle, 6)], 0.5)).toBe(false);
  });

  it('終わりに始点を繰り返した輪でも答えは同じ', () => {
    for (const ring of [strip(0.4, 40), strip(0.4, 40, 6)]) {
      expect(isSliverPolygon([[...ring, ring[0]!]], 0.5)).toBe(isSliverPolygon([ring], 0.5));
    }
  });

  it('頂点の縦の間隔が 1 の横長の土地は、幅 0.75 では細片と言わず、幅 1 では細片と読んでしまう', () => {
    // 高さ 10・横 1000。左右の辺に 1 ごとに頂点があるので、どの台形も高さ 1 になる。
    const rows = Array.from({ length: 11 }, (_, y) => y);
    const land: Point[] = [...rows.map((y): Point => [1000, y]), ...rows.reverse().map((y): Point => [0, y])];
    expect(isSliverPolygon([land], 0.75)).toBe(false);
    expect(isSliverPolygon([land], 1)).toBe(true);
  });

  it('穴に削られて縁だけが残る形は、残った縁の幅で見る', () => {
    const outer: Point[] = [[0, 0], [100, 0], [100, 100], [0, 100]];
    const hole = (gap: number): Point[] => [[gap, gap], [gap, 100 - gap], [100 - gap, 100 - gap], [100 - gap, gap]];
    expect(isSliverPolygon([outer, hole(0.4)], 0.5)).toBe(true);
    expect(isSliverPolygon([outer, hole(3)], 0.5)).toBe(false);
  });
});
