import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import type { VertexId } from '../ids';
import type { WorldCoordinate } from '../coordinate';
import { createGeoParams, deriveBody } from './geo-params';
import {
  shortestLonDeltaDeg,
  unwrapLonSequence,
  wrapLonDeg,
} from './longitude';
import {
  DISTANCE_MEASURE,
  equirectangularDistanceKm,
  greatCircleDistanceKm,
  lineLengthKm,
  multiPolygonAreaKm2,
  ringAreaKm2,
} from './geodesy';
import { polygonAreaKm2, shapeAreaKm2 } from '../world-ring/recorded-shape';

const EARTH = createGeoParams(40000, 0); // Earth-scale, true sphere.
const c = createCoordinate;

// --- longitude helpers ------------------------------------------------------

describe('wrapLonDeg (base range [-180, 180))', () => {
  it('leaves in-range values unchanged', () => {
    expect(wrapLonDeg(0)).toBe(0);
    expect(wrapLonDeg(90)).toBe(90);
    expect(wrapLonDeg(-90)).toBe(-90);
  });
  it('folds +180 to -180 and keeps -180', () => {
    expect(wrapLonDeg(180)).toBe(-180);
    expect(wrapLonDeg(-180)).toBe(-180);
  });
  it('folds out-of-range scalars (e.g. +540 -> 180-fold = -180)', () => {
    expect(wrapLonDeg(540)).toBe(-180);
    expect(wrapLonDeg(360)).toBe(0);
    expect(wrapLonDeg(-360)).toBe(0);
    expect(wrapLonDeg(200)).toBeCloseTo(-160, 9);
    expect(wrapLonDeg(-200)).toBeCloseTo(160, 9);
  });
});

describe('shortestLonDeltaDeg (signed, (-180, 180])', () => {
  it('is the plain difference inside range', () => {
    expect(shortestLonDeltaDeg(10, 30)).toBeCloseTo(20, 9);
    expect(shortestLonDeltaDeg(30, 10)).toBeCloseTo(-20, 9);
  });
  it('takes the short way round across the seam (east<->west edge)', () => {
    // +179 to -179 is +2°, not -358°.
    expect(shortestLonDeltaDeg(179, -179)).toBeCloseTo(2, 9);
    expect(shortestLonDeltaDeg(-179, 179)).toBeCloseTo(-2, 9);
  });
  it('reports a perfect 180° separation as +180', () => {
    expect(shortestLonDeltaDeg(0, 180)).toBe(180);
    expect(shortestLonDeltaDeg(0, -180)).toBe(180);
  });
});

describe('unwrapLonSequence', () => {
  it('returns empty for empty input (5.18: empty is a true value)', () => {
    expect(unwrapLonSequence([])).toEqual([]);
  });
  it('keeps the first element and continues monotonically across the seam', () => {
    // 170 -> 179 -> -179 -> -170 unwraps to 170,179,181,190 (continuous).
    expect(unwrapLonSequence([170, 179, -179, -170])).toEqual([170, 179, 181, 190]);
  });
  it('keeps the exact stored value when the adjacent gap is exactly 180', () => {
    // The float difference of the two inputs is exactly 180, and the second input
    // sits 1 ULP below first + 180. A gap of exactly 180 is within the bound, so
    // the exact form (input + 0 turns) is kept bit-for-bit instead of the
    // accumulated prev + step value 189.99999999999721.
    const lons = [9.9999999999972, 189.9999999999972];
    expect(lons[1]! - lons[0]!).toBe(180);
    expect(unwrapLonSequence(lons)).toEqual(lons);
  });
  it('clamps a near-antipodal step whose exact gap spills past 180 by rounding', () => {
    // The second step is exactly +180 (the (-180, 180] tie-break), but the exact
    // form 359.999999999996 sits 180.00000000000003 from the previous unwrapped
    // value 179.999999999996. The result is pulled 1 ULP toward the previous
    // value — the closest float whose gap does not exceed 180 — and no further.
    const out = unwrapLonSequence([0, 179.999999999996, 359.999999999996]);
    expect(out).toEqual([0, 179.999999999996, 359.99999999999596]);
    expect(out[2]! - out[1]!).toBeLessThanOrEqual(180);
  });
  it('does not pull further when the accumulated gap is exactly 180', () => {
    // The exact form spills past 180 (input gap 180.00000000000003), so the
    // accumulated value prev + 180 = 179.9999999999961 is used. Its gap to the
    // previous value is exactly 180, which already meets the bound, so it is
    // returned as-is rather than moved 1 ULP toward the previous value.
    const out = unwrapLonSequence([-3.9e-12, 179.99999999999613]);
    expect(out).toEqual([-3.9e-12, 179.9999999999961]);
    expect(out[1]! - out[0]!).toBe(180);
  });
});

// --- 惑星の形 -----------------------------------------------------------------

/** 地球（赤道長 40,075 km・扁平率 0）。所有者の答えの「球」で、新規作成の既定と同じ。 */
const EARTH_40075 = createGeoParams(40075, 0);
/** WGS84（a = 6,378.137 km、f = 1/298.257223563）。扁平率が 0 でないときの既知の値に使う。 */
const WGS84 = createGeoParams(2 * Math.PI * 6378.137, 1 / 298.257223563);
const R_EARTH = 40000 / (2 * Math.PI);
const DEG = Math.PI / 180;

