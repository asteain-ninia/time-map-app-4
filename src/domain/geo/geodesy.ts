// 惑星の上での、距離・線の長さ・面積。
//
// 惑星は、赤道長と扁平率で決まる回転楕円体とする。扁平率が 0 なら球。地図の緯度は測地緯度とする。
//
// 測り方は、次の 3 つをここだけで決める。
// - 正距円筒の距離: 地図の上に引いた直線に沿った長さ。線情報の長さと、測量の実線に使う。
// - 大円距離: 2 点を結ぶ大円の弧の長さ。扁平率が 0 なら、球の上の最短距離と同じ。0 でなければ、
//   弧を楕円体の上で測った長さと、極を通る経路の短いほう。弧だけにすると、ちょうど反対側の
//   2 点の手前で値が飛ぶ。本当の最短距離との差は、扁平率の 2 乗くらい。
// - 面積: 地図の上の直線で囲んだ面積。領土は足し、穴は引く。辺ごとに、赤道からその緯度までの帯の
//   面積を足す。
//
// 経度の差は、日付変更線をまたいでも短いほうで取る（./longitude）。日付変更線をまたぐ面も、
// 南極点の行で世界を一周する面も、そのまま測れる。

import type { WorldCoordinate } from '../coordinate';
import type { GeoMultiPolygon } from '../geometry/types';
import { deriveBody, type GeoBody, type GeoParams } from './geo-params';
import { shortestLonDeltaDeg, unwrapLonSequence } from './longitude';

const DEG_TO_RAD = Math.PI / 180;

/**
 * cos(緯度) を、極までの緯度差の sin で求める。緯度をラジアンにしてから cos を取ると、極の近くで
 * 丸め誤差に埋もれる。
 */
function cosLatDeg(latDeg: number): number {
  return Math.abs(latDeg) <= 90
    ? Math.sin((90 - Math.abs(latDeg)) * DEG_TO_RAD)
    : Math.cos(latDeg * DEG_TO_RAD);
}

/** 線の長さの測り方。 */
export const DISTANCE_MEASURE = {
  Equirectangular: 'equirectangular',
  GreatCircle: 'greatCircle',
} as const;

export type DistanceMeasure =
  (typeof DISTANCE_MEASURE)[keyof typeof DISTANCE_MEASURE];

// 数値積分。5 点の Gauss–Legendre 法で、区間を半分に分けた和と一致するまで分割する。分割の深さに
// 上限を付け、極に接する長い線でも 1 辺が数千回で終わるようにする。

const GL_NODES = [
  0, -0.5384693101056831, 0.5384693101056831, -0.906179845938664, 0.906179845938664,
] as const;
const GL_WEIGHTS = [
  0.5688888888888889, 0.47862867049936647, 0.47862867049936647, 0.23692688505618908,
  0.23692688505618908,
] as const;
/** 数値積分の許容相対誤差。積分の大きさに対する比で表す。 */
const QUADRATURE_RELATIVE_TOLERANCE = 1e-12;
/** 丸め誤差の下限。無いと、短い辺では差が丸め誤差より小さくならず、いつも上限の深さまで計算する。 */
const QUADRATURE_NOISE_FLOOR = 1e-14;
const QUADRATURE_MAX_DEPTH = 12;

function gaussLegendre(g: (t: number) => number, lo: number, hi: number): number {
  const half = (hi - lo) / 2;
  const mid = (lo + hi) / 2;
  let sum = 0;
  for (let i = 0; i < GL_NODES.length; i += 1) {
    sum += GL_WEIGHTS[i]! * g(mid + half * GL_NODES[i]!);
  }
  return sum * half;
}

/**
 * `g` を [lo, hi] で積分する。`scale` は結果の大きさ、`magnitude` は |g| の上限の目安。
 * `breakpoints` は先に分けておく点で、粗く分けると見落とす鋭い山のある所に置く。
 */
