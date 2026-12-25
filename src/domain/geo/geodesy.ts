// 惑星上の距離・線の長さ・面積を計算するモジュール（U04、FR-05 / FR-14 / FR-19 / FR-20、B325）。
// 外部の測地ライブラリを使わない domain 層の純粋関数である（技術方針 §2.9）。
//
// 惑星は、設定の赤道長と扁平率から決まる回転楕円体とする。
// 赤道半径は a = 赤道長 / 2π、極半径は b = a(1 − 扁平率) で、扁平率 0 は半径 a の球になる。
// 地図の緯度は測地緯度として扱う。高緯度ほど経度 1 度の長さが短くなるため、
// 正距円筒図法の地図上の距離では計測しない。
//
// 計測の定義は以下の 3 つであり、ここだけで固定して他所へ写さない（教訓 5.44）。
// 1. 正距円筒の線の距離: 地図上で直線に引いた線、すなわち経度と緯度がともに一定の割合で変化する
//    線を、惑星上で測った長さ。線情報の辺も、測る道具の実線もこの定義を使う。
// 2. 大円距離: 2 点を結ぶ大円の弧の長さ。扁平率 0 では球面上の最短距離（haversine）と一致する。
//    扁平率が 0 でないときは、測る道具が描く大円の線（測地緯度と経度を球面座標として結んだ弧）を楕円
//    体上で測った長さと、近い方の極を通る子午線の経路長の小さい方を採用する。
//    対蹠点では弧が 1 本に決まらず極経由が最短であり、弧だけでは対蹠点のすぐ手前で値が不連続に
//    変わるためである（B331）。楕円体上の最短距離（測地線）との差は扁平率の 2 乗の程度である。
// 3. 面積: 地図上の直線辺で囲まれた領域の、惑星上での面積。領土は正、穴は負とする。
//    グリーンの定理を用い、辺ごとに「赤道からその緯度までの帯の面積」を経度差で積分する。
//    穴・飛び地・集約地物の和集合を、地図上の集合演算と同じ領域で足し引きできる。
//
// 日付変更線（±180°）の処理は ./longitude に任せる（単一の真実源）。
// 辺の経度差は日付変更線をまたいでも最短の向きで取るため、日付変更線をまたぐ面や、
// 南緯 −90° の辺で世界を 1 周する南極の形もそのまま正確に計測できる。

import type { WorldCoordinate } from '../coordinate';
import type { GeoMultiPolygon } from '../geometry/types';
import type { Ring, Shape } from '../ring';
import { RING_KIND } from '../ring';
import { deriveBody, type GeoBody, type GeoParams } from './geo-params';
import { shortestLonDeltaDeg, unwrapLonSequence } from './longitude';

const DEG_TO_RAD = Math.PI / 180;

/**
 * cos(緯度) を余緯度（極までの緯度差）の正弦として求める。
 * 緯度をラジアンに変換してから cos を取ると、極の近くで余緯度がラジアンの丸め誤差（約 2e-16）に
 * 埋もれるためである（B337）。
 */
function cosLatDeg(latDeg: number): number {
  return Math.abs(latDeg) <= 90
    ? Math.sin((90 - Math.abs(latDeg)) * DEG_TO_RAD)
    : Math.cos(latDeg * DEG_TO_RAD);
}

/** 線の長さの計測方式として選択可能な種類（仕様 §4 項目 3）。 */
export const DISTANCE_MEASURE = {
  Equirectangular: 'equirectangular',
  GreatCircle: 'greatCircle',
} as const;

export type DistanceMeasure =
  (typeof DISTANCE_MEASURE)[keyof typeof DISTANCE_MEASURE];

// --- 数値積分（楕円体と地図上の斜めの線の長さに使用） -----------------------
//
// 5 点 Gauss–Legendre 法を用い、区間を半分に分割した和と比較して許容誤差内に収まるまで再帰的に
// 分割する。被積分関数はいずれも滑らかなため、通常は分割せずに収束する。
// 分割深さの上限は、極に接する長い斜めの線のような曲率の強い区間でも、1 辺あたりの計算回数を数千回
// 以下に抑えるために設ける。