/** 球の上の、経度・緯度の四角（辺は地図の上でまっすぐ）の面積。 */
function sphereRectKm2(r: number, dLonDeg: number, lat1Deg: number, lat2Deg: number): number {
  return r * r * dLonDeg * DEG * Math.abs(Math.sin(lat2Deg * DEG) - Math.sin(lat1Deg * DEG));
}

/** 相対の差が `rel` 以内か。 */
function expectRelClose(actual: number, expected: number, rel: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(rel * Math.abs(expected));
}

describe('deriveBody (single source of the body radii)', () => {
  it('a = equator / 2π, b = a(1 − f), e² = f(2 − f)', () => {
    const body = deriveBody(createGeoParams(36000, 0.1));
    expect(body.equatorialRadiusKm).toBeCloseTo(36000 / (2 * Math.PI), 9);
    expect(body.polarRadiusKm).toBeCloseTo((36000 / (2 * Math.PI)) * 0.9, 9);
    expect(body.eccentricitySquared).toBeCloseTo(0.19, 12);
  });
  it('f = 0 is a sphere', () => {
    const body = deriveBody(EARTH);
    expect(body.polarRadiusKm).toBe(body.equatorialRadiusKm);
    expect(body.eccentricitySquared).toBe(0);
  });
});

// --- AC-1: 正距円筒の線の距離（地図の上の直線を、球の上でたどった長さ） -------

describe('equirectangularDistanceKm', () => {
  it('is 0 between identical points', () => {
    expect(equirectangularDistanceKm(c(10, 20), c(10, 20), EARTH)).toBe(0);
  });
  it('along the equator is a quarter of the equator for 90°', () => {
    expect(equirectangularDistanceKm(c(0, 0), c(90, 0), EARTH)).toBeCloseTo(10000, 6);
  });
  it('along a meridian is a quarter of the meridian for 90°', () => {
    expect(equirectangularDistanceKm(c(0, 0), c(0, 90), EARTH)).toBeCloseTo(10000, 6);
  });
  it('along a parallel shrinks with cos(latitude) (B325)', () => {
    // 北緯 60 度の 90 度ぶんは、赤道の 90 度ぶんの半分。
    expectRelClose(equirectangularDistanceKm(c(0, 60), c(90, 60), EARTH), 5000, 1e-12);
  });
  it('a diagonal line is the arc length of the map line, ≥ the great circle', () => {
    // 緯度が一定の割合で変わる線 φ = φ₁ + Δφ·t の長さ ∫ R·√((cosφ·Δλ)² + Δφ²) dt を、
    // 細かい台形則（2 万分割）で独立に出して比べる。
    const a = c(-40, 10);
    const b = c(70, 65);
    const n = 20000;
    const dLon = 110 * DEG;
    const dLat = 55 * DEG;
    let ref = 0;
    for (let i = 0; i <= n; i += 1) {
      const lat = 10 * DEG + dLat * (i / n);
      const v = R_EARTH * Math.sqrt((Math.cos(lat) * dLon) ** 2 + dLat ** 2);
      ref += (i === 0 || i === n ? 0.5 : 1) * v;
    }
    ref /= n;
    const d = equirectangularDistanceKm(a, b, EARTH);
    expectRelClose(d, ref, 1e-8);
    expect(d).toBeGreaterThan(greatCircleDistanceKm(a, b, EARTH));
  });
});

// --- AC-1: great-circle distance --------------------------------------------

describe('greatCircleDistanceKm', () => {
  it('is 0 between identical points', () => {
    expect(greatCircleDistanceKm(c(10, 20), c(10, 20), EARTH)).toBe(0);
  });
  it('equator 90° apart ~ 1/4 of equator length (10000km)', () => {
    expect(greatCircleDistanceKm(c(0, 0), c(90, 0), EARTH)).toBeCloseTo(10000, 3);
  });
  it('pole to equator ~ 1/4 of equator length', () => {
    expect(greatCircleDistanceKm(c(0, 0), c(0, 90), EARTH)).toBeCloseTo(10000, 3);
  });
  it('is stable near antipodes (no NaN)', () => {
    const d = greatCircleDistanceKm(c(0, 0), c(180, 0), EARTH);
    expect(Number.isNaN(d)).toBe(false);
    expect(d).toBeCloseTo(20000, 3); // half the equator.
  });
});

// --- AC-2: line length ------------------------------------------------------

describe('lineLengthKm', () => {
  it('is 0 for fewer than 2 points', () => {
    expect(lineLengthKm([], EARTH)).toBe(0);
    expect(lineLengthKm([c(0, 0)], EARTH)).toBe(0);
  });
  it('sums segments (map line default)', () => {
    const len = lineLengthKm([c(0, 0), c(90, 0), c(90, 90)], EARTH);
    expect(len).toBeCloseTo(20000, 6);
  });
  it('supports the great-circle measure', () => {
    const points = [c(0, 60), c(90, 60)];
    // 緯線に沿う 90 度は 5,000 km。大円では 2 点の中心角 θ が cos θ = sin²60° = 3/4 を満たす。
    expect(lineLengthKm(points, EARTH)).toBeCloseTo(5000, 6);
    expect(lineLengthKm(points, EARTH, DISTANCE_MEASURE.GreatCircle))
      .toBeCloseTo(R_EARTH * Math.acos(3 / 4), 6);
  });
});

// --- AC-2: area -------------------------------------------------------------

