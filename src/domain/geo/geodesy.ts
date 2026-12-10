// 距離・線の長さ・面積を、惑星の上で測る（U04, FR-05 / FR-14 / FR-19 / FR-20, B325）。
// 純粋関数で、外部の測地ライブラリを使わない（技術方針 §2.9）。domain 層だけ。
//
// 惑星は、設定の赤道長と扁平率で決まる回転楕円体（赤道半径 a = 赤道長 / 2π、極半径
// b = a(1 − 扁平率)）。扁平率 0 は半径 a の球。地図の緯度は測地緯度として読む。
// 地図（正距円筒）の上の値では測らない: 経度 1 度の長さは高緯度ほど短い。
//
// 定義（ここで固定し、ほかで写さない。教訓 5.44）:
//   1. 正距円筒の線の距離 = 地図の上でまっすぐ引いた線（経度・緯度がともに一定の割合で
//      変わる線）を、惑星の上でたどった長さ。線情報の辺も、測る道具の実線もこの線。
//   2. 大円距離 = 2 点を結ぶ大円の弧の長さ。扁平率 0 では球の上の最短距離そのもの
//      （haversine）。扁平率が 0 でないときは、測る道具が描く大円の線（測地緯度・経度を
//      球の座標として結んだ弧）を楕円体の上でたどった長さ。楕円体の上の最短距離（測地線）
//      との差は扁平率の 2 乗の程度。
//   3. 面積 = 地図の上でまっすぐな辺に囲まれた領域の、惑星の上の面積（領土 +、穴 −）。
//      グリーンの定理で、辺ごとに「赤道からその緯度までの帯の面積」を経度の差で積む。
//      穴・飛び地・集約地物の和を、地図の上の集合演算と同じ領域で足し引きできる。
//
// 経度の継ぎ目（±180 度）は ./longitude に任せる（単一の真実源）。辺の経度の差は
// 継ぎ目をまたいでも最短の向きで取るので、経度 ±180 をまたぐ面と、南緯 −90 の行で
// 世界を一周する南極の形を、そのまま正しく測れる。

import type { WorldCoordinate } from '../coordinate';
import type { GeoMultiPolygon } from '../geometry/types';
import type { Ring, Shape } from '../ring';
import { RING_KIND } from '../ring';
import { deriveBody, type GeoBody, type GeoParams } from './geo-params';
import { shortestLonDeltaDeg, unwrapLonSequence } from './longitude';

const DEG_TO_RAD = Math.PI / 180;

/** Distance measures selectable for line length (spec §4 item 3). */
export const DISTANCE_MEASURE = {
  Equirectangular: 'equirectangular',
  GreatCircle: 'greatCircle',
} as const;

export type DistanceMeasure =
  (typeof DISTANCE_MEASURE)[keyof typeof DISTANCE_MEASURE];

// --- 数値積分（楕円体と、地図の上の斜めの線の長さに使う） ---------------------
//
// 5 点の Gauss–Legendre を、半分に割った和と比べて足りるまで割る。被積分関数はどれも
// 滑らかなので、ふつうは割らずに済む。割る深さの上限は、極に接する長い斜めの線のような
// 曲がりの強い所でも、1 本の辺に数千回より多く計算しないための止め。

const GL_NODES = [
  0, -0.5384693101056831, 0.5384693101056831, -0.906179845938664, 0.906179845938664,
] as const;
const GL_WEIGHTS = [
  0.5688888888888889, 0.47862867049936647, 0.47862867049936647, 0.23692688505618908,
  0.23692688505618908,
] as const;
/** 積分の許す誤差（積分の大きさに対する比）。 */
const QUADRATURE_RELATIVE_TOLERANCE = 1e-12;
/**
 * 被積分関数の大きさに対する、丸めの雑音の床（倍精度の丸めの数十倍）。帯の面積の関数は
 * 短い辺でも a² の大きさの値どうしを比べるので、割っても差が丸めより小さくならない。
 * 床が無いと、短い辺ごとに割る深さの上限まで割り続ける。
 */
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
 * `g` を [lo, hi] で積分する。`scale` は積分の大きさの目安、`magnitude` は |g| の上限の目安で、
 * 許す誤差は「scale の相対 1e-12」と「magnitude の丸めの床」の大きいほう。
 */
