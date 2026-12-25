import { describe, expect, it } from 'vitest';

import { createCoordinate as c } from '../coordinate';
import { createGeoParams, deriveBody } from './geo-params';
import { gridInteriorParameter } from './grid-edge';
import { clampWorldLat, isWorldLatitude } from './latitude';
import { planarRingSignedAreaX2 } from './planar-area';
import { continuousGridSubdivision, continuousRawSubdivision } from './strict-edge-subdivision';

describe('世界の緯度の範囲', () => {
  it('±90度ちょうどは中、少しでも外れたら外、有限でない値は外', () => {
    expect(isWorldLatitude(90)).toBe(true);
    expect(isWorldLatitude(-90)).toBe(true);
    expect(isWorldLatitude(0)).toBe(true);
    expect(isWorldLatitude(90.0000001)).toBe(false);
    expect(isWorldLatitude(-90.0000001)).toBe(false);
    expect(isWorldLatitude(120)).toBe(false);
    expect(isWorldLatitude(-120)).toBe(false);
    expect(isWorldLatitude(Number.NaN)).toBe(false);
    expect(isWorldLatitude(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isWorldLatitude(Number.NEGATIVE_INFINITY)).toBe(false);
  });

  it('切り詰めは範囲の外だけを端へ寄せ、中の値はそのまま返す', () => {
    expect(clampWorldLat(120)).toBe(90);
    expect(clampWorldLat(-120)).toBe(-90);
    expect(clampWorldLat(90)).toBe(90);
    expect(clampWorldLat(-90)).toBe(-90);
    expect(clampWorldLat(35.5)).toBe(35.5);
  });
});

describe('輪の符号つき面積の2倍', () => {
  it('反時計回りは正、時計回りは負で、大きさは度の2乗の2倍', () => {
    const ccw = [c(0, 0), c(10, 0), c(10, 10), c(0, 10)];
    expect(planarRingSignedAreaX2(ccw)).toBe(200);
    expect(planarRingSignedAreaX2([...ccw].reverse())).toBe(-200);
  });

  it('頂点が2つ以下なら0で、欠けた頂点は飛ばす', () => {
    expect(planarRingSignedAreaX2([])).toBe(0);
    expect(planarRingSignedAreaX2([c(1, 2)])).toBe(0);
    expect(planarRingSignedAreaX2([c(0, 0), c(10, 10)])).toBe(0);
    const sparse: (ReturnType<typeof c> | undefined)[] = [c(0, 0), undefined, c(10, 0), c(0, 10)];
    expect(planarRingSignedAreaX2(sparse as ReturnType<typeof c>[])).toBe(100);
  });
});

describe('格子の線分の内部の点', () => {
  it('内部の点は始点からの格子距離を返し、向きが逆でも同じ', () => {
    expect(gridInteriorParameter({ lon: 0, lat: 0 }, { lon: 10, lat: 10 }, { lon: 3, lat: 3 })).toBe(6n);
    expect(gridInteriorParameter({ lon: 10, lat: 10 }, { lon: 0, lat: 0 }, { lon: 3, lat: 3 })).toBe(14n);
    expect(gridInteriorParameter({ lon: 0, lat: 0 }, { lon: 0, lat: 10 }, { lon: 0, lat: 4 })).toBe(4n);
    expect(gridInteriorParameter({ lon: 0, lat: 0 }, { lon: 10, lat: 0 }, { lon: 4, lat: 0 })).toBe(4n);
  });

  it('端・線の外・長さ0の辺はundefinedで、延長線上でも範囲の外は入らない', () => {
    const a = { lon: 0, lat: 0 };
    const b = { lon: 10, lat: 10 };
    expect(gridInteriorParameter(a, b, a)).toBeUndefined();
    expect(gridInteriorParameter(a, b, b)).toBeUndefined();
    expect(gridInteriorParameter(a, b, { lon: 3, lat: 4 })).toBeUndefined();
    expect(gridInteriorParameter(a, b, { lon: -5, lat: -5 })).toBeUndefined();
    expect(gridInteriorParameter(a, b, { lon: 15, lat: 15 })).toBeUndefined();
    expect(gridInteriorParameter({ lon: 0, lat: 0 }, { lon: 0, lat: 10 }, { lon: 0, lat: -5 })).toBeUndefined();
    expect(gridInteriorParameter({ lon: 0, lat: 0 }, { lon: 0, lat: 10 }, { lon: 0, lat: 15 })).toBeUndefined();
    expect(gridInteriorParameter({ lon: 0, lat: 0 }, { lon: 10, lat: 0 }, { lon: -5, lat: 0 })).toBeUndefined();
    expect(gridInteriorParameter({ lon: 0, lat: 0 }, { lon: 10, lat: 0 }, { lon: 15, lat: 0 })).toBeUndefined();
    expect(gridInteriorParameter(a, a, a)).toBeUndefined();
  });
});

describe('線分の細分の証明', () => {
  it('半周ちょうどの線分は格子の証明の対象にしない', () => {
    expect(continuousGridSubdivision(c(0, 0), c(180, 0), [c(90, 0)])).toBe(false);
    expect(continuousGridSubdivision(c(0, 0), c(-180, 0), [c(-90, 0)])).toBe(false);
    expect(continuousGridSubdivision(c(0, 0), c(179, 0), [c(90, 0)])).toBe(true);
  });

  it('元の座標の証明は、同じ点の繰り返しと終点そのものを細分と見なさない', () => {
    expect(continuousRawSubdivision(c(0, 0), c(10, 0), [c(5, 0), c(5, 0)])).toBe(false);
    expect(continuousRawSubdivision(c(0, 0), c(10, 0), [c(10, 0)])).toBe(false);
    expect(continuousRawSubdivision(c(0, 0), c(10, 0), [c(0, 0)])).toBe(false);
    expect(continuousRawSubdivision(c(10, 0), c(0, 0), [c(5, 0), c(5, 0)])).toBe(false);
    expect(continuousRawSubdivision(c(0, 0), c(10, 0), [c(3, 0), c(7, 0)])).toBe(true);
  });
});

describe('惑星の形の導出', () => {
  it('球では極半径と赤道半径が同じで、つぶれると極半径だけが縮む', () => {
    const sphere = deriveBody(createGeoParams(2 * Math.PI * 100, 0));
    expect(sphere.equatorialRadiusKm).toBeCloseTo(100, 12);
    expect(sphere.polarRadiusKm).toBeCloseTo(100, 12);
    expect(sphere.eccentricitySquared).toBe(0);
    expect(sphere.polarRatio).toBe(1);
    const flat = deriveBody(createGeoParams(2 * Math.PI * 100, 0.1));
    expect(flat.polarRadiusKm).toBeCloseTo(90, 12);
    expect(flat.eccentricitySquared).toBeCloseTo(0.19, 12);
    expect(flat.polarRatio).toBeCloseTo(0.9, 12);
  });
});
