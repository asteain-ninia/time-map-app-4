// 縮尺バーの目盛り（設計書 §B.5 の台帳 #11）を固定する。
//
// ここで守るのは「線の長さが目安に入ること」「縦と横が、中央の緯度で同じ距離を表すこと」と
// 「読めない入力では出さないこと」。

import { describe, expect, it } from 'vitest';

import {
  SCALE_BAR_MAX_PX,
  SCALE_BAR_MIN_PX,
  chooseScaleBar,
  formatDistance,
} from './scale-bar';

const EQUATOR_KM = 40_075;

describe('chooseScaleBar', () => {
  it('どの倍率・緯度でも、長いほうの線が目安の長さに入る', () => {
    for (const zoom of [0.5, 1, 2, 4, 16, 64, 256, 1024, 8192]) {
      for (const lat of [0, 45, -60, 84, 85, 90, -90]) {
        const bar = chooseScaleBar(zoom, EQUATOR_KM, lat);
        const label = `zoom=${String(zoom)} lat=${String(lat)}`;
        expect(bar, label).not.toBeNull();
        const longer = bar!.width ?? bar!.height;
        expect(longer, label).toBeGreaterThanOrEqual(SCALE_BAR_MIN_PX);
        expect(longer, label).toBeLessThanOrEqual(SCALE_BAR_MAX_PX);
        expect(bar!.height, label).toBeLessThanOrEqual(longer);
      }
    }
  });

  it('距離は 1/2/5 × 10^n のきりのよい値になる', () => {
    const bar = chooseScaleBar(4, EQUATOR_KM, 0);
    expect(bar).not.toBeNull();
    const mantissa = bar!.metres / Math.pow(10, Math.floor(Math.log10(bar!.metres)));
    expect([1, 2, 5]).toContain(Math.round(mantissa));
  });

  it('赤道では縦と横が同じ長さになる。目安の上限ちょうど（100px）の距離も選ぶ', () => {
    // 赤道 36km なら 1 度 = 100m。10px/度では 1px = 10m で、1km がちょうど 100px。
    expect(chooseScaleBar(10, 36, 0)).toEqual({ width: 100, height: 100, metres: 1000, label: '1 km' });
  });

  it('緯度 60 度では、横の線が縦の線の 2 倍になる。北と南で同じ', () => {
    for (const lat of [60, -60]) {
      const bar = chooseScaleBar(10, 36, lat)!;
      expect(bar.metres).toBe(500);
      expect(bar.width).toBeCloseTo(100, 6);
      expect(bar.height).toBeCloseTo(50, 6);
    }
  });

  it('極の近くでは縦の線だけにする', () => {
    expect(chooseScaleBar(10, 36, 84)!.width).not.toBeNull();
    for (const lat of [85, 90, -90]) {
      expect(chooseScaleBar(10, 36, lat)).toEqual({ width: null, height: 100, metres: 1000, label: '1 km' });
    }
  });

  it('読めない入力では **出さない**（「—」を描くと物差しとして嘘になる）', () => {
    expect(chooseScaleBar(0, EQUATOR_KM, 0)).toBeNull();
    expect(chooseScaleBar(-1, EQUATOR_KM, 0)).toBeNull();
    expect(chooseScaleBar(Number.NaN, EQUATOR_KM, 0)).toBeNull();
    expect(chooseScaleBar(4, 0, 0)).toBeNull();
    expect(chooseScaleBar(4, EQUATOR_KM, Number.NaN)).toBeNull();
    // 極端に小さい倍率では 1px あたりの距離がオーバーフローする。無限ループにならずに「出さない」
    // とする。
    expect(chooseScaleBar(Number.MIN_VALUE, EQUATOR_KM, 0)).toBeNull();
  });
});

describe('formatDistance', () => {
  it('1km 以上は km、それ未満は m。3 桁区切りはロケールに依らせない', () => {
    expect(formatDistance(500)).toBe('500 m');
    expect(formatDistance(1000)).toBe('1 km');
    expect(formatDistance(2_000_000)).toBe('2,000 km');
  });

  it('1 m 未満も 0 に丸めない（赤道 1 km の惑星を拡大したとき）', () => {
    expect(chooseScaleBar(10_000, 1, 80)!.label).toBe('0.002 m');
    expect(chooseScaleBar(10_000, 1, 77)!.label).toBe('0.005 m');
    expect(formatDistance(0.000001)).toBe('0.000001 m');
  });
});