describe('ringAreaKm2', () => {
  it('is 0 for fewer than 3 vertices', () => {
    expect(ringAreaKm2([], EARTH)).toBe(0);
    expect(ringAreaKm2([c(0, 0), c(10, 0)], EARTH)).toBe(0);
  });
  it('is the spherical area of a lon/lat rectangle', () => {
    const area = ringAreaKm2([c(0, 0), c(10, 0), c(10, 20), c(0, 20)], EARTH);
    expectRelClose(area, sphereRectKm2(R_EARTH, 10, 0, 20), 1e-12);
  });
  it('a high-latitude rectangle is smaller than the same one at the equator (B325)', () => {
    const low = ringAreaKm2([c(0, 0), c(10, 0), c(10, 10), c(0, 10)], EARTH);
    const high = ringAreaKm2([c(0, 70), c(10, 70), c(10, 80), c(0, 80)], EARTH);
    expectRelClose(high, sphereRectKm2(R_EARTH, 10, 70, 80), 1e-12);
    expect(high).toBeLessThan(low * 0.3);
  });
  it('is winding-order independent (absolute area)', () => {
    const cw = ringAreaKm2([c(0, 0), c(10, 0), c(10, 20), c(0, 20)], EARTH);
    const ccw = ringAreaKm2([c(0, 0), c(0, 20), c(10, 20), c(10, 0)], EARTH);
    expect(cw).toBeCloseTo(ccw, 9);
  });
  it('does not depend on which vertex the ring starts at', () => {
    const ring = [c(0, 0), c(10, 0), c(12, 15), c(4, 30), c(-3, 12)];
    const rotated = [...ring.slice(2), ...ring.slice(0, 2)];
    expectRelClose(ringAreaKm2(rotated, EARTH), ringAreaKm2(ring, EARTH), 1e-12);
  });
  it('a slanted edge encloses the exact map region (split along the slant adds up)', () => {
    // 斜めの辺を共有する 2 つの三角の和は、元の四角と同じ（地図の上の領域で足し引きできる）。
    const whole = ringAreaKm2([c(0, 10), c(40, 10), c(40, 70), c(0, 70)], EARTH);
    const lower = ringAreaKm2([c(0, 10), c(40, 10), c(40, 70)], EARTH);
    const upper = ringAreaKm2([c(0, 10), c(40, 70), c(0, 70)], EARTH);
    expectRelClose(lower + upper, whole, 1e-12);
  });
});

describe('polygonAreaKm2 (territory + / hole -)', () => {
  // Resolve vertex IDs through a store-like map (R6: rings hold IDs).
  const verts = new Map<VertexId, WorldCoordinate>([
    [asVertexId('o0'), c(0, 0)],
    [asVertexId('o1'), c(40, 0)],
    [asVertexId('o2'), c(40, 40)],
    [asVertexId('o3'), c(0, 40)],
    [asVertexId('h0'), c(10, 10)],
    [asVertexId('h1'), c(20, 10)],
    [asVertexId('h2'), c(20, 20)],
    [asVertexId('h3'), c(10, 20)],
  ]);
  const resolve = (id: VertexId): WorldCoordinate | undefined => verts.get(id);
  const outerArea = sphereRectKm2(R_EARTH, 40, 0, 40);
  const holeArea = sphereRectKm2(R_EARTH, 10, 10, 20);

  it('total = outer - hole', () => {
    const outer = createTerritoryRing(asRingId('t'), [
      asVertexId('o0'), asVertexId('o1'), asVertexId('o2'), asVertexId('o3'),
    ]);
    const hole = createHoleRing(
      asRingId('h'),
      [asVertexId('h0'), asVertexId('h1'), asVertexId('h2'), asVertexId('h3')],
      asRingId('t'),
    );
    const total = polygonAreaKm2([outer, hole], resolve, EARTH);
    expectRelClose(total, outerArea - holeArea, 1e-12);
  });

  it('shapeAreaKm2 delegates to polygonAreaKm2', () => {
    const outer = createTerritoryRing(asRingId('t'), [
      asVertexId('o0'), asVertexId('o1'), asVertexId('o2'), asVertexId('o3'),
    ]);
    const shape = createShape([outer]);
    expectRelClose(shapeAreaKm2(shape, resolve, EARTH), outerArea, 1e-12);
  });
});

