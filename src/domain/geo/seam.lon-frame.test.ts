// B231 — いくつもの面を 1 つの経度の枠へ載せる基準（`commonLonFrame`）と、その枠への載せ方
// （`placeInLonFrame`）。
//
// 基準は面の並びによらず 1 つに決まり、一周しない集まりでは、どの片も基準 ±180 度の窓に収まる。
// 期待値はどれも、手で組んだ形から書いている（実装の出力を写さない）。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import type { GeoMultiPolygon } from '../geometry/index';
import {
  LONGITUDE_PERIOD,
  commonLonFrame,
  placeInLonFrame,
  wrapLonDeg,
} from './index';

const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);

/** 連続の経度で書いた四角を、保存される経度（代表区間へ畳んだ値）で返す。辺は 30 度ごとに点を打つ。 */
function storedBox(west: number, south: number, east: number, north: number): WorldCoordinate[] {
  const out: WorldCoordinate[] = [];
  const steps = Math.max(1, Math.ceil((east - west) / 30));
  const at = (i: number): number => west + ((east - west) * i) / steps;
  for (let i = 0; i < steps; i += 1) out.push(c(at(i), south));
  out.push(c(east, south), c(east, north));
  for (let i = steps - 1; i > 0; i -= 1) out.push(c(at(i), north));
  out.push(c(west, north));
  return out.map((p) => c(wrapLonDeg(p.lon), p.lat));
}

const area = (west: number, east: number, south = 0, north = 10): GeoMultiPolygon => [
  [storedBox(west, south, east, north)],
];

/** 載せたあとの、全部の片の経度の範囲。 */
function lonRange(placed: readonly GeoMultiPolygon[]): { min: number; max: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const mp of placed) {
    for (const piece of mp) {
      for (const p of piece[0] ?? []) {
        min = Math.min(min, p.lon);
        max = Math.max(max, p.lon);
      }
    }
  }
  return { min, max };
}

describe('commonLonFrame: 面の集まりに共通の経度の基準', () => {
  it('覆わない最も広い区間の真裏を基準にする', () => {
    // 覆うのは 0〜100 と 200〜250。覆わない区間は 100〜200（幅 100）と 250〜360（幅 110）。
    // 広いほう（250〜360、中央 305）の真裏 125 が基準。
    expect(commonLonFrame([area(0, 100), area(200, 250)])).toEqual({ ref: 125, wraps: false });
  });

  it('継ぎ目をまたぐ面でも、覆わない区間で基準を決める', () => {
    // 170〜200（保存は 170〜-160）と -100〜-80。覆わない区間は -160〜-100（60）と -80〜170（250）。
    // 広いほうの中央 45 の真裏 -135。
    const frame = commonLonFrame([area(170, 200), area(-100, -80)]);
    expect(frame.wraps).toBe(false);
    expect(frame.ref).toBe(-135);
  });

  it('同じ幅の区間が 2 つあれば、経度の小さいほうを選ぶ（並びで変わらない）', () => {
    // 0〜10 と 180〜190。覆わない区間は 10〜180 と 190〜360（どちらも 170）。経度の小さいほう
    // （-170 から始まる 190〜360）の中央 -85 の真裏 95。
    expect(commonLonFrame([area(0, 10), area(180, 190)])).toEqual({ ref: 95, wraps: false });
    expect(commonLonFrame([area(180, 190), area(0, 10)])).toEqual({ ref: 95, wraps: false });
  });

  it('接する面のあいだには区間を作らない', () => {
    // -180〜0 と 0〜180 は一周を覆う。
    expect(commonLonFrame([area(-180, 0), area(0, 180)]).wraps).toBe(true);
    // 120 度ずつ 3 枚（継ぎ目をまたぐものを含む）。
    expect(commonLonFrame([area(100, 220), area(220, 340), area(-20, 100)]).wraps).toBe(true);
  });

  it('格子に乗らない座標で接する面のあいだにも区間を作らない（端を別々に丸める）', () => {
    // 手で書き換えたファイルなどの頂点は、量子化の格子（1e-7 度）に乗らないまま読み込まれる。
    // 西の片の終わりと東の片の始まりは同じ座標 10.00000006。始まりと幅を別々に丸めると、西の
    // 終わりが 10.0000000、東の始まりが 10.0000001 になり、偽の切れ目になる。
    const areas = [area(0.00000004, 10.00000006), area(10.00000006, 20), area(20, 140), area(140, 260), area(260, 360.00000004)];
    expect(commonLonFrame(areas).wraps).toBe(true);
    expect(commonLonFrame([...areas].reverse()).wraps).toBe(true);
  });

  it('1 枚で一周する面と、極を覆う面は一周とする', () => {
    expect(commonLonFrame([area(-180, 180, -90, -65), area(0, 10)])).toEqual({ ref: 0, wraps: true });
    expect(commonLonFrame([area(-180, 180, 65, 90)])).toEqual({ ref: 0, wraps: true });
  });

  it('空の集まりは基準 0 の窓', () => {
    expect(commonLonFrame([])).toEqual({ ref: 0, wraps: false });
    expect(commonLonFrame([[]])).toEqual({ ref: 0, wraps: false });
  });

  it('でたらめな面の集まり: 並びを変えても同じ基準で、一周しなければ全部の片が窓に収まる（性質）', () => {
    const areaArb = fc
      .record({ west: fc.integer({ min: -180, max: 179 }), width: fc.integer({ min: 1, max: 200 }) })
      .map(({ west, width }) => area(west, west + width));
    fc.assert(
      fc.property(fc.array(areaArb, { minLength: 1, maxLength: 8 }), (areas) => {
        const frame = commonLonFrame(areas);
        expect(commonLonFrame([...areas].reverse())).toEqual(frame);
        if (frame.wraps) return;
        const { min, max } = lonRange(placeInLonFrame(areas, frame));
        expect(min).toBeGreaterThanOrEqual(frame.ref - LONGITUDE_PERIOD / 2);
        expect(max).toBeLessThanOrEqual(frame.ref + LONGITUDE_PERIOD / 2);
      }),
      { numRuns: 300 },
    );
  });
});