function integrate(
  g: (t: number) => number,
  lo: number,
  hi: number,
  scale: number,
  magnitude: number = scale,
  breakpoints: readonly number[] = [],
): number {
  const cuts = [...new Set(breakpoints.filter((t) => t > lo && t < hi))].sort((x, y) => x - y);
  const tolerance =
    Math.max(QUADRATURE_RELATIVE_TOLERANCE * scale, QUADRATURE_NOISE_FLOOR * magnitude) /
    (cuts.length + 1);
  const refine = (a: number, b: number, whole: number, depth: number): number => {
    const mid = (a + b) / 2;
    const left = gaussLegendre(g, a, mid);
    const right = gaussLegendre(g, mid, b);
    const both = left + right;
    if (depth >= QUADRATURE_MAX_DEPTH || Math.abs(both - whole) <= tolerance) return both;
    return refine(a, mid, left, depth + 1) + refine(mid, b, right, depth + 1);
  };
  let total = 0;
  let from = lo;
  for (const cut of [...cuts, hi]) {
    total += refine(from, cut, gaussLegendre(g, from, cut), 0);
    from = cut;
  }
  return total;
}

/**
 * 極の近くだけで大きくなる量を見落とさないよう、極 `center` の両側に、幅 `width` から倍ずつ
 * 広がる点を置く。山が無ければ、点は区間に入らず、ふつうの積分になる。
 */
function poleBreakpoints(
  centers: readonly number[],
  width: number,
  lo: number,
  hi: number,
): number[] {
  if (!(width > 0) || !Number.isFinite(width)) return [];
  const points: number[] = [];
  for (const center of centers) {
    for (let offset = width; offset < hi - lo; offset *= 2) {
      points.push(center - offset, center + offset);
    }
  }
  return points;
}

/** 極の近くの山が、粗く分けると見落とすほど細いか。極半径が赤道半径の 1 割未満のとき。 */
function polePeakIsNarrow(body: GeoBody): boolean {
  return body.polarRatio < 0.1;
}

/**
 * 1 − e²·sin²(緯度)。扁平率が 1 に近いと、このままでは極で 0 になるので、cos² + δ²·sin² の形で
 * 計算する。cos も、1 − sin² からではなく緯度から求めたものを受け取る。
 */
function ellipsoidDenominator(body: GeoBody, sinLat: number, cosLat: number): number {
  const delta = body.polarRatio;
  return cosLat * cosLat + delta * delta * sinLat * sinLat;
}

/** 卯酉線曲率半径 N。緯線の半径は N·cos(緯度)。 */
function primeVerticalRadius(body: GeoBody, sinLat: number, cosLat: number): number {
  return body.equatorialRadiusKm / Math.sqrt(ellipsoidDenominator(body, sinLat, cosLat));
}

/** 子午線曲率半径 M。緯度 1 ラジアンあたりの南北の長さ。 */
function meridianRadius(body: GeoBody, sinLat: number, cosLat: number): number {
  const w = ellipsoidDenominator(body, sinLat, cosLat);
  const delta = body.polarRatio;
  return (body.equatorialRadiusKm * delta * delta) / (w * Math.sqrt(w));
}

/**
 * 地図の上の直線の、惑星の上での長さ（km）。緯線に沿う線と、球の上の経線は式で求め、
 * ほかは数値積分する。
 */