// multiPolygonAreaKm2 (FR-20 / FR-35): area over an already-RESOLVED GeoMultiPolygon
// — the shape an aggregate's U08 child-union (resolveFeatureArea) returns. Same
// territory(+)/hole(−) rule as polygonAreaKm2, ring sign decided by POSITION (index
// 0 outer, 1.. holes), sharing the single ringAreaKm2 kernel.
describe('multiPolygonAreaKm2 (resolved GeoMultiPolygon)', () => {
  it('is 0 for the empty multi-polygon', () => {
    expect(multiPolygonAreaKm2([], EARTH)).toBe(0);
  });

  it('sums disjoint pieces (飛び地は全片加算, 教訓5.1)', () => {
    const a = [c(0, 0), c(10, 0), c(10, 20), c(0, 20)];
    const b = [c(30, 0), c(40, 0), c(40, 10), c(30, 10)];
    const total = multiPolygonAreaKm2([[a], [b]], EARTH);
    const expected = sphereRectKm2(R_EARTH, 10, 0, 20) + sphereRectKm2(R_EARTH, 10, 0, 10);
    expectRelClose(total, expected, 1e-12);
  });

  it('subtracts a hole (index 1..) from its outer (index 0)', () => {
    const outer = [c(0, 0), c(40, 0), c(40, 40), c(0, 40)];
    const hole = [c(10, 10), c(20, 10), c(20, 20), c(10, 20)];
    const total = multiPolygonAreaKm2([[outer, hole]], EARTH);
    const expected = sphereRectKm2(R_EARTH, 40, 0, 40) - sphereRectKm2(R_EARTH, 10, 10, 20);
    expectRelClose(total, expected, 1e-12);
  });

  it('matches shapeAreaKm2 for a single-outer piece (one kernel, 教訓5.29)', () => {
    const ring = [c(0, 0), c(1, 0), c(1, 1), c(0, 1)]; // unit-square in degrees
    const viaMulti = multiPolygonAreaKm2([[ring]], EARTH);
    const shape = createShape([
      createTerritoryRing(asRingId('t'), [
        asVertexId('u0'), asVertexId('u1'), asVertexId('u2'), asVertexId('u3'),
      ]),
    ]);
    const resolveUnit = (id: VertexId): WorldCoordinate | undefined =>
      new Map<VertexId, WorldCoordinate>([
        [asVertexId('u0'), c(0, 0)],
        [asVertexId('u1'), c(1, 0)],
        [asVertexId('u2'), c(1, 1)],
        [asVertexId('u3'), c(0, 1)],
      ]).get(id);
    expect(viaMulti).toBeCloseTo(shapeAreaKm2(shape, resolveUnit, EARTH), 6);
  });
});

// --- AC-3: world-seam crossing and the poles -----------------------------------

/** 南緯 60 度の線と、南緯 −90 の行（30 度ごと）で囲む、世界を一周する輪。経度 ±180 で切れる。 */
function southCapRing(): WorldCoordinate[] {
  const ring: WorldCoordinate[] = [];
  for (let lon = 180; lon >= -180; lon -= 30) ring.push(c(lon, -90));
  for (let lon = -180; lon <= 180; lon += 10) ring.push(c(lon, -60));
  return ring;
}

describe('world-seam (±360) crossing and the poles', () => {
  it('east-edge <-> west-edge distance folds (1°, not 359°)', () => {
    const folded = equirectangularDistanceKm(c(179.5, 0), c(-179.5, 0), EARTH);
    const oneDeg = equirectangularDistanceKm(c(0, 0), c(1, 0), EARTH);
    expect(folded).toBeCloseTo(oneDeg, 6);
  });
  it('great-circle east<->west edge folds too', () => {
    const folded = greatCircleDistanceKm(c(179.5, 0), c(-179.5, 0), EARTH);
    const oneDeg = greatCircleDistanceKm(c(0, 0), c(1, 0), EARTH);
    expect(folded).toBeCloseTo(oneDeg, 6);
  });
  it('adding +360k to all longitudes does not change distance', () => {
    const base = equirectangularDistanceKm(c(10, 5), c(40, 25), EARTH);
    const shifted = equirectangularDistanceKm(c(370, 5), c(400, 25), EARTH);
    expect(shifted).toBeCloseTo(base, 6);
  });
  it('a seam-crossing ring computes a continuous (small) area', () => {
    // 3° lon x 10° lat strip straddling the seam.
    const area = ringAreaKm2([c(179, 0), c(-178, 0), c(-178, 10), c(179, 10)], EARTH);
    expectRelClose(area, sphereRectKm2(R_EARTH, 3, 0, 10), 1e-12);
  });
  it('a ring around the world on the −90 row is the polar cap (cut at ±180)', () => {
    // 南緯 60 度より南の球冠: 2πR²(1 − sin 60°)。
    const expected = 2 * Math.PI * R_EARTH * R_EARTH * (1 - Math.sin(60 * DEG));
    expectRelClose(ringAreaKm2(southCapRing(), EARTH), expected, 1e-12);
  });
  it('the polar cap does not depend on the start vertex or a whole-turn shift', () => {
    const ring = southCapRing();
    const expected = ringAreaKm2(ring, EARTH);
    for (const start of [1, 5, 13, 20, ring.length - 1]) {
      const rotated = [...ring.slice(start), ...ring.slice(0, start)];
      expectRelClose(ringAreaKm2(rotated, EARTH), expected, 1e-12);
    }
    const shifted = ring.map((v) => c(v.lon + 360, v.lat));
    expectRelClose(ringAreaKm2(shifted, EARTH), expected, 1e-12);
  });
  it('a polar cap with a hole (穴) subtracts the hole', () => {
    const hole = [c(-10, -80), c(10, -80), c(10, -70), c(-10, -70)];
    const cap = 2 * Math.PI * R_EARTH * R_EARTH * (1 - Math.sin(60 * DEG));
    const total = multiPolygonAreaKm2([[southCapRing(), hole]], EARTH);
    expectRelClose(total, cap - sphereRectKm2(R_EARTH, 20, -80, -70), 1e-12);
  });
  it('the whole world (both pole rows) is 4πR²', () => {
    const ring: WorldCoordinate[] = [];
    for (let lon = -180; lon <= 180; lon += 30) ring.push(c(lon, -90));
    for (let lon = 180; lon >= -180; lon -= 30) ring.push(c(lon, 90));
    expectRelClose(ringAreaKm2(ring, EARTH), 4 * Math.PI * R_EARTH * R_EARTH, 1e-12);
  });
});

