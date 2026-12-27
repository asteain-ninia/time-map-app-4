// geodesy.ts の変異検査で、既存の検査では検出されなかった変異を検出するために追加した検査。対蹠点の
// 近くで極経由の経路が選ばれること、極を通る大円、1 ラジアンの辺、南半球の面積、扁平率が 1 に
// 近いときの極付近の計測を固定する。
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { createGeoParams } from './geo-params';
import {
  equirectangularDistanceKm,
  greatCircleDistanceKm,
  ringAreaKm2,
} from './geodesy';

const c = createCoordinate;
const SPHERE = createGeoParams(40000, 0);
const WGS84 = createGeoParams(2 * Math.PI * 6378.137, 1 / 298.257223563);

/** 赤道から緯度までの子午線弧長（北を正とする）を地図上の直線で測る。 */
function meridianArcKm(latDeg: number, params: ReturnType<typeof createGeoParams>): number {
  return (
    Math.sign(latDeg) *
    equirectangularDistanceKm(c(0, 0), c(0, Math.abs(latDeg)), params)
  );
}

describe('geodesy mutation survivors', () => {
  it('near the antipode the via-pole route wins when it is shorter (B331)', () => {
    // 扁平率 0.01 では、対蹠点の近くで描画する弧より極経由の子午線の方が短い。
    // 極経由の長さは半子午線から 2 点の弧長の和の絶対値を引いたものになる。
    const params = createGeoParams(40000, 0.01);
    const viaPole =
      2 * meridianArcKm(90, params) -
      Math.abs(meridianArcKm(10, params) + meridianArcKm(-9, params));
    expect(greatCircleDistanceKm(c(0, 10), c(179, -9), params)).toBeCloseTo(viaPole, 9);
    expect(greatCircleDistanceKm(c(0, 10), c(179.5, -10), params)).toBeCloseTo(
      2 * meridianArcKm(90, params),
      9,
    );
  });

  it('a great circle over the pole is twice the meridian arc to the pole', () => {
    for (const flattening of [0.5, 0.99]) {
      const params = createGeoParams(40000, flattening);
      const toPole = equirectangularDistanceKm(c(0, 80), c(0, 90), params);
      expect(greatCircleDistanceKm(c(0, 80), c(180, 80), params)).toBeCloseTo(
        2 * toPole,
        6,
      );
      const toSouthPole = equirectangularDistanceKm(c(0, -80), c(0, -90), params);
      expect(greatCircleDistanceKm(c(0, -80), c(180, -80), params)).toBeCloseTo(
        2 * toSouthPole,
        6,
      );
    }
  });

  it('a great circle whose central angle is exactly 1 radian is not 0', () => {
    const oneRadDeg = 180 / Math.PI;
    const expected = equirectangularDistanceKm(c(0, 0), c(0, oneRadDeg), WGS84);
    expect(greatCircleDistanceKm(c(0, 0), c(0, oneRadDeg), WGS84)).toBeCloseTo(expected, 9);
  });

  it('a ring with a 1-radian-wide edge keeps that edge in the area', () => {
    const oneRadDeg = 180 / Math.PI;
    const a = 40000 / (2 * Math.PI);
    const tenDegRad = (10 * Math.PI) / 180;
    // 上辺が斜めの台形。面積は上辺の下の sin の積分から下辺の下を引いたもの。
    const expected =
      a *
      a *
      ((Math.cos(2 * tenDegRad) - Math.cos(3 * tenDegRad)) / tenDegRad -
        Math.sin(tenDegRad));
    const area = ringAreaKm2(
      [c(0, 20), c(oneRadDeg, 30), c(oneRadDeg, 10), c(0, 10)],
      SPHERE,
    );
    expect(area).toBeCloseTo(expected, 6);
  });

  it('a ring with a 1-radian-tall edge keeps that edge in the area', () => {
    const oneRadDeg = 180 / Math.PI;
    const a = 40000 / (2 * Math.PI);
    const area = ringAreaKm2(
      [c(0, 0), c(10, 0), c(10, oneRadDeg), c(0, oneRadDeg)],
      SPHERE,
    );
    expect(area).toBeCloseTo(a * a * ((10 * Math.PI) / 180) * Math.sin(1), 6);
  });

  it('a slanted edge spanning exactly 1 radian of latitude keeps its mean zone', () => {
    const oneRadDeg = 180 / Math.PI;
    const a = 40000 / (2 * Math.PI);
    const tenDegRad = (10 * Math.PI) / 180;
    // 赤道から上辺までの面積: 斜めの辺の下は sin の積分、平らな上辺の下は矩形。
    const expected =
      a * a * ((1 - Math.cos(1)) / (1 / tenDegRad) + tenDegRad * Math.sin(1));
    const up = ringAreaKm2(
      [c(0, 0), c(10, oneRadDeg), c(20, oneRadDeg), c(20, 0)],
      SPHERE,
    );
    expect(up).toBeCloseTo(expected, 6);
    const down = ringAreaKm2(
      [c(0, oneRadDeg), c(10, 0), c(10, -oneRadDeg), c(0, -oneRadDeg)],
      SPHERE,
    );
    expect(down).toBeCloseTo(expected, 6);
  });

  it('a map line spanning exactly 1 radian is not treated as a parallel or meridian', () => {
    const oneRadDeg = 180 / Math.PI;
    // 緯度差 -1 ラジアンの子午線は長さ 0 にならない。
    expect(equirectangularDistanceKm(c(0, oneRadDeg), c(0, 0), WGS84)).toBeCloseTo(
      meridianArcKm(oneRadDeg, WGS84),
      9,
    );
    // 球面で経度差 ±1 ラジアンの斜めの線は、子午線の長さそのものにはならない。
    const diagonal = equirectangularDistanceKm(c(0, 0), c(oneRadDeg, 10), SPHERE);
    expect(diagonal).toBeGreaterThan(equirectangularDistanceKm(c(0, 0), c(0, 10), SPHERE));
    const diagonalWest = equirectangularDistanceKm(c(0, 0), c(-oneRadDeg, 10), SPHERE);
    expect(diagonalWest).toBeCloseTo(diagonal, 9);
  });

  it('southern-hemisphere area on a flat ellipsoid mirrors the northern one', () => {
    // 扁平率 0.9 では離心率が 0.5 を超え、帯の面積の対数の形が緯度の符号で替わる。
    const params = createGeoParams(40000, 0.9);
    const north = ringAreaKm2([c(0, 10), c(20, 10), c(20, 40), c(0, 40)], params);
    const south = ringAreaKm2([c(0, -40), c(20, -40), c(20, -10), c(0, -10)], params);
    expect(south).toBeCloseTo(north, 9);
    const northSlant = ringAreaKm2([c(0, 10), c(20, 25), c(5, 40)], params);
    const southSlant = ringAreaKm2([c(0, -10), c(20, -25), c(5, -40)], params);
    expect(southSlant).toBeCloseTo(northSlant, 9);
  });

  it('a slanted ring touching the pole stays accurate at flattening 0.99', () => {
    const params = createGeoParams(40000, 0.99);
    const north = ringAreaKm2([c(0, 80), c(10, 90), c(20, 80)], params);
    const south = ringAreaKm2([c(0, -80), c(10, -90), c(20, -80)], params);
    expect(south).toBeCloseTo(north, 6);
    // 経度 10° の線で割った 2 つの三角形の和が元の三角形と一致する。
    const left = ringAreaKm2([c(0, 80), c(10, 90), c(10, 80)], params);
    const right = ringAreaKm2([c(10, 80), c(10, 90), c(20, 80)], params);
    expect(left + right).toBeCloseTo(north, 6);
  });

  it('a diagonal map line near the pole is symmetric at flattening 0.99', () => {
    const params = createGeoParams(40000, 0.99);
    const north = equirectangularDistanceKm(c(0, 80), c(180, 89), params);
    expect(equirectangularDistanceKm(c(180, 89), c(0, 80), params)).toBeCloseTo(north, 9);
    expect(equirectangularDistanceKm(c(0, -80), c(180, -89), params)).toBeCloseTo(north, 9);
    const toPole = equirectangularDistanceKm(c(0, 80), c(10, 90), params);
    expect(equirectangularDistanceKm(c(10, 90), c(0, 80), params)).toBeCloseTo(toPole, 9);
    expect(equirectangularDistanceKm(c(0, -80), c(10, -90), params)).toBeCloseTo(toPole, 9);
  });

  it('a great circle near the pole stays accurate at flattening 0.99', () => {
    const params = createGeoParams(40000, 0.99);
    const toPole = equirectangularDistanceKm(c(0, 85), c(0, 90), params);
    expect(greatCircleDistanceKm(c(0, 85), c(180, 85), params)).toBeCloseTo(2 * toPole, 6);
    expect(greatCircleDistanceKm(c(0, -85), c(180, -85), params)).toBeCloseTo(2 * toPole, 6);
  });
});