describe('placeInLonFrame: 枠への載せ方', () => {
  // 日付変更線をまたぐ穴つきの片と、離れた島を、1 つの面に入れる。
  const islandAndHole: GeoMultiPolygon = [
    [storedBox(170, 0, 200, 20), storedBox(176, 4, 194, 16)],
    [storedBox(-60, 30, -50, 40)],
  ];
  const box = (west: number, south: number, east: number, north: number): WorldCoordinate[] =>
    [c(west, south), c(east, south), c(east, north), c(west, north)];

  const mainAt = (delta: number) => [
    box(-190 + delta, 0, -160 + delta, 20),
    box(-184 + delta, 4, -166 + delta, 16),
  ];
  const islandAt = (delta: number) => [box(-60 + delta, 30, -50 + delta, 40)];

  it('一周しない枠では、穴も島も同じ面に全て残し、座標と頂点の順を保つ', () => {
    const areas = [islandAndHole];
    const frame = commonLonFrame(areas);
    // -50〜170 の空白が最長、中央 60 の反対側 -120。
    expect(frame).toEqual({ ref: -120, wraps: false });
    expect(placeInLonFrame(areas, frame)).toEqual([[mainAt(0), islandAt(0)]]);
  });

  it('一周する枠では、穴の入った片も島も全て同じ周の写しを持つ', () => {
    const areas = [islandAndHole, area(-180, 180, -90, -65)];
    const frame = commonLonFrame(areas);
    expect(frame).toEqual({ ref: 0, wraps: true });
    const placed = placeInLonFrame(areas, frame);
    expect(placed).toHaveLength(2);
    // 元の面の 2 片×3 周。穴は外周と同じ量をずらし、別の面とは混ぜない。
    expect(placed[0]).toHaveLength(6);
    for (const delta of [-360, 0, 360]) {
      expect(placed[0]).toContainEqual(mainAt(delta));
      expect(placed[0]).toContainEqual(islandAt(delta));
    }
  });
  it('一周しない枠では、面ごとに 1 つずつ載せる', () => {
    const areas = [area(170, 200), area(-100, -80)];
    const placed = placeInLonFrame(areas, commonLonFrame(areas));
    expect(placed).toHaveLength(2);
    // 基準 -135 の窓（-315〜45）に、170〜200 は -190〜-160 として入る。
    expect(lonRange([placed[0]!])).toEqual({ min: -190, max: -160 });
    expect(lonRange([placed[1]!])).toEqual({ min: -100, max: -80 });
  });

  it('一周する枠では、片ごとに ±360 度の写しを同じ面に並べる', () => {
    const areas = [area(-180, 180, -90, -65), area(0, 10)];
    const frame = commonLonFrame(areas);
    const placed = placeInLonFrame(areas, frame);
    expect(placed).toHaveLength(2);
    expect(placed.map((mp) => mp.length)).toEqual([3, 3]);
    expect(lonRange([placed[0]!])).toEqual({ min: -540, max: 540 });
    expect(lonRange([placed[1]!])).toEqual({ min: -360, max: 370 });
  });
});
