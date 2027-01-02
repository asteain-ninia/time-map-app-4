// 引いて保存できる形にする処理について、面積の検算の幅と結果の形を検証する。継ぎ目にかかる子の入り
// 口ごとの検査は `direct-domain.seam-child.test.ts` で行う。

import { rectangleRing as box } from '../../test-support/geometry-inputs';
import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { countLongEdgesInMultiPolygon } from '../geo/long-edge';
import { QUANTIZE_SCALE, type GeoRing } from '../geometry/index';

import {
  areasMatchWithinRounding,
  landWithinRoundingOf,
  netLonLatArea,
  sameLandAcrossSeam,
  subtractAcrossSeam,
  uniteAcrossSeam,
} from './subtract-across-seam';

const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);

describe('面積の検算の幅', () => {
  // 周の長さ 100 度の形は、頂点を 1 格子ずらしても 100 × 1e-7 = 1e-5 度²しか変わらない。
  const PERIMETER = 100;
  const ROUNDING = PERIMETER / QUANTIZE_SCALE;

  it('丸めの幅の中なら合うと言う', () => {
    expect(areasMatchWithinRounding(1000, 1000 + ROUNDING, PERIMETER)).toBe(true);
  });

  it('丸めの幅の 2 倍の差は合わないと言う（大きな面でも、面積に比例して緩めない）', () => {
    expect(areasMatchWithinRounding(1000, 1000 + 2 * ROUNDING, PERIMETER)).toBe(false);
    expect(areasMatchWithinRounding(1_000_000, 1_000_000 + 2 * ROUNDING, PERIMETER)).toBe(false);
  });

  it('幅いっぱいの面積 3,985 の面で、0.01 度²の子のぶんが消えると合わない', () => {
    // 実データの「ヴィオニア大陸付近の領域01」の大きさ。周の長さは約 800 度（面積に比例した 1e-5 では 0.04 まで通っていた）。
    expect(areasMatchWithinRounding(3985, 3985.01, 800)).toBe(false);
  });
});

describe('subtractAcrossSeam', () => {
  it('どの周にある引く形でも引ける', () => {
    for (const turn of [-360, 0, 360]) {
      const r = subtractAcrossSeam(
        [[box(170, 0, 190, 10)]],
        [[box(181 + turn, 2, 183 + turn, 4)]],
        [],
      );
      if (r.kind !== 'ok') throw new Error(r.kind);
      expect(netLonLatArea(r.shape)).toBeCloseTo(200 - 4, 6);
    }
  });

  it('全部覆われると empty', () => {
    expect(subtractAcrossSeam([[box(0, 0, 10, 10)]], [[box(-1, -1, 11, 11)]], []).kind).toBe('empty');
  });

  it('差分の面積は点を打つ前の値で、結果に長い辺が残らない', () => {
    const wide = [c(0, 0), c(100, 0), c(200, 0), c(300, 0), c(300, 10), c(200, 10), c(100, 10), c(0, 10)];
    const r = subtractAcrossSeam([[wide]], [[box(100, 2, 110, 4)]], []);
    if (r.kind !== 'ok') throw new Error(r.kind);
    expect(r.area).toBeCloseTo(3000 - 20, 6);
    expect(countLongEdgesInMultiPolygon(r.shape)).toBe(0);
  });

  it('消えた点を元の座標で辺へ戻す', () => {
    const r = subtractAcrossSeam(
      [[[c(0, 0), c(10, 0), c(20, 0), c(20, 10), c(0, 10)]]],
      [[box(5, 2, 6, 3)]],
      [c(10, 0)],
    );
    if (r.kind !== 'ok') throw new Error(r.kind);
    expect(r.shape[0]![0]!.some((q) => q.lon === 10 && q.lat === 0)).toBe(true);
  });

  it('穴が外周からはみ出す引く形でも、外周だけの範囲で写しを判定する', () => {
    const subject = [[[c(0, 0), c(10, 1), c(9, 11), c(-1, 10)]]];
    const clip = [[box(20, 0, 30, 10), [c(5, 2.3), c(5, 7.9), c(25, 8.7), c(25, 3.1)]]];
    const r = subtractAcrossSeam(subject, clip, []);
    // 外周どうしは離れているため複製は空になり、引かれる側がそのまま残る。
    if (r.kind !== 'ok') throw new Error(r.kind);
    expect(r.area).toBeCloseTo(netLonLatArea(subject), 6);
  });
});