const GL_NODES = [
  0, -0.5384693101056831, 0.5384693101056831, -0.906179845938664, 0.906179845938664,
] as const;
const GL_WEIGHTS = [
  0.5688888888888889, 0.47862867049936647, 0.47862867049936647, 0.23692688505618908,
  0.23692688505618908,
] as const;
/** 数値積分の許容相対誤差。積分の大きさに対する比で表す。 */
const QUADRATURE_RELATIVE_TOLERANCE = 1e-12;
/**
 * 被積分関数の大きさに対する丸め誤差の下限。倍精度の丸め誤差の数十倍に設定する。
 * 帯の面積の関数は短い辺でも a² 規模の値どうしを比較するため、区間を分割しても差が丸め誤差より
 * 小さくならない。この下限が無いと、短い辺ごとに分割深さの上限まで計算を続けてしまう。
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
 * `g` を区間 [lo, hi] で積分する。`scale` は積分の大きさの目安、`magnitude` は |g| の上限の
 * 目安とする。許容誤差は、`scale` の相対 1e-12 と `magnitude` の丸め誤差下限の大きい方になる。
 * `breakpoints` はあらかじめ分割しておく点であり、極付近の鋭いピークのように、
 * 粗い分割ではピーク自体を見落として収束したと誤判定する箇所に使う（B337）。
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
 * 扁平率が 1 に近いときに極の近くでだけ大きくなる量（子午線曲率半径や帯の面積の関数）を積分で見
 * 落とさないよう、極に当たる点 `center` の両側へ、ピークの幅 `width`（極半径と赤道半径の比の
 * 程度）から倍々に広がる分割点を配置する。幅が区間より大きい場合や中心が区間から遠い場合は分割点が
 * 区間内に入らず、通常の積分になる。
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

/**
 * 極付近のピークが粗い分割で見落とされるほど細いかを判定する。
 * 極半径が赤道半径の 1 割未満を基準とする。
 */
function polePeakIsNarrow(body: GeoBody): boolean {
  return body.polarRatio < 0.1;
}

// --- 楕円体の曲率半径 -------------------------------------------------------

/**
 * 1 − e²·sin²(緯度) を計算する。扁平率が 1 に近いと e² が 1 に丸められて極で 0 になり、
 * 半径が無限大や NaN になるため、cos² + δ²·sin² の形で書く（B337）。
 * cos は 1 − sin² から求めず、呼び出し側が緯度から直接算出した値を渡す。
 * 極付近では sin が 1 に丸められ、1 − sin² では余緯度の 2 乗が失われるためである。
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

// --- 1. 正距円筒の線の距離 --------------------------------------------------

/**
 * 地図上で直線に引いた線（緯度 lat1 から dLat、経度 dLon だけ進む線）の、惑星上での長さ（km）。
 * 緯線に沿う線と球面上の経線に沿う線は解析式で求め、それ以外は数値積分する。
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
    // 極に当たる点が区間内にある場合は、そこからの距離で余緯度を求める。
    // 端点の緯度から引く形では、反対側の極の近くで桁落ちが起きるためである。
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

/**
 * 地図上で 2 点を直線に結んだ線の、惑星上での長さ（km）。
 * 経度差は日付変更線をまたぐ最短の向き（§4.4）で取るため、東端と西端の 2 点は短い方の経路になる。
 * 大円距離が最短のため、この距離が大円距離より短くなることはない。
 */
export function equirectangularDistanceKm(
  a: WorldCoordinate,
  b: WorldCoordinate,
  geoParams: GeoParams,
): number {
  return straightLineKm(a.lat, b.lat - a.lat, shortestLonDeltaDeg(a.lon, b.lon), deriveBody(geoParams));
}

// --- 2. 大円距離 ------------------------------------------------------------