function straightLineKm(lat1Deg: number, dLatDeg: number, dLonDeg: number, body: GeoBody): number {
  const lat1 = lat1Deg * DEG_TO_RAD;
  const dLat = dLatDeg * DEG_TO_RAD;
  const dLon = dLonDeg * DEG_TO_RAD;
  const a = body.equatorialRadiusKm;
  if (dLat === 0) {
    const cos = cosLatDeg(lat1Deg);
    return primeVerticalRadius(body, Math.sin(lat1), cos) * Math.abs(cos * dLon);
  }
  if (dLon === 0 && body.eccentricitySquared === 0) {
    return a * Math.abs(dLat);
  }
  const tNorthPole = (90 - lat1Deg) / dLatDeg;
  const tSouthPole = (-90 - lat1Deg) / dLatDeg;
  const speed = (t: number): number => {
    const lat = lat1 + dLat * t;
    const s = Math.sin(lat);
    // 極が区間の中にあれば、そこからの距離で求める。端の緯度から引くと、反対側の極の近くで桁が
    // 落ちる。
    const colatNorthDeg =
      tNorthPole >= 0 && tNorthPole <= 1
        ? dLatDeg * (tNorthPole - t)
        : 90 - lat1Deg - dLatDeg * t;
    const colatSouthDeg =
      tSouthPole >= 0 && tSouthPole <= 1
        ? dLatDeg * (t - tSouthPole)
        : 90 + lat1Deg + dLatDeg * t;
    const colatDeg = Math.min(colatNorthDeg, colatSouthDeg);
    const cos = colatDeg >= 0 ? Math.sin(colatDeg * DEG_TO_RAD) : Math.cos(lat);
    const east = primeVerticalRadius(body, s, cos) * cos * dLon;
    const north = meridianRadius(body, s, cos) * dLat;
    return Math.sqrt(east * east + north * north);
  };
  const breakpoints = polePeakIsNarrow(body)
    ? poleBreakpoints(
        [tNorthPole, tSouthPole],
        body.polarRatio / Math.abs(dLat),
        0,
        1,
      )
    : [];
  return integrate(speed, 0, 1, a * (Math.abs(dLon) + Math.abs(dLat)), undefined, breakpoints);
}

/** 地図の上で 2 点を直線で結んだ長さ（km）。経度は短いほうを通る。大円距離より短くはならない。 */
export function equirectangularDistanceKm(
  a: WorldCoordinate,
  b: WorldCoordinate,
  geoParams: GeoParams,
): number {
  return straightLineKm(a.lat, b.lat - a.lat, shortestLonDeltaDeg(a.lon, b.lon), deriveBody(geoParams));
}

/** 2 点の中心角（ラジアン）。acos は丸め誤差が大きいので、atan2 で求める。 */
function centralAngleRad(a: WorldCoordinate, b: WorldCoordinate): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLon = shortestLonDeltaDeg(a.lon, b.lon) * DEG_TO_RAD;
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLon = Math.sin(dLon / 2);
  const h =
    sinHalfLat * sinHalfLat + cosLatDeg(a.lat) * cosLatDeg(b.lat) * sinHalfLon * sinHalfLon;
  // 丸めで範囲を外れると、sqrt が NaN になる。
  const hClamped = h < 0 ? 0 : h > 1 ? 1 : h;
  return 2 * Math.atan2(Math.sqrt(hClamped), Math.sqrt(1 - hClamped));
}

/**
 * 弧が 1 本に決まらないとみなす sin(中心角)。2 点がちょうど反対側か、ほぼ同じ点のとき。緯度
 * ±90° の 2 点は、経度が違っても同じ点。
 */
const DEGENERATE_ARC_SIN_TOLERANCE = 1e-9;

function unitVector(c: WorldCoordinate): [number, number, number] {
  const lat = c.lat * DEG_TO_RAD;
  const lon = c.lon * DEG_TO_RAD;
  const cosLat = cosLatDeg(c.lat);
  return [cosLat * Math.cos(lon), cosLat * Math.sin(lon), Math.sin(lat)];
}

/** 楕円体の子午線の、南極から北極までの長さ（km）。 */
function halfMeridianKm(body: GeoBody): number {
  return straightLineKm(-90, 180, 0, body);
}

/** 赤道からその緯度までの、経線に沿った長さ（km。北が正）。何度も使うのでキャッシュする。 */
const meridianArcCache = new WeakMap<GeoParams, Map<number, number>>();
function meridianArcKm(latDeg: number, geoParams: GeoParams, body: GeoBody): number {
  let cache = meridianArcCache.get(geoParams);
  if (cache === undefined) {
    cache = new Map();
    meridianArcCache.set(geoParams, cache);
  }
  const cached = cache.get(latDeg);
  if (cached !== undefined) return cached;
  const arc = Math.sign(latDeg) * straightLineKm(0, Math.abs(latDeg), 0, body);
  if (cache.size >= 8192) cache.clear();
  cache.set(latDeg, arc);
  return arc;
}