function integrate(
  g: (t: number) => number,
  lo: number,
  hi: number,
  scale: number,
  magnitude: number = scale,
): number {
  const tolerance = Math.max(
    QUADRATURE_RELATIVE_TOLERANCE * scale,
    QUADRATURE_NOISE_FLOOR * magnitude,
  );
  const refine = (a: number, b: number, whole: number, depth: number): number => {
    const mid = (a + b) / 2;
    const left = gaussLegendre(g, a, mid);
    const right = gaussLegendre(g, mid, b);
    const both = left + right;
    if (depth >= QUADRATURE_MAX_DEPTH || Math.abs(both - whole) <= tolerance) return both;
    return refine(a, mid, left, depth + 1) + refine(mid, b, right, depth + 1);
  };
  return refine(lo, hi, gaussLegendre(g, lo, hi), 0);
}

// --- 楕円体の曲率半径 --------------------------------------------------------

/** 卯酉線曲率半径 N（緯度の正弦 s で）。緯線の半径は N·cos(緯度)。 */
function primeVerticalRadius(body: GeoBody, sinLat: number): number {
  return body.equatorialRadiusKm / Math.sqrt(1 - body.eccentricitySquared * sinLat * sinLat);
}

/** 子午線曲率半径 M（緯度の正弦 s で）。緯度 1 ラジアンあたりの南北の長さ。 */
function meridianRadius(body: GeoBody, sinLat: number): number {
  const w = 1 - body.eccentricitySquared * sinLat * sinLat;
  return (body.equatorialRadiusKm * (1 - body.eccentricitySquared)) / (w * Math.sqrt(w));
}

// --- 1. 正距円筒の線の距離 ----------------------------------------------------

/**
 * 地図の上でまっすぐな線（緯度 lat1 から dLat、経度 dLon だけ進む）を、惑星の上で
 * たどった長さ（km）。緯線に沿う線と、球の上の経線に沿う線は式で出し、ほかは積分する。
 */
function straightLineKm(lat1Deg: number, dLatDeg: number, dLonDeg: number, body: GeoBody): number {
  const lat1 = lat1Deg * DEG_TO_RAD;
  const dLat = dLatDeg * DEG_TO_RAD;
  const dLon = dLonDeg * DEG_TO_RAD;
  const a = body.equatorialRadiusKm;
  if (dLat === 0) {
    const s = Math.sin(lat1);
    return primeVerticalRadius(body, s) * Math.abs(Math.cos(lat1) * dLon);
  }
  if (dLon === 0 && body.eccentricitySquared === 0) {
    return a * Math.abs(dLat);
  }
  const speed = (t: number): number => {
    const lat = lat1 + dLat * t;
    const s = Math.sin(lat);
    const east = primeVerticalRadius(body, s) * Math.cos(lat) * dLon;
    const north = meridianRadius(body, s) * dLat;
    return Math.sqrt(east * east + north * north);
  };
  return integrate(speed, 0, 1, a * (Math.abs(dLon) + Math.abs(dLat)));
}

/**
 * 正距円筒の線の距離（km）: 地図の上で 2 点をまっすぐ結んだ線を、惑星の上でたどった長さ。
 * 経度の差は継ぎ目をまたぐ最短の向き（§4.4）なので、東の端と西の端の 2 点は短いほうを回る。
 * 大円距離より短くはならない（大円は最短の線）。
 */
export function equirectangularDistanceKm(
  a: WorldCoordinate,
  b: WorldCoordinate,
  geoParams: GeoParams,
): number {
  return straightLineKm(a.lat, b.lat - a.lat, shortestLonDeltaDeg(a.lon, b.lon), deriveBody(geoParams));
}

// --- 2. 大円距離 --------------------------------------------------------------

/** 2 点の中心角（ラジアン）。haversine を atan2 で解く（acos の丸めの弱さを避ける）。 */
function centralAngleRad(a: WorldCoordinate, b: WorldCoordinate): number {
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLon = shortestLonDeltaDeg(a.lon, b.lon) * DEG_TO_RAD;
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLon = Math.sin(dLon / 2);
  const h =
    sinHalfLat * sinHalfLat + Math.cos(lat1) * Math.cos(lat2) * sinHalfLon * sinHalfLon;
  // Clamp h into [0, 1] against tiny floating overshoot before sqrt.
  const hClamped = h < 0 ? 0 : h > 1 ? 1 : h;
  return 2 * Math.atan2(Math.sqrt(hClamped), Math.sqrt(1 - hClamped));
}

/**
 * 弧が 1 本に決まらないとみなす sin(中心角)。中心角が π に近ければ両端が反対側、0 に近ければ
 * 両端がほぼ同じ点（緯度 ±90 の行の上で経度だけ違う 2 点は、同じ極の 1 点）。
 */
const DEGENERATE_ARC_SIN_TOLERANCE = 1e-9;

function unitVector(c: WorldCoordinate): [number, number, number] {
  const lat = c.lat * DEG_TO_RAD;
  const lon = c.lon * DEG_TO_RAD;
  const cosLat = Math.cos(lat);
  return [cosLat * Math.cos(lon), cosLat * Math.sin(lon), Math.sin(lat)];
}