/** 2 点の中心角（ラジアン）。acos による丸め誤差を避けるため、haversine を atan2 で解く。 */
function centralAngleRad(a: WorldCoordinate, b: WorldCoordinate): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLon = shortestLonDeltaDeg(a.lon, b.lon) * DEG_TO_RAD;
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLon = Math.sin(dLon / 2);
  const h =
    sinHalfLat * sinHalfLat + cosLatDeg(a.lat) * cosLatDeg(b.lat) * sinHalfLon * sinHalfLon;
  // sqrt の前に、浮動小数点誤差による微小なはみ出しを防ぐため h を [0, 1] に制限する。
  const hClamped = h < 0 ? 0 : h > 1 ? 1 : h;
  return 2 * Math.atan2(Math.sqrt(hClamped), Math.sqrt(1 - hClamped));
}

/**
 * 弧が 1 本に決まらないとみなす sin(中心角) のしきい値。
 * 中心角が π に近ければ両端が対蹠点、0 に近ければほぼ同じ点になる。
 * 緯度 ±90° 上で経度だけが異なる 2 点も、同じ極の 1 点である。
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

/**
 * 赤道から指定緯度までの子午線弧長（km、北を正とする）。
 * 線の長さの区間計算など同じ設定での繰り返し呼び出しに備え、設定ごとにキャッシュする。
 */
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

/**
 * 近い方の極を通る子午線の経路長（km）。北極経由は (半子午線 / 2 − 赤道から a までの弧長) + (半
 * 子午線 / 2 − 赤道から b までの弧長)、南極経由は符号が逆になる。
 * 小さい方の値は半子午線 − |2 点の弧長の和| で求まる。
 */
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
 * 大円の弧を楕円体上で測った長さ（km）。弧は測る道具が描く `survey/great-circle-path` と同じ球面
 * 座標の弧を使う。扁平率が 0 でないときだけ呼ぶ。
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
  // 弧の向きは外積 n = p1 × p2 から求める。中心角 ω の sin で割る u = (p2 − cos ω·p1) / sin ω の
  // 形は使わない。対蹠点の近くでは haversine の h が 1 付近で丸められ、ω が π から約 2e-8 ずれて
  // 退化の判定を抜ける一方、分子の p2 + p1 は丸め誤差程度の大きさしか残らないためである。
  // その結果、u の長さが 1 から大きく外れて弧がつぶれ、短い方を選ぶ処理でその誤った短い値が
  // 採用されていた（範囲4審査）。|n| = sin(中心角) なので、退化の判定もここで行う。
  const n: [number, number, number] = [
    p1[1] * p2[2] - p1[2] * p2[1],
    p1[2] * p2[0] - p1[0] * p2[2],
    p1[0] * p2[1] - p1[1] * p2[0],
  ];
  const sinOmega = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
  if (sinOmega < DEGENERATE_ARC_SIN_TOLERANCE) {
    // 対蹠点を結ぶ大円は無数に存在する。楕円体上では極を通る子午線の半分が最短になる。
    if (omega > Math.PI / 2) return halfMeridianKm(body);
    // ほぼ同じ 2 点（1e-9 ラジアン、地球で 1 cm 未満）。向きによる半径の差は扁平率の程度で、
    // この距離では有意でないため赤道半径で算出する。
    return body.equatorialRadiusKm * omega;
  }
  // 弧上の点は p(t) = cos(tω)·p1 + sin(tω)·u で表す。u は p1 に直交する単位ベクトルである。
  // n × p1 は p2 の p1 に直交する成分で長さが |n| なので、正規化して u にする。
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
    // 弧の接線 p'(t) を南北成分（緯度の変化率）と東西成分（cos(緯度) × 経度の変化率）に分解する。
    // 極上ではすべて南北成分になる。z の変化率を cos(緯度) で割る形は、極付近で z が 1 に丸められて
    // 桁落ちが起き、東西成分を大きく誤算する（B337）。cos²(緯度) も 1 − z² ではなく x² + y² で
    // 求める。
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
  // z が極に最も近づく極値点の両側に分割点を置く。弧が極を通らない場合でも、
  // 余緯度が極半径の比の程度まで小さいとピークは同程度に細くなる。
  const thetaAtNorthmost = Math.atan2(u[2], p1[2]);
  const centers: number[] = [];
  for (const theta of [thetaAtNorthmost, thetaAtNorthmost + Math.PI]) {
    for (const turn of [-2 * Math.PI, 0, 2 * Math.PI]) centers.push((theta + turn) / omega);
  }
  const breakpoints = polePeakIsNarrow(body)
    ? poleBreakpoints(centers, body.polarRatio / omega, 0, 1)
    : [];
  const arc = integrate(speed, 0, 1, body.equatorialRadiusKm * omega, undefined, breakpoints);
  // 対蹠点に近いと、描画する弧が極経由の子午線より長くなり、対蹠点ちょうどで返す半子午線の長さへ
  // 不連続に変化する（B331）。小さい方を採用すれば連続になり、最短距離にも近づく。
  // 半赤道と半子午線の差は π·a·扁平率 以下であり、弧は対蹠点から離れるにつれて短くなる。
  // そのため弧が極経由より長くなりうるのは、対蹠点までの中心角が扁平率の程度の範囲に限られる。
  // そこから離れた箇所では極経由を計算せず、弧の長さをそのまま返す。
  const f = geoParams.flattening;
  const nearAntipode = Math.PI - omega < (2 * Math.PI * f) / ((1 - f) * (1 - f));
  return nearAntipode ? Math.min(arc, viaPoleKm(a, b, geoParams, body)) : arc;
}