// --- 既知の値との比べ（地球: 赤道長 40,075 km、扁平率 0。B325） -----------------
//
// 許す誤差の根拠:
// - 式で値が決まるもの（赤道の 1 度・南緯 60 度の一周）は 1e-9。積分の許す誤差（1e-12）と
//   浮動小数の丸めより十分大きく、式の誤り（cos の掛け忘れなど）は桁で外れる。
// - ノースダコタは 1%。実際の州の面積（米国勢調査局の総面積 183,108 km²）との差は、
//   Natural Earth 10m の輪郭の粗さ（全点で 182,644 km²、−0.25%）、下の 31 点への間引き
//   （+0.02%）、球と WGS84 の楕円体の差（北緯 46〜49 度で約 0.06%）で、合わせて −0.24%。
//   地図の上の面積（約 27.0 万 km²、+47%）や、緯度 1 つぶんの cos のずれ（約 5%）は外れる。
// - 南極は 0.5%。比べる値は、Natural Earth 10m の南極の本体の輪（15,955 点、南緯 −90 の
//   行を含む）を、pyproj（PROJ の測地線の面積）で同じ半径の球の上で測った 12,086,403 km²。
//   下の 101 点への間引きの差が −0.06%。実際の南極の面積の約 1,420 万 km² は棚氷を含む値で、
//   Natural Earth の輪郭はロス棚氷などの棚氷を含まない（経度 180 度で南緯 84 度まで入る）ので
//   比べない。地図の上の面積（約 7,400 万 km²）は桁で外れる。

/** Natural Earth 10m（v5.1.2, `ne_10m_admin_1_states_provinces` の US-ND）を 31 点に間引いた外周。 */
const NORTH_DAKOTA: readonly (readonly [number, number])[] = [
  [-104.048, 48.993], [-97.226, 48.993], [-97.101, 48.651], [-97.157, 48.534], [-97.123, 48.429],
  [-97.144, 48.376], [-97.115, 48.281], [-97.122, 48.133], [-97.035, 47.952], [-97.0, 47.924],
  [-97.015, 47.9], [-96.99, 47.811], [-96.952, 47.78], [-96.856, 47.602], [-96.869, 47.417],
  [-96.842, 47.386], [-96.828, 47.002], [-96.808, 46.944], [-96.759, 46.921], [-96.802, 46.794],
  [-96.781, 46.721], [-96.795, 46.642], [-96.753, 46.597], [-96.746, 46.499], [-96.715, 46.445],
  [-96.602, 46.324], [-96.595, 46.218], [-96.557, 46.103], [-96.576, 46.016], [-96.556, 45.942],
  [-104.045, 45.942],
];

/**
 * Natural Earth 10m（v5.1.2, `ne_10m_admin_0_countries` の ATA）の本体の輪を 101 点に間引いた形。
 * 南緯 −90 の行（30 度ごと）で経度 180 → −180 へ世界を一周し、経度 −180 の線を上って海岸に
 * 入り、東へ一周して経度 180 の線を下りる。アプリが読み込む南極と同じ形。
 */
const ANTARCTICA: readonly (readonly [number, number])[] = [
  [180, -90], [150, -90], [120, -90], [90, -90], [60, -90], [30, -90], [0, -90], [-30, -90],
  [-60, -90], [-90, -90], [-120, -90], [-150, -90], [-180, -90], [-180, -89.501],
  [-180, -84.353], [-155.504, -85.126], [-174.34, -82.759], [-159.193, -83.544],
  [-152.543, -82.548], [-157.064, -81.256], [-147.548, -80.887], [-151.012, -80.429],
  [-147.067, -79.909], [-156.528, -78.664], [-153.815, -78.233], [-158.22, -77.074],
  [-145.463, -77.523], [-149.606, -76.314], [-135.42, -74.565], [-114.21, -73.863],
  [-114.106, -75.069], [-98.772, -75.321], [-102.999, -73.61], [-98.85, -73.604],
  [-103.041, -72.708], [-68.78, -73.108], [-66.751, -72.113], [-68.825, -69.431],
  [-66.759, -69.071], [-67.476, -67.054], [-57.287, -63.215], [-62.198, -65.304],
  [-60.995, -66.341], [-65.616, -67.369], [-60.935, -71.182], [-62.441, -71.92],
  [-59.949, -72.895], [-62.065, -73.13], [-60.978, -74.497], [-70.014, -76.694],
  [-77.693, -76.488], [-72.722, -77.576], [-81.667, -77.841], [-77.724, -78.731],
  [-83.831, -77.982], [-76.066, -79.435], [-79.687, -79.983], [-75.554, -80.891],
  [-62.211, -81.592], [-66.08, -82.292], [-60.401, -82.17], [-62.795, -82.52],
  [-60.952, -83.476], [-22.532, -79.917], [-36.022, -78.216], [-18.251, -75.46],
  [-10.07, -70.912], [27.275, -70.99], [32.745, -70.013], [33.216, -68.67], [38.94, -70.205],
  [39.858, -68.83], [53.79, -65.845], [57.238, -66.547], [56.171, -67.409], [69.639, -67.763],
  [69.74, -69.296], [67.218, -70.263], [69.257, -70.432], [67.223, -73.312], [73.406, -69.798],
  [84.491, -67.11], [135.343, -66.101], [170.282, -71.299], [170.255, -72.603],
  [168.316, -72.374], [169.215, -73.276], [164.526, -73.33], [165.435, -74.629],
  [160.582, -75.378], [162.9, -75.823], [163.842, -78.227], [167.228, -78.669],
  [161.553, -78.506], [159.496, -79.82], [161.471, -79.902], [158.173, -80.42],
  [163.917, -82.19], [160.802, -82.492], [180, -84.353], [180, -89.501],
];