/** 近いほうの極を通る経路の長さ（km）。 */
function viaPoleKm(
  a: WorldCoordinate,
  b: WorldCoordinate,
  geoParams: GeoParams,
  body: GeoBody,
): number {
  const sum = meridianArcKm(a.lat, geoParams, body) + meridianArcKm(b.lat, geoParams, body);
  return 2 * meridianArcKm(90, geoParams, body) - Math.abs(sum);
}

/**
 * 大円の弧を楕円体の上で測った長さ（km）。弧は、測量が描く `survey/great-circle-path` と
 * 同じもの。扁平率が 0 でないときだけ使う。
 */
function ellipsoidGreatCircleKm(
  a: WorldCoordinate,
  b: WorldCoordinate,
  omega: number,
  geoParams: GeoParams,
  body: GeoBody,
): number {
  if (omega === 0) return 0;
  const p1 = unitVector(a);
  const p2 = unitVector(b);
  // 弧の向きは、外積 n = p1 × p2 で求める。中心角の sin で割る形にはしない。2 点がほぼ反対側だと、
  // 丸めで弧がつぶれ、誤った短い値になる。|n| = sin(中心角) なので、弧が決まらないことの判定にも
  // 使う。
  const n: [number, number, number] = [
    p1[1] * p2[2] - p1[2] * p2[1],
    p1[2] * p2[0] - p1[0] * p2[2],
    p1[0] * p2[1] - p1[1] * p2[0],
  ];
  const sinOmega = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
  if (sinOmega < DEGENERATE_ARC_SIN_TOLERANCE) {
    // 対蹠点を結ぶ大円は無数に存在する。楕円体上では極を通る子午線の半分が最短になる。
    if (omega > Math.PI / 2) return halfMeridianKm(body);
    // ほぼ同じ 2 点（地球なら 1 cm 未満）。向きによる差は無視できる。
    return body.equatorialRadiusKm * omega;
  }
  // 弧の上の点は p(t) = cos(tω)·p1 + sin(tω)·u。u は p1 に直交する長さ 1 のベクトル。
  const w: [number, number, number] = [
    n[1] * p1[2] - n[2] * p1[1],
    n[2] * p1[0] - n[0] * p1[2],
    n[0] * p1[1] - n[1] * p1[0],
  ];
  const wNorm = Math.sqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2]);
  const u: [number, number, number] = [w[0] / wNorm, w[1] / wNorm, w[2] / wNorm];
  const speed = (t: number): number => {
    const cos = Math.cos(t * omega);
    const sin = Math.sin(t * omega);
    const x = cos * p1[0] + sin * u[0];
    const y = cos * p1[1] + sin * u[1];
    const z = cos * p1[2] + sin * u[2];
    // 弧の向きを、南北と東西に分ける。cos(緯度) で割る形にすると、極の近くで桁が落ちる。
    // cos²(緯度) も、1 − z² ではなく x² + y² で求める。
    const vx = omega * (-sin * p1[0] + cos * u[0]);
    const vy = omega * (-sin * p1[1] + cos * u[1]);
    const vz = omega * (-sin * p1[2] + cos * u[2]);
    const cosLat = Math.sqrt(x * x + y * y);
    const north = cosLat > 0 ? (-z * (x * vx + y * vy)) / cosLat + cosLat * vz : omega;
    const east = cosLat > 0 ? (-y * vx + x * vy) / cosLat : 0;
    const n = primeVerticalRadius(body, z, cosLat);
    const m = meridianRadius(body, z, cosLat);
    return Math.sqrt((m * north) * (m * north) + (n * east) * (n * east));
  };
  // 弧が極にいちばん近づく点の両側に、分ける点を置く。極を通らなくても、近ければ山は細い。
  const thetaAtNorthmost = Math.atan2(u[2], p1[2]);
  const centers: number[] = [];
  for (const theta of [thetaAtNorthmost, thetaAtNorthmost + Math.PI]) {
    for (const turn of [-2 * Math.PI, 0, 2 * Math.PI]) centers.push((theta + turn) / omega);
  }
  const breakpoints = polePeakIsNarrow(body)
    ? poleBreakpoints(centers, body.polarRatio / omega, 0, 1)
    : [];
  const arc = integrate(speed, 0, 1, body.equatorialRadiusKm * omega, undefined, breakpoints);
  // 2 点がほぼ反対側だと、弧が、極を通る経路より長くなる。短いほうを取れば、値が飛ばない。
  // そうなるのは、反対側の点までの角が扁平率くらいのときだけなので、離れていれば弧の長さを返す。
  const f = geoParams.flattening;
  const nearAntipode = Math.PI - omega < (2 * Math.PI * f) / ((1 - f) * (1 - f));
  return nearAntipode ? Math.min(arc, viaPoleKm(a, b, geoParams, body)) : arc;
}