/**
 * 大円距離（km）。扁平率 0 では、半径 赤道長 / 2π の球面上の最短距離（haversine）を返す。
 * 扁平率が 0 でないときは、同じ大円の弧を楕円体上で測った長さ（冒頭の定義 2）を返す。
 */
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

// --- 3. 線の長さ ------------------------------------------------------------

/**
 * 順序付きの点リストで表される折れ線の総延長（km）。各線分は日付変更線を考慮した最短経路で
 * 計算するため、日付変更線をまたぐ経路も分割や二重計上されずに連続して計測される（§4 項目 3）。
 * 既定の計測方式は地図上の直線（線情報が描く辺を惑星上で測った長さ）であり、
 * 測量線では大円距離も選択できる（FR-14）。
 *
 * 教訓 5.18 に従い、点が 2 点未満の場合も有効な入力として長さ 0 を返す。
 * 2 点未満のガードは、後続のペア参照で noUncheckedIndexedAccess を満たす役割も兼ねる。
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
    // 1 <= i < length のため両方とも定義済みだが、非安全な `!` アサーションを使わず
    // noUncheckedIndexedAccess を満たすために undefined を処理する。
    if (prev === undefined || curr === undefined) {
      continue;
    }
    total += distance(prev, curr, geoParams);
  }
  return total;
}

// --- 4. 面情報の面積 --------------------------------------------------------

/**
 * 赤道から緯度 φ までの帯について、経度 1 ラジアンあたりの面積（km²）から基準緯度での値を引いた
 * 関数。グリーンの定理で辺の経度差に掛ける量である。小さな面で大きな数値どうしの引き算による桁
 * 落ちを防ぐために基準を引く。閉じたリングでは基準の値は結果に影響しない。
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
    // 分母の 1 − e²·sin² は cos² + δ²·sin² の形で書く。扁平率が 1 に近いと e² が 1 に丸められて極で
    // 分母が 0 になり、面積が無限大になるためである（B337）。
    // atanh(e·s) も、e·s が 1 に丸められるのを避けて atanh(e·s) = log((1 + e·s)² / (1 − e²·sin²)) /
    // 2 と書く。
    const w = ellipsoidDenominator(body, s, Math.cos(lat));
    // e が小さいときは対数の形では 1 + e·s が 1 に丸められて 0 になるため、atanh(e·s) をそのまま
    // 使う。e が大きいときは (1 + e·s)(1 − e·s) = w を利用し、s の符号に応じて桁落ちの起きない方の
    // 対数表現を使う。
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

/**
 * 地図上の直線辺（緯度 lat1 から lat2）における帯の面積関数の平均値。
 * 球では解析式で求め、楕円体では数値積分する。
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
    // ∫₀¹ sin(lat1 + dLat·t) dt = sin(中点)·sinc(dLat / 2) で計算する。
    // cos の差で書くと桁落ちが起きる。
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
 * 1 つのリングの頂点列が囲む領域の、惑星上での面積（km²、絶対値）。辺は地図上の直線とする。
 * 先に経度を連続した値に直す（§4.4）ため、日付変更線をまたぐリングも 1 つの領域として扱われ、
 * 南緯 −90° の辺で世界を 1 周するリングは極までの領域になる。
 * 辺の経度差しか使わないため、リングを 360° ずらしても値は変わらない。
 *
 * 教訓 5.18 / §4.5 に従い、頂点が 3 点未満の場合も有効な入力として面積 0 を返す。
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
 * 形状に含まれる各リングの合計面積（km²）。符号は頂点の巻き順ではなくリングの種別で決まる（§4 項目
 * 4）。領土リングの絶対面積を加算し、穴リングの絶対面積を減算する。
 * 先頭リングだけで省略せず、すべてのリングを処理する（教訓 5.1）。
 * 結果は `Σ|territory| − Σ|hole|` とし、穴が領土を上回る場合もそのまま差を返す。
 * 妥当性の検証は別の部分の担当とする（§4.5）。
 *
 * `resolve` はリングの頂点 ID を座標に変換する。リングは座標を直接持たず ID を保持するためである
 * （U03 R6）。解決できない頂点は飛ばし、残った頂点だけで面積を計算する。
 * 残りが 3 点未満なら、つぶれたリングと同じ規則で 0 になる。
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
 * Shape 全体の合計面積（km²）を求める補助関数（§4 項目 4）。
 * 渡された参照関数で頂点 ID を座標に解決し、polygonAreaKm2 に委譲する。
 */