const toRing = (pts: readonly (readonly [number, number])[]): WorldCoordinate[] =>
  pts.map(([lon, lat]) => c(lon, lat));

describe('known values on the Earth (40,075 km, f = 0) — B325', () => {
  it('1° along the equator is 111.32 km', () => {
    expectRelClose(lineLengthKm([c(0, 0), c(1, 0)], EARTH_40075), 40075 / 360, 1e-9);
  });
  it('the 60°S parallel once around is half the equator (≈ 20,037.5 km)', () => {
    const line: WorldCoordinate[] = [];
    for (let lon = -180; lon <= 180; lon += 1) line.push(c(lon, -60));
    expectRelClose(lineLengthKm(line, EARTH_40075), 40075 / 2, 1e-9);
  });
  it('North Dakota is about 183,000 km² (the flat map gave about 270,000)', () => {
    expectRelClose(ringAreaKm2(toRing(NORTH_DAKOTA), EARTH_40075), 183_108, 0.01);
  });
  it('Antarctica (Natural Earth, around the world on the −90 row) is about 12.09 million km²', () => {
    const ring = toRing(ANTARCTICA);
    const area = ringAreaKm2(ring, EARTH_40075);
    expectRelClose(area, 12_086_403, 0.005);
    // 世界を一周する形の始まりの頂点を海岸の途中に移しても、360 度ずらしても同じ。
    const rotated = [...ring.slice(57), ...ring.slice(0, 57)];
    expectRelClose(ringAreaKm2(rotated, EARTH_40075), area, 1e-12);
    expectRelClose(ringAreaKm2(ring.map((v) => c(v.lon - 360, v.lat)), EARTH_40075), area, 1e-12);
  });
});

// --- AC-5: flattening — the ellipsoid of revolution ---------------------------
//
// 扁平率が 0 でないときの既知の値は WGS84。許す誤差は、子午線の 4 分の 1 と楕円体の全面積が
// 1e-9（式から決まる値。積分の許す誤差 1e-12 より大きい）。Vincenty の例は 1 m（大円の線を
// 楕円体の上でたどる定義の、最短距離との差は扁平率の 2 乗の程度で、55 km で 1 mm に満たない）。