/** 楕円体の子午線の、南極から北極までの長さ（km）。 */
function halfMeridianKm(body: GeoBody): number {
  return straightLineKm(-90, 180, 0, body);
}

/**
 * 大円の弧（測る道具が描く線。`survey/great-circle-path` と同じ球の座標の弧）を、
 * 楕円体の上でたどった長さ（km）。扁平率が 0 でないときだけ呼ぶ。
 */
function ellipsoidGreatCircleKm(
  a: WorldCoordinate,
  b: WorldCoordinate,
  omega: number,
  body: GeoBody,
): number {
  if (omega === 0) return 0;
  const sinOmega = Math.sin(omega);
  if (sinOmega < DEGENERATE_ARC_SIN_TOLERANCE) {
    // 反対側の 2 点を結ぶ大円は無数にある。楕円体では極を通る子午線の半分が最短。
    if (omega > Math.PI / 2) return halfMeridianKm(body);
    // ほぼ同じ 2 点（1e-9 ラジアン、地球で 1 cm 未満）。向きで半径が変わる差は扁平率の程度で、
    // この長さでは測れない大きさなので、赤道半径で測る。
    return body.equatorialRadiusKm * omega;
  }
  const z1 = unitVector(a)[2];
  const z2 = unitVector(b)[2];
  // 弧の上の点 p(t) = cos(tω)·p1 + sin(tω)·u（u は p1 に直交する単位ベクトル）の z 成分。
  const uz = (z2 - Math.cos(omega) * z1) / sinOmega;
  const omegaSq = omega * omega;
  const speed = (t: number): number => {
    const cos = Math.cos(t * omega);
    const sin = Math.sin(t * omega);
    const z = cos * z1 + sin * uz;
    const dz = omega * (cos * uz - sin * z1);
    // 単位球の上の速さ ω を、南北（緯度の変わる速さ）と東西に分ける。極の上では全部が南北。
    const cosLatSq = 1 - z * z;
    const northSq = cosLatSq > 1e-15 ? Math.min(omegaSq, (dz * dz) / cosLatSq) : omegaSq;
    const eastSq = omegaSq - northSq;
    const n = primeVerticalRadius(body, z);
    const m = meridianRadius(body, z);
    return Math.sqrt(n * n * eastSq + m * m * northSq);
  };
  return integrate(speed, 0, 1, body.equatorialRadiusKm * omega);
}

/**
 * 大円距離（km）。扁平率 0 では、半径 赤道長 / 2π の球の上の最短距離（haversine）。
 * 扁平率が 0 でないときは、同じ大円の弧を楕円体の上でたどった長さ（冒頭の定義 2）。
 */
export function greatCircleDistanceKm(
  a: WorldCoordinate,
  b: WorldCoordinate,
  geoParams: GeoParams,
): number {
  const body = deriveBody(geoParams);
  const omega = centralAngleRad(a, b);
  if (body.eccentricitySquared === 0) return body.equatorialRadiusKm * omega;
  return ellipsoidGreatCircleKm(a, b, omega, body);
}

// --- 3. Line length ---------------------------------------------------------

/**
 * Total length (km) of a polyline given by an ordered point list. Each segment
 * uses the seam-normalized shortest path so a path crossing the world edge is
 * continued, not split or double-counted (§4 item 3). Default measure is the
 * straight map line (the line feature's drawn edge, measured on the planet);
 * great-circle is selectable for the survey line (FR-14).
 *
 * Lesson 5.18: fewer than 2 points is a true, valid input -> length 0. The < 2
 * guard also discharges noUncheckedIndexedAccess for the pair access below.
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
    // Both are defined here (1 <= i < length), but handle undefined to satisfy
    // noUncheckedIndexedAccess without an unsafe `!` assertion.
    if (prev === undefined || curr === undefined) {
      continue;
    }
    total += distance(prev, curr, geoParams);
  }
  return total;
}

// --- 4. Polygon area --------------------------------------------------------

/**
 * 赤道から緯度 φ までの帯の、経度 1 ラジアンあたりの面積（km²）から、基準の緯度の値を
 * 引いたもの。グリーンの定理で、辺の経度の差に掛ける量。基準を引くのは、小さな面で
 * 大きな数どうしの引き算になって桁を落とさないため（閉じた輪では基準は結果に効かない）。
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
    return ((b * b) / 2) * (s / (1 - e2 * s * s) + Math.atanh(e * s) / e);
  };
  const ref = zone(refLat);
  return (lat) => zone(lat) - ref;
}

/** sin(x) / x（x = 0 で 1）。 */
function sinc(x: number): number {
  return x === 0 ? 1 : Math.sin(x) / x;
}