export function shapeAreaKm2(
  shape: Shape,
  resolve: (vertexId: Ring['vertexIds'][number]) => WorldCoordinate | undefined,
  geoParams: GeoParams,
): number {
  return polygonAreaKm2(shape.rings, resolve, geoParams);
}

/**
 * 解決済みの {@link GeoMultiPolygon} の合計面積（km²）。
 * U08 の派生形状解決（`resolveFeatureArea`）が返す形状、すなわち末端地物自身の解決済み形状や、
 * 集約地物の下位領域の和集合が対象となる（FR-20 / FR-35、単一真実源 教訓 5.29）。
 * 各ポリゴンのインデックス 0 の外周を加算し、インデックス 1 以降の穴を減算する。
 * {@link polygonAreaKm2} と同じ「領土を正、穴を負」の規則だが、解決済みの GeoPolygon は種別タグを
 * 持たず「外周の後に穴が続く」規約（geometry/types の `GeoPolygon` を参照）であるため、
 * 保存済みの `RING_KIND` ではなくリングの位置で判定する。
 * 新しい面積アルゴリズムは導入せず、すべてのリングの絶対面積を単一の {@link ringAreaKm2} で
 * 計算する。{@link ringAreaKm2} 自体が ±360° の日付変更線を処理するため、`shapeAreaKm2` 経由の末端
 * 地物の面積と、この関数経由の集約地物の面積で同じ計算を共有できる。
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
      // インデックス 0 は外周の領土リング、1 以降は穴リングである。
      // polygonAreaKm2 の領土加算・穴減算に対応する。
      if (i === 0) territory += area;
      else hole += area;
    }
  }
  return territory - hole;
}