describe('flattening (FR-109): the ellipsoid of revolution', () => {
  it('a quarter meridian of WGS84 is 10,001.965729 km', () => {
    expectRelClose(lineLengthKm([c(0, 0), c(0, 90)], WGS84), 10001.965729, 1e-9);
  });
  it('the whole WGS84 surface is 510,065,621.718 km²', () => {
    const ring: WorldCoordinate[] = [];
    for (let lon = -180; lon <= 180; lon += 30) ring.push(c(lon, -90));
    for (let lon = 180; lon >= -180; lon -= 30) ring.push(c(lon, 90));
    expectRelClose(ringAreaKm2(ring, WGS84), 510_065_621.718, 1e-9);
  });
  it('Flinders Peak → Buninyong is 54,972.271 m (Vincenty 1975)', () => {
    const flinders = c(144 + 25 / 60 + 29.5244 / 3600, -(37 + 57 / 60 + 3.7203 / 3600));
    const buninyong = c(143 + 55 / 60 + 35.3839 / 3600, -(37 + 39 / 60 + 10.1561 / 3600));
    expect(Math.abs(greatCircleDistanceKm(flinders, buninyong, WGS84) - 54.972271)).toBeLessThan(0.001);
  });
  it('the equator does not depend on flattening', () => {
    const dE0 = equirectangularDistanceKm(c(0, 0), c(30, 0), createGeoParams(40000, 0));
    const dE1 = equirectangularDistanceKm(c(0, 0), c(30, 0), createGeoParams(40000, 0.05));
    expect(dE1).toBeCloseTo(dE0, 9);
    const g0 = greatCircleDistanceKm(c(0, 0), c(30, 0), createGeoParams(40000, 0));
    const g1 = greatCircleDistanceKm(c(0, 0), c(30, 0), createGeoParams(40000, 0.05));
    expect(g1).toBeCloseTo(g0, 6);
  });
  it('a tiny flattening is continuous with the sphere', () => {
    const tiny = createGeoParams(40000, 1e-9);
    const a = c(-30, 20);
    const b = c(100, -50);
    const ring = [c(0, 10), c(40, 10), c(30, 60), c(-5, 50)];
    expectRelClose(greatCircleDistanceKm(a, b, tiny), greatCircleDistanceKm(a, b, EARTH), 1e-7);
    expectRelClose(equirectangularDistanceKm(a, b, tiny), equirectangularDistanceKm(a, b, EARTH), 1e-7);
    expectRelClose(ringAreaKm2(ring, tiny), ringAreaKm2(ring, EARTH), 1e-7);
  });
  it('a tiny square on WGS84 is M·N·cosφ·Δφ·Δλ (short edges stay accurate)', () => {
    // 0.001 度四方（約 110 m 四方）。帯の面積の関数は a² の大きさの値の差なので、短い辺で
    // 丸めに負けていないかを見る。M・N は北緯 45 度の子午線・卯酉線曲率半径。
    const a = 6378.137;
    const f = 1 / 298.257223563;
    const e2 = f * (2 - f);
    const s = Math.sin(45.0005 * DEG);
    const w = 1 - e2 * s * s;
    const m = (a * (1 - e2)) / (w * Math.sqrt(w));
    const n = a / Math.sqrt(w);
    const d = 0.001 * DEG;
    const expected = m * n * Math.cos(45.0005 * DEG) * d * d;
    const ring = [c(10, 45), c(10.001, 45), c(10.001, 45.001), c(10, 45.001)];
    expectRelClose(ringAreaKm2(ring, WGS84), expected, 1e-6);
  });
  it('a ring with slanted edges on an ellipsoid is the ellipsoid area, not the sphere one', () => {
    // 斜めの辺（緯度も経度も変わる辺）では、辺に沿った帯の面積の平均を数値積分で求める。
    // 球の解析式で代用すると、扁平率 0.5 の三角形では約 4 倍（球の値そのもの）になる。
    // 期待値は帯の面積の式を高精度で積分した値。緯線・経線だけの辺ではこの経路を通らない。
    const flat = createGeoParams(40000, 0.5);
    expectRelClose(ringAreaKm2([c(0, 0), c(10, 0), c(0, 10)], flat), 155109.0579436654, 1e-9);
    expectRelClose(
      ringAreaKm2([c(0, 0), c(20, 10), c(10, 30), c(-5, 15)], flat),
      1327569.231491101,
      1e-9,
    );
    expectRelClose(
      ringAreaKm2([c(0, 0), c(10, 0), c(0, 10)], createGeoParams(40075, 0.0034)),
      613876.2259145804,
      1e-9,
    );
  });
  it('two points on the pole row (same pole, different longitude) are 0 apart', () => {
    // 審査の指摘: 扁平率 0.0034 で (−51.43, 90)→(51.43, 90) が半子午線（約 2 万 km）と出ていた。
    const oblate = createGeoParams(40075, 0.0034);
    for (const [lonA, lonB] of [[-51.43, 51.43], [0, 90], [-180, 180], [10, -170]] as const) {
      expect(greatCircleDistanceKm(c(lonA, 90), c(lonB, 90), oblate)).toBe(0);
      expect(greatCircleDistanceKm(c(lonA, -90), c(lonB, -90), oblate)).toBe(0);
      expect(equirectangularDistanceKm(c(lonA, 90), c(lonB, 90), oblate)).toBe(0);
    }
  });
  it('two very close points on an ellipsoid are their tiny distance, not half a meridian', () => {
    const oblate = createGeoParams(40075, 0.0034);
    // 経度 1e-8 度 ≒ 1.1e-6 km（中心角 1.7e-10 ラジアンで、弧が 1 本に決まらない側に入る）。
    expectRelClose(greatCircleDistanceKm(c(0, 0), c(1e-8, 0), oblate), (40075 / 360) * 1e-8, 1e-6);
    // 中心角 1e-9 ラジアンを少し超える所でも、地図の上の直線の長さと合う（積分の側）。
    expectRelClose(
      greatCircleDistanceKm(c(0, 0), c(1e-6, 0), oblate),
      equirectangularDistanceKm(c(0, 0), c(1e-6, 0), oblate),
      1e-6,
    );
  });
  it('a near-antipodal pair on an ellipsoid is half a meridian', () => {
    const oblate = createGeoParams(40000, 0.05);
    expectRelClose(
      greatCircleDistanceKm(c(0, 0), c(180, 0), oblate),
      lineLengthKm([c(0, -90), c(0, 90)], oblate),
      1e-12,
    );
  });
  it('does not jump at the antipode (B331)', () => {
    // ちょうど反対側の点では極を通る子午線の半分を返すため、そのすぐ外側でも赤道沿いの弧の長さ
    // （半赤道）へ不連続に変化しない。地球の扁平率では差が約 34 km。
    for (const flattening of [0.0034, 0.05, 0.5]) {
      const gp = createGeoParams(40075, flattening);
      const halfMeridian = lineLengthKm([c(0, -90), c(0, 90)], gp);
      for (const deltaDeg of [1e-5, 1e-3, 0.01, 0.1]) {
        const d = greatCircleDistanceKm(c(0, 0), c(180 - deltaDeg, 0), gp);
        expect(d).toBeLessThanOrEqual(halfMeridian + 1e-9);
        expect(d).toBeGreaterThan(halfMeridian - deltaDeg * 200);
      }
      // 緯度のある反対側でも、近づく向きによらず半子午線へ寄る。
      for (const [dlon, dlat] of [[0.01, 0], [0, 0.01], [0.01, 0.01], [-0.01, 0.01]] as const) {
        const d = greatCircleDistanceKm(c(0, 30), c(180 + dlon, -30 + dlat), gp);
        expect(Math.abs(d - halfMeridian)).toBeLessThan(2);
      }
      // 反対側から離れれば、描く弧の長さに戻る（赤道沿いでは経度差そのまま）。
      // 扁平率 0.5 では経度差 170 度でも極経由のほうが短いので、そちらを返す。
      if (flattening <= 0.05) {
        expectRelClose(
          greatCircleDistanceKm(c(0, 0), c(170, 0), gp),
          (40075 / 360) * 170,
          1e-9,
        );
      } else {
        expectRelClose(greatCircleDistanceKm(c(0, 0), c(170, 0), gp), halfMeridian, 1e-9);
      }
    }
  });
  it('exact antipodes with latitude are half a meridian, whichever way round', () => {
    // 範囲4審査で進行を止める指摘: 緯度があるちょうど反対側の 2 点で、弧の向きを求める引き算の
    // 桁落ちにより、大円距離が数十〜数百 km と大幅に短く計算されていた（逆向きでは正しい値になる
    // 組もあった）。正しい値は半子午線（約 20,004 km）。
    const gp = createGeoParams(40075, 1 / 298.257);
    const halfMeridian = lineLengthKm([c(0, -90), c(0, 90)], gp);
    for (const [lonA, latA, lonB, latB] of [
      [-80, -70, 100, 70],
      [-180, -45, 0, 45],
      [-146, -61, 34, 61],
    ] as const) {
      expect(Math.abs(greatCircleDistanceKm(c(lonA, latA), c(lonB, latB), gp) - halfMeridian))
        .toBeLessThan(0.5);
      expect(Math.abs(greatCircleDistanceKm(c(lonB, latB), c(lonA, latA), gp) - halfMeridian))
        .toBeLessThan(0.5);
    }
    // 緯度・経度を刻んで反対側の組を多数検証する（1 度刻みの総当たりで 32,580 組中 3,254 組が 0.5
    // km を超えてずれていた）。
    let violations = 0;
    let worst = 0;
    for (let lat = -89; lat <= 89; lat += 1) {
      for (let lon = -180; lon < 180; lon += 2) {
        const d = greatCircleDistanceKm(c(lon, lat), c(lon + 180, -lat), gp);
        const err = Math.abs(d - halfMeridian);
        if (err > worst) worst = err;
        if (err > 0.5) violations += 1;
      }
    }
    expect(violations, `worst error ${worst} km`).toBe(0);
    // ほぼ反対側（微小なずれ）でも短くならない。
    for (const offset of [1e-7, 1e-5, 1e-3]) {
      for (let lat = -80; lat <= 80; lat += 10) {
        for (let lon = -180; lon < 180; lon += 30) {
          for (const [dlon, dlat] of [[offset, 0], [0, offset]] as const) {
            const d = greatCircleDistanceKm(c(lon, lat), c(lon + 180 + dlon, -lat + dlat), gp);
            expect(Math.abs(d - halfMeridian)).toBeLessThan(0.5);
          }
        }
      }
    }
  });
  // B337: 扁平率が 1 に近いと、子午線曲率半径のピークが極のごく近く（幅は極半径と赤道半径の比の
  // 程度）に寄り、数値積分が捉えきれず極から極までの距離が小さく計算されていた。離心率の二乗も 1 に
  // 丸まり、面積が NaN / Infinity になった。期待値は、媒介変数表示の子午線の弧長と帯の面積の式を
  // 高精度で積分した値。
  it.each([
    // [扁平率, 半子午線, 赤道から極への斜めの線, 緯度 80 度で極を越える大円,
    //  緯度 89.999999 度で極を越える大円, 全面積, 緯度 80 度より極側の面積]
    [0.99, 12735.8915394417, 15982.6243687043, 12713.5995648798, 0.0222222222221884,
      254782835.600723, 126945915.867577],
    [0.99999, 12732.3954552452, 16362.3751247653, 12732.3954329025, 22.2221883759196,
      254647909.257858, 127323954.182074],
    [0.999999999, 12732.3954473516, 16366.1894886492, 12732.3954473516, 12711.5477681901,
      254647908.947033, 127323954.473516],
  ])('flattening %s (near 1) still measures through the pole (B337)',
    (flattening, halfMeridian, diagonal, overPole, nearPole, wholeArea, capArea) => {
      const flat = createGeoParams(40000, flattening);
      expectRelClose(equirectangularDistanceKm(c(0, -90), c(0, 90), flat), halfMeridian, 1e-9);
      expectRelClose(greatCircleDistanceKm(c(0, -90), c(0, 90), flat), halfMeridian, 1e-9);
      expectRelClose(equirectangularDistanceKm(c(0, 0), c(90, 90), flat), diagonal, 1e-9);
      expectRelClose(greatCircleDistanceKm(c(0, 80), c(180, 80), flat), overPole, 1e-9);
      // 緯度 89.999999 度そのものの倍精度表現が余緯度（1e-6 度）に相対 1e-8
      // 程度の誤差を持つので、この 1 件だけ許す誤差を緩める。
      expectRelClose(
        greatCircleDistanceKm(c(0, 89.999999), c(180, 89.999999), flat),
        nearPole,
        1e-8,
      );
      const whole: WorldCoordinate[] = [];
      for (let lon = -180; lon <= 180; lon += 30) whole.push(c(lon, -90));
      for (let lon = 180; lon >= -180; lon -= 30) whole.push(c(lon, 90));
      expectRelClose(ringAreaKm2(whole, flat), wholeArea, 1e-9);
      const cap: WorldCoordinate[] = [];
      for (let lon = -180; lon <= 180; lon += 30) cap.push(c(lon, 80));
      for (let lon = 180; lon >= -180; lon -= 30) cap.push(c(lon, 90));
      expectRelClose(ringAreaKm2(cap, flat), capArea, 1e-9);
    });
});