describe('一直線の片がある形（B409）', () => {
  // 目盛りの上で一直線の部分（面積のない部分）と有効な面。集合演算の出力処理で一直線上に並ぶ輪郭を
  // エラーとする実装では、引き算・同じ土地かの判定・足し合わせがすべてエラー／不一致になっていた。
  // 出力処理で除外するため、結果は有効な面だけになる。
  const collinear = [c(0, 0), c(0.1, 0.3), c(0.3, 0.9)];
  const land = [[collinear], [box(10, 10, 15, 15)]];

  it('引き算は断らず、面積の無い片を残さない', () => {
    const r = subtractAcrossSeam(land, [[box(11, 11, 12, 12)]], []);
    if (r.kind !== 'ok') throw new Error(r.kind);
    expect(r.shape).toHaveLength(1);
    expect(r.area).toBeCloseTo(25 - 1, 6);
  });

  it('同じ土地かの判定は、面積の無い片の有無で変わらない', () => {
    expect(sameLandAcrossSeam(land, [[box(10, 10, 15, 15)]])).toBe(true);
  });

  it('足し合わせは断らず、実のある面だけを返す', () => {
    const united = uniteAcrossSeam([[[collinear]], [[box(10, 10, 15, 15)]]], 0);
    expect(united).toHaveLength(1);
    expect(netLonLatArea(united!)).toBeCloseTo(25, 6);
  });
});

describe('削る側が元の土地の外へ出ていないか（片方向）', () => {
  const original = [[box(0, 0, 10, 10)]];

  it('東へ1目盛りだけはみ出す形は、丸めの細片として通る', () => {
    expect(landWithinRoundingOf([[box(0, 0, 10 + 1 / QUANTIZE_SCALE, 10)]], original)).toBe(true);
  });

  it('東へ0.001はみ出す形は、面積が小さくても幅で断る', () => {
    expect(landWithinRoundingOf([[box(0, 0, 10.001, 10)]], original)).toBe(false);
  });

  it('正当に縮んだ形は通る', () => {
    expect(landWithinRoundingOf([[box(0, 0, 5, 10)]], original)).toBe(true);
  });

  it('西へ0.001ずれた形は断る', () => {
    expect(landWithinRoundingOf([[box(-0.001, 0, 9.999, 10)]], original)).toBe(false);
  });

  it('斜めの切り口の角が目盛りへ丸められて細片ぶんはみ出す形は通る（差分が潰れる形）', () => {
    const triangle = [[[c(0, 0), c(10, 0), c(5, 9)]]];
    const trimmed = [[[c(0, 0), c(4.9, 0), c(6.6883117, 5.961039), c(5, 9)]]];
    expect(landWithinRoundingOf(trimmed, triangle)).toBe(true);
    const pushedOut = [[[c(0, 0), c(4.9, 0), c(6.69, 5.961039), c(5, 9)]]];
    expect(landWithinRoundingOf(pushedOut, triangle)).toBe(false);
  });
});

describe('もとから細い飛び地を持つ面の引き算（B921）', () => {
  /** 辺から半目盛りしか離れていない三角形。 */
  const thin: GeoRing = [c(30, 0), c(50, 0.0000001), c(40, 0.0000001)];

  it('本土だけを覆っても、覆っていない飛び地は残る', () => {
    const cut = subtractAcrossSeam([[box(0, 0, 10, 10)], [thin]], [[box(-1, -1, 11, 11)]], [], undefined, {
      allowCollapsedTrimTriangle: true,
    });
    expect(cut.kind === 'ok' && cut.shape.flat(2).map((p) => p.lon).sort((a, b) => a - b)).toEqual([30, 40, 50]);
  });
});