/**
 * 地図の上でまっすぐな辺（緯度 lat1 → lat2）の上で、帯の面積の関数を平均した値。
 * 球では式で出し、楕円体では積分する。
 */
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
    // ∫₀¹ sin(lat1 + dLat·t) dt = sin(中点)·sinc(dLat / 2)。cos の差で書くと桁を落とす。
    const mean = Math.sin((lat1 + lat2) / 2) * sinc(dLat / 2);
    return a * a * (mean - Math.sin(refLat));
  }
  return integrate((t) => zone(lat1 + dLat * t), 0, 1, a * a * Math.abs(dLat), 2 * a * a);
}

/**
 * 1 つの輪の頂点の並びが囲む領域の、惑星の上の面積（km², 絶対値）。辺は地図の上で
 * まっすぐ。経度は先に連続の並びへほどく（§4.4）ので、継ぎ目をまたぐ輪も 1 つの領域で、
 * 南緯 −90 の行で世界を一周する輪は極までの領域になる。辺の経度の差しか使わないので、
 * 輪を 360 度ずらしても値は変わらない。
 *
 * Lesson 5.18 / §4.5: fewer than 3 vertices is a valid input -> area 0.
 */
export function ringAreaKm2(
  vertices: readonly WorldCoordinate[],
  geoParams: GeoParams,
): number {
  if (vertices.length < 3) {
    return 0;
  }
  const body = deriveBody(geoParams);
  const lons = unwrapLonSequence(vertices.map((v) => v.lon));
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
 * Total area (km²) of a shape's rings. Sign is decided by ring KIND, never by
 * winding order (§4 item 4): territory rings add, hole rings subtract, each via
 * its absolute ring area. Every ring is processed — no first-ring shortcut
 * (教訓 5.1). The result is `Σ|territory| − Σ|hole|`; if holes exceed territory
 * the raw difference is returned (validity is another unit's concern, §4.5).
 *
 * `resolve` maps a ring's vertex IDs to coordinates (the ring stores IDs, not
 * embedded vertices — U03 R6). A ring whose vertices cannot all be resolved
 * contributes 0 for the unresolved slots, mirroring the degenerate-ring rule.
 */
export function polygonAreaKm2(
  rings: readonly Ring[],
  resolve: (vertexId: Ring['vertexIds'][number]) => WorldCoordinate | undefined,
  geoParams: GeoParams,
): number {
  let territory = 0;
  let hole = 0;
  for (const ring of rings) {
    const coords: WorldCoordinate[] = [];
    for (const vid of ring.vertexIds) {
      const c = resolve(vid);
      if (c !== undefined) {
        coords.push(c);
      }
    }
    const area = ringAreaKm2(coords, geoParams);
    if (ring.kind === RING_KIND.Hole) {
      hole += area;
    } else {
      territory += area;
    }
  }
  return territory - hole;
}

/**
 * Convenience: total area (km²) of a whole Shape (§4 item 4). Resolves vertex
 * IDs through the supplied lookup and delegates to polygonAreaKm2.
 */
export function shapeAreaKm2(
  shape: Shape,
  resolve: (vertexId: Ring['vertexIds'][number]) => WorldCoordinate | undefined,
  geoParams: GeoParams,
): number {
  return polygonAreaKm2(shape.rings, resolve, geoParams);
}

/**
 * Total area (km²) of an already-RESOLVED {@link GeoMultiPolygon} — the shape a
 * feature's U08 derived-shape resolution (`resolveFeatureArea`) returns: a LEAF's
 * own resolved shape or an AGGREGATE's child union (FR-20 / FR-35, 単一真実源
 * 教訓5.29). Each polygon piece's index-0 outer ring adds and its index-1.. hole
 * rings subtract — the SAME territory(+)/hole(−) sign rule {@link polygonAreaKm2}
 * applies, decided by ring POSITION (outer vs hole) here rather than by a stored
 * `RING_KIND`, because a resolved GeoPolygon carries no kind tag (its convention is
 * outer-then-holes, see geometry/types `GeoPolygon`). No new area algorithm is
 * introduced: every ring's absolute area still flows through the single
 * {@link ringAreaKm2} kernel (which itself handles the ±360° seam), so a leaf's
 * area via `shapeAreaKm2` and an aggregate's via this function share ONE kernel.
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
      // Index 0 is the outer (territory) ring; indices 1.. are holes punched into
      // it — mirrors polygonAreaKm2's territory(+)/hole(−) accumulation.
      if (i === 0) territory += area;
      else hole += area;
    }
  }
  return territory - hole;
}