/** 大円距離（km）。扁平率が 0 なら球の最短距離、そうでなければ弧を楕円体の上で測る。 */
export function greatCircleDistanceKm(
  a: WorldCoordinate,
  b: WorldCoordinate,
  geoParams: GeoParams,
): number {
  const body = deriveBody(geoParams);
  const omega = centralAngleRad(a, b);
  if (body.eccentricitySquared === 0) return body.equatorialRadiusKm * omega;
  return ellipsoidGreatCircleKm(a, b, omega, geoParams, body);
}

/**
 * 折れ線の長さ（km）。辺ごとに、日付変更線をまたいで短いほうを通る。ふつうは地図の上の直線で
 * 測り、測量では大円距離も選べる。点が 2 つ未満なら 0。
 */
export function lineLengthKm(
  points: readonly WorldCoordinate[],
  geoParams: GeoParams,
  measure: DistanceMeasure = DISTANCE_MEASURE.Equirectangular,
): number {
  if (points.length < 2) {
    return 0;
  }
  const distance =
    measure === DISTANCE_MEASURE.GreatCircle
      ? greatCircleDistanceKm
      : equirectangularDistanceKm;
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    // 添字は範囲の中だが、型の上では undefined がありうる。
    if (prev === undefined || curr === undefined) {
      continue;
    }
    total += distance(prev, curr, geoParams);
  }
  return total;
}

/**
 * 赤道から緯度 φ までの帯の、経度 1 ラジアンあたりの面積（km²）から、基準の緯度での値を引いた
 * 関数。小さい面で桁が落ちないように基準を引く。閉じた輪なら、基準は結果に影響しない。
 */
function zoneAreaFunction(body: GeoBody, refLat: number): (lat: number) => number {
  const a = body.equatorialRadiusKm;
  const e2 = body.eccentricitySquared;
  if (e2 === 0) {
    const ref = Math.sin(refLat);
    return (lat) => a * a * (Math.sin(lat) - ref);
  }
  const e = Math.sqrt(e2);
  const b = body.polarRadiusKm;
  const zone = (lat: number): number => {
    const s = Math.sin(lat);
    // 扁平率が 1 に近いときも計算できるよう、分母は cos² + δ²·sin² の形、atanh(e·s) は対数の形で
    // 書く。
    const w = ellipsoidDenominator(body, s, Math.cos(lat));
    // e が小さいと、対数の形では 0 になるので、atanh をそのまま使う。大きければ、桁が落ちないほうの
    // 対数の形を選ぶ。
    const atanh =
      e < 0.5
        ? Math.atanh(e * s)
        : s >= 0
          ? Math.log(((1 + e * s) * (1 + e * s)) / w) / 2
          : Math.log(w / ((1 - e * s) * (1 - e * s))) / 2;
    return ((b * b) / 2) * (s / w + atanh / e);
  };
  const ref = zone(refLat);
  return (lat) => zone(lat) - ref;
}

/** sin(x) / x（x = 0 で 1）。 */
function sinc(x: number): number {
  return x === 0 ? 1 : Math.sin(x) / x;
}

/** 地図の上の直線の辺に沿った、帯の面積の関数の平均。球なら式で、楕円体なら数値積分で求める。 */
function meanZoneAlongEdge(
  lat1: number,
  lat2: number,
  refLat: number,
  zone: (lat: number) => number,
  body: GeoBody,
): number {
  const dLat = lat2 - lat1;
  if (dLat === 0) return zone(lat1);
  const a = body.equatorialRadiusKm;
  if (body.eccentricitySquared === 0) {
    // cos の差で書くと、桁が落ちる。
    const mean = Math.sin((lat1 + lat2) / 2) * sinc(dLat / 2);
    return a * a * (mean - Math.sin(refLat));
  }
  const breakpoints = polePeakIsNarrow(body)
    ? poleBreakpoints(
        [(Math.PI / 2 - lat1) / dLat, (-Math.PI / 2 - lat1) / dLat],
        body.polarRatio / Math.abs(dLat),
        0,
        1,
      )
    : [];
  return integrate(
    (t) => zone(lat1 + dLat * t),
    0,
    1,
    a * a * Math.abs(dLat),
    2 * a * a,
    breakpoints,
  );
}

/**
 * 輪が囲む面積（km²。いつも正）。日付変更線をまたぐ輪も、南極点の行で世界を一周する輪も測れる。
 * 頂点が 3 つ未満なら 0。
 */
export function ringAreaKm2(
  vertices: readonly WorldCoordinate[],
  geoParams: GeoParams,
): number {
  return areaAtLongitudes(vertices, unwrapLonSequence(vertices.map((v) => v.lon)), geoParams);
}

/** 連続した経度の輪は、半周以上の辺もそのまま測る。 */
export function developedRingAreaKm2(vertices: readonly WorldCoordinate[], geoParams: GeoParams): number {
  return areaAtLongitudes(vertices, vertices.map((v) => v.lon), geoParams);
}

function areaAtLongitudes(
  vertices: readonly WorldCoordinate[],
  lons: readonly number[],
  geoParams: GeoParams,
): number {
  if (vertices.length < 3) {
    return 0;
  }
  const body = deriveBody(geoParams);
  const refLat = (vertices[0]?.lat ?? 0) * DEG_TO_RAD;
  const zone = zoneAreaFunction(body, refLat);
  const n = vertices.length;
  let signed = 0;
  for (let i = 0; i < n; i += 1) {
    const j = (i + 1) % n;
    const v1 = vertices[i];
    const v2 = vertices[j];
    const lon1 = lons[i];
    const lon2 = lons[j];
    if (v1 === undefined || v2 === undefined || lon1 === undefined || lon2 === undefined) {
      continue;
    }
    const dLon = (lon2 - lon1) * DEG_TO_RAD;
    if (dLon === 0) continue;
    signed += dLon * meanZoneAlongEdge(v1.lat * DEG_TO_RAD, v2.lat * DEG_TO_RAD, refLat, zone, body);
  }
  return Math.abs(signed);
}

/**
 * 形の面積（km²）。末端地物の形にも、下位領域を合わせた形にも使う。0 番目の輪を足し、
 * 残りの穴を引く。
 *
 * `world-ring/recorded-shape.ts` の `polygonAreaKm2` と同じ決まりだが、こちらは輪の種類の印が
 * 無いので、位置で見分ける。
 */
export function multiPolygonAreaKm2(
  multiPolygon: GeoMultiPolygon,
  geoParams: GeoParams,
): number {
  let territory = 0;
  let hole = 0;
  for (const polygon of multiPolygon) {
    for (let i = 0; i < polygon.length; i += 1) {
      const ring = polygon[i];
      if (ring === undefined) continue;
      const area = ringAreaKm2(ring, geoParams);
      // 0 番目が外周、残りが穴。
      if (i === 0) territory += area;
      else hole += area;
    }
  }
  return territory - hole;
}
