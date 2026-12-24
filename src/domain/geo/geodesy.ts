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
//      球の座標として結んだ弧）を楕円体の上でたどった長さと、近い方の極を通る子午線の
//      道の長さの小さいほう。反対側の 2 点では弧が 1 本に決まらず極経由が最短で、
//      弧だけでは反対側のすぐ外で値が跳ぶため（B331）。楕円体の上の最短距離（測地線）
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

/**
 * cos(緯度) を余緯度（極までの緯度の差）の正弦で出す。緯度をラジアンに直して
 * cos を取ると、極の近くでは余緯度がラジアンの丸め（約 2e-16）に埋もれる（B337）。
 */
function cosLatDeg(latDeg: number): number {
  return Math.abs(latDeg) <= 90
    ? Math.sin((90 - Math.abs(latDeg)) * DEG_TO_RAD)
    : Math.cos(latDeg * DEG_TO_RAD);
}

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
 * `breakpoints` は先に割っておく点（極の近くの鋭い山のように、粗い格子では
 * 山そのものを見落として「割っても変わらない」と誤る所に使う。B337）。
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
 * 扁平率が 1 に近いとき、極の近くでだけ大きくなる量（子午線曲率半径・帯の面積の
 * 関数）を積分が拾えるよう、極に当たる点 `center` の両側へ、山の幅 `width`
 * （極半径と赤道半径の比の程度）から倍々に広がる切り口を置く。幅が区間より
 * 大きい・中心が遠いときは切り口が区間に入らず、従来どおりの積分になる。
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

/** 極の山が粗い格子で見落とされるほど細いか（極半径が赤道半径の 1 割未満）。 */
function polePeakIsNarrow(body: GeoBody): boolean {
  return body.polarRatio < 0.1;
}

// --- 楕円体の曲率半径 --------------------------------------------------------

/**
 * 1 − e²·sin²(緯度)。cos² + δ²·sin² と書くのは、扁平率が 1 に近いと e² が 1 に
 * 丸まって極で 0 になり、半径が無限大・NaN になるため（B337）。cos は
 * 1 − sin² から引かず、呼び手が緯度から直接出したものを渡す（極の近くでは
 * sin が 1 に丸まり、1 − sin² が余緯度の二乗を失う）。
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

// B442: 極の山がラジアンの刻みより細くなる領域では、極からの距離を
// 積分の変数にする。1 - t や π/2 - φ では、山の幅を丸めで失う。
const POLAR_CHART_LAT = 89;
const POLAR_CHART_COS = Math.sin((90 - POLAR_CHART_LAT) * DEG_TO_RAD);
// B442: 扁平率だけでなく極までの余角で選ぶ。球は式で出し、楕円体の
// 極に近い形は共通の余角の計算で測る（極半径比1e-6で分岐しない）。
function needsPolarLatitudeChart(body: GeoBody, lat: number): boolean {
  return body.eccentricitySquared !== 0 && Math.abs(lat) >= POLAR_CHART_LAT;
}

/** 極を原点とする余緯度の区間を積分する。区間の向きは長さに影響しない。 */
function integratePolarChart(
  g: (angle: number) => number,
  x1: number,
  x2: number,
  body: GeoBody,
  scale: number,
): number {
  const lo = Math.min(x1, x2);
  const hi = Math.max(x1, x2);
  if (lo === hi) return 0;
  return integrate(g, lo, hi, scale, undefined,
    poleBreakpoints([0], body.polarRatio, lo, hi));
}

function flatStraightLineKm(
  lat1: number,
  lat2: number,
  dLonDeg: number,
  body: GeoBody,
): number {
  const dLon = Math.abs(dLonDeg) * DEG_TO_RAD;
  const dLat = Math.abs(lat2 - lat1) * DEG_TO_RAD;
  if (dLat === 0) {
    const cos = cosLatDeg(lat1);
    return primeVerticalRadius(body, Math.sin(lat1 * DEG_TO_RAD), cos) * cos * dLon;
  }
  const slope = dLon / dLat;
  const speed = (x: number): number => {
    const s = Math.cos(x);
    const c = Math.sin(x);
    return Math.hypot(primeVerticalRadius(body, s, c) * c * slope, meridianRadius(body, s, c));
  };
  const segment = (p: number, q: number): number => {
    if (Math.max(Math.abs(p), Math.abs(q)) < POLAR_CHART_LAT) {
      const span = Math.abs(q - p) * DEG_TO_RAD;
      const eastAngle = dLon * (span / dLat);
      const segmentSpeed = (t: number): number => {
        const lat = (p + (q - p) * t) * DEG_TO_RAD;
        const sin = Math.sin(lat);
        const cos = Math.cos(lat);
        return Math.hypot(
          primeVerticalRadius(body, sin, cos) * cos * eastAngle,
          meridianRadius(body, sin, cos) * span,
        );
      };
      const scale = Math.min(body.equatorialRadiusKm * (span + eastAngle),
        2 * Math.max(segmentSpeed(0), segmentSpeed(1)));
      return integrate(segmentSpeed, 0, 1, scale);
    }
    const x1 = (90 - Math.abs(p)) * DEG_TO_RAD;
    const x2 = (90 - Math.abs(q)) * DEG_TO_RAD;
    const span = Math.abs(q - p) * DEG_TO_RAD;
    if (span < Math.min(x1, x2) / 100) {
      const start = Math.min(x1, x2);
      return integrate((t) => speed(start + span * t), 0, 1, 2 * Math.max(speed(x1), speed(x2))) * span;
    }
    // 東西・南北の各成分は余緯度に対し単調。両端の速度の大きい方の
    // 2 倍で全区間を覆える。短い区間では積分の大きさに許容誤差を合わせる。
    const scale = Math.min(
      body.equatorialRadiusKm * span * (1 + slope),
      2 * span * Math.max(speed(x1), speed(x2)),
    );
    return integratePolarChart(speed, x1, x2, body, scale);
  };
  return lat1 * lat2 < 0 ? segment(lat1, 0) + segment(0, lat2) : segment(lat1, lat2);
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
    // 極に当たる点が区間の中にあるときは、そこからの距離で余緯度を出す
    // （端点の緯度から引く形は、反対側の極の近くで桁が落ちる）。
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
 * 正距円筒の線の距離（km）: 地図の上で 2 点をまっすぐ結んだ線を、惑星の上でたどった長さ。
 * 経度の差は継ぎ目をまたぐ最短の向き（§4.4）なので、東の端と西の端の 2 点は短いほうを回る。
 * 大円距離より短くはならない（大円は最短の線）。
 */
export function equirectangularDistanceKm(
  a: WorldCoordinate,
  b: WorldCoordinate,
  geoParams: GeoParams,
): number {
  const body = deriveBody(geoParams);
  if (needsPolarLatitudeChart(body, Math.max(Math.abs(a.lat), Math.abs(b.lat)))) {
    return flatStraightLineKm(a.lat, b.lat, shortestLonDeltaDeg(a.lon, b.lon), body);
  }
  return straightLineKm(a.lat, b.lat - a.lat, shortestLonDeltaDeg(a.lon, b.lon), body);
}

// --- 2. 大円距離 --------------------------------------------------------------

/** 2 点の中心角（ラジアン）。haversine を atan2 で解く（acos の丸めの弱さを避ける）。 */
function centralAngleRad(a: WorldCoordinate, b: WorldCoordinate): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLon = shortestLonDeltaDeg(a.lon, b.lon) * DEG_TO_RAD;
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLon = Math.sin(dLon / 2);
  const h =
    sinHalfLat * sinHalfLat + cosLatDeg(a.lat) * cosLatDeg(b.lat) * sinHalfLon * sinHalfLon;
  // Clamp h into [0, 1] against tiny floating overshoot before sqrt.
  const hClamped = h < 0 ? 0 : h > 1 ? 1 : h;
  return 2 * Math.atan2(Math.sqrt(hClamped), Math.sqrt(1 - hClamped));
}

/**
 * 通常の外積から弧の向きを安定して出せないとみなす sin(中心角)。
 * 0 または π に近ければ、球上で近くても楕円体での長さは同じとは限らないので、
 * 緯度差・和と経度の半角で弧の向きを出す経路を使う。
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
  return polePeakIsNarrow(body) ? flatStraightLineKm(-90, 90, 0, body) : straightLineKm(-90, 180, 0, body);
}

/**
 * 赤道から緯度までの子午線の弧長（km、北が正）。同じ設定での繰り返し
 * （線の長さの区間ごと）に備えて、設定ごとに覚える。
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
  const arc = Math.sign(latDeg) * (polePeakIsNarrow(body)
    ? flatStraightLineKm(0, Math.abs(latDeg), 0, body)
    : straightLineKm(0, Math.abs(latDeg), 0, body));
  if (cache.size >= 8192) cache.clear();
  cache.set(latDeg, arc);
  return arc;
}

/**
 * 近い方の極を通る子午線の道の長さ（km）。北極経由は
 * (半子午線/2 − 赤道から a までの弧) + (半子午線/2 − 赤道から b までの弧)、
 * 南極経由は符号が逆で、小さいほうは半子午線 − |2 点の弧長の和|。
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
 * 大円の弧（測る道具が描く線。`survey/great-circle-path` と同じ球の座標の弧）を、
 * 楕円体の上でたどった長さ（km）。扁平率が 0 でないときだけ呼ぶ。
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
  // 弧の向きは外積 n = p1 × p2 から作る。中心角 ω の sin で割る形
  // （u = (p2 − cos ω·p1) / sin ω）は使わない: 反対側の近くでは haversine の
  // h が 1 の近くで丸まり、ω が π から約 2e-8 ずれて縮退の判定をすり抜ける一方、
  // 分子 p2 + p1 は丸めの大きさしかなく、u の長さが 1 から大きく外れて弧が
  // 潰れ、短いほうを取る所でその短い値が選ばれていた（範囲4審査）。
  // |n| = sin(中心角) なので、縮退の判定もこちらで行う。
  const n: [number, number, number] = [
    p1[1] * p2[2] - p1[2] * p2[1],
    p1[2] * p2[0] - p1[0] * p2[2],
    p1[0] * p2[1] - p1[1] * p2[0],
  ];
  const sinOmega = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
  if (sinOmega < DEGENERATE_ARC_SIN_TOLERANCE) {
    // 球の上で同じ点・反対側に近いというだけでは楕円体の距離は決まらない。
    // ほぼ同じ 2 点でも、球上の中心角が小さいことは楕円体で短いことを保証しない。
    // 極の近くでは曲率半径が極半径比の逆数に比例する（B442）。実際の弧を数える。
    return flatGreatCircleKm(a, b, geoParams, body);
  }
  if (Math.abs(n[2]) <= sinOmega * POLAR_CHART_COS) {
    // 大円が極の近くを通る形では、扁平率が切替の境目の両側でも余角の積分を使う。
    return flatGreatCircleKm(a, b, geoParams, body);
  }
  // 弧の上の点 p(t) = cos(tω)·p1 + sin(tω)·u（u は p1 に直交する単位ベクトル）。
  // n × p1 は p2 の p1 に直交する成分で、長さは |n|。長さ 1 にそろえて u にする。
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
    // 弧の接線 p'(t) を、南北（緯度の変わる速さ）と東西（cos(緯度)·経度の変わる速さ）に
    // 分ける。極の上では全部が南北。z の変わる速さを cos(緯度) で割る形は、極の近くで
    // z が 1 に丸まって桁が落ち、東西の分を大きく読み違える（B337）。
    // cos²(緯度) も 1 − z² でなく x² + y² で出す。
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
  // z が極に最も近づく点（z の極値）の両側に切り口を置く。弧が極を通らなくても、
  // 余緯度が極半径の比の程度まで小さいと山は同じだけ細い。
  const thetaAtNorthmost = Math.atan2(u[2], p1[2]);
  const centers: number[] = [];
  for (const theta of [thetaAtNorthmost, thetaAtNorthmost + Math.PI]) {
    for (const turn of [-2 * Math.PI, 0, 2 * Math.PI]) centers.push((theta + turn) / omega);
  }
  const breakpoints = polePeakIsNarrow(body)
    ? poleBreakpoints(centers, body.polarRatio / omega, 0, 1)
    : [];
  const arc = integrate(speed, 0, 1, body.equatorialRadiusKm * omega, undefined, breakpoints);
  // 反対側に近いと、描く弧は極経由の子午線より長くなり、反対側ちょうどで
  // 返す半子午線へ跳ぶ（B331）。小さいほうを取れば連続で、最短距離にも近い。
  // 弧が極経由より長くなりうるのは、反対側までの中心角が扁平率の程度の
  // 範囲だけなので（半赤道と半子午線の差は π·a·扁平率以下で、弧は反対側から
  // 離れるにつれてその分だけ短くなる）、離れた所では計算せず弧を返す。
  const f = geoParams.flattening;
  const nearAntipode = Math.PI - omega < (2 * Math.PI * f) / ((1 - f) * (1 - f));
  return nearAntipode ? Math.min(arc, viaPoleKm(a, b, geoParams, body)) : arc;
}

/** 極へ近い短い道は赤道からの大きな弧長どうしを引かず、極から直接積む。 */
function chartViaPoleKm(a: WorldCoordinate, b: WorldCoordinate, geoParams: GeoParams, body: GeoBody): number {
  if (a.lat * b.lat > 0 && Math.min(Math.abs(a.lat), Math.abs(b.lat)) >= POLAR_CHART_LAT) {
    const pole = Math.sign(a.lat) * 90;
    return flatStraightLineKm(a.lat, pole, 0, body) + flatStraightLineKm(b.lat, pole, 0, body);
  }
  return viaPoleKm(a, b, geoParams, body);
}

function limitChartArcByPole(
  arc: number,
  omega: number,
  a: WorldCoordinate,
  b: WorldCoordinate,
  geoParams: GeoParams,
  body: GeoBody,
): number {
  // 既存の大円距離と同じ上限。極経由が短くなり得ない小さな弧では
  // 子午線を積分しない（通常の扁平率の測量の速さを保つ）。
  const f = geoParams.flattening;
  return Math.PI - omega < (2 * Math.PI * f) / ((1 - f) * (1 - f))
    ? Math.min(arc, chartViaPoleKm(a, b, geoParams, body))
    : arc;
}

/**
 * 極の近くの大円を、その大円上で極に最も近い点を原点とする座標で積分する。
 * 平面の法線の鉛直成分 k は最小の cos(緯度)。弧の角度 x に対して
 * cos²(緯度) = sin²(x) + k² cos²(x)。ピークでの桁落ちを起こす 1 - z² は使わない。
 */
function flatGreatCircleKm(
  a: WorldCoordinate,
  b: WorldCoordinate,
  geoParams: GeoParams,
  body: GeoBody,
): number {
  const deltaLon = shortestLonDeltaDeg(a.lon, b.lon);
  if (Math.abs(a.lat) === 90 || Math.abs(b.lat) === 90 || deltaLon === 0) {
    return flatStraightLineKm(a.lat, b.lat, 0, body);
  }
  if (Math.abs(deltaLon) === 180) return chartViaPoleKm(a, b, geoParams, body);
  if (a.lat === 0 && b.lat === 0) {
    const omega = Math.abs(deltaLon) * DEG_TO_RAD;
    return limitChartArcByPole(body.equatorialRadiusKm * omega, omega, a, b, geoParams, body);
  }
  // 始点の経度を 0 として外積を求める。反対側までの小さな経度差は余角で出す。
  const lon = deltaLon * DEG_TO_RAD;
  const sinLon = Math.abs(deltaLon) > 90
    ? Math.sign(deltaLon) * Math.sin((180 - Math.abs(deltaLon)) * DEG_TO_RAD)
    : Math.sin(lon);
  const p1 = [cosLatDeg(a.lat), 0, Math.sin(a.lat * DEG_TO_RAD)] as const;
  const c2 = cosLatDeg(b.lat);
  const p2 = [c2 * Math.cos(lon), c2 * sinLon, Math.sin(b.lat * DEG_TO_RAD)] as const;
  const nx = -p1[2] * p2[1];
  // |経度差| が 0 または 180 に近いと、外積の y 成分の引き算で向きを失う。
  // sin(緯度差/和) と半角の二乗で直接求める。
  const latDiff = a.lat - b.lat;
  const latSum = a.lat + b.lat;
  const colatSum = (90 - Math.abs(a.lat)) + (90 - Math.abs(b.lat));
  const sinDiff = Math.abs(latDiff) <= 90
    ? Math.sin(latDiff * DEG_TO_RAD) : Math.sign(latDiff) * Math.sin(colatSum * DEG_TO_RAD);
  const sinSum = Math.abs(latSum) <= 90
    ? Math.sin(latSum * DEG_TO_RAD) : Math.sign(latSum) * Math.sin(colatSum * DEG_TO_RAD);
  const ny = Math.abs(deltaLon) <= 90
    ? sinDiff - 2 * p1[2] * c2 * Math.sin(lon / 2) ** 2
    : -sinSum + 2 * p1[2] * c2 * Math.sin((180 - Math.abs(deltaLon)) * DEG_TO_RAD / 2) ** 2;
  const nz = p1[0] * p2[1];
  const horizontal = Math.hypot(nx, ny);
  const norm = Math.hypot(horizontal, nz);
  if (norm === 0) {
    return centralAngleRad(a, b) > Math.PI / 2 ? halfMeridianKm(body) : 0;
  }
  if (horizontal === 0) {
    // 水平面の弧は赤道。極経由の道と比べる。
    return limitChartArcByPole(body.equatorialRadiusKm * Math.abs(lon), Math.abs(lon), a, b, geoParams, body);
  }
  const h = horizontal / norm;
  const k = nz / norm;
  const tx = ny / horizontal;
  const ty = -nx / horizontal;
  // 各点の、近い方の極値までの角度を直接出す。π/2 − θ ではない。
  const position = (p: readonly [number, number, number]) => {
    const side = p[0] * tx + p[1] * ty;
    const hemisphere = p[2] >= 0;
    const quadrant = hemisphere ? (side >= 0 ? 0 : 3) : (side >= 0 ? 1 : 2);
    const angle = Math.atan2(Math.abs(side), Math.abs(p[2]) / h);
    return { quadrant, angle };
  };
  const first = position(p1);
  const last = position(p2);
  const count = (last.quadrant - first.quadrant + 4) % 4;
  const speed = (x: number): number => {
    const sin = Math.sin(x);
    const cos = Math.cos(x);
    const cosLat = Math.hypot(sin, k * cos);
    const sinLat = h * cos;
    const north = cosLat === 0 ? 1 : h * sin / cosLat;
    const east = cosLat === 0 ? 0 : k / cosLat;
    return Math.hypot(
      meridianRadius(body, sinLat, cosLat) * north,
      primeVerticalRadius(body, sinLat, cosLat) * east,
    );
  };
  let arc = 0;
  const omega = Math.atan2(norm, p1[0] * p2[0] + p1[2] * p2[2]);
  if (count === 0 && omega < 1e-5 && Math.min(first.angle, last.angle) > 1e-5) {
    // 短い弧で近い 2 つの角の差を取らない。極から離れていれば山はない。
    const start = Math.min(first.angle, last.angle);
    arc = integrate(t => speed(start + t * omega), 0, 1, body.equatorialRadiusKm) * omega;
    return limitChartArcByPole(arc, omega, a, b, geoParams, body);
  }
  for (let i = 0; i <= count; i += 1) {
    const q = (first.quadrant + i) % 4;
    const from = i === 0 ? first.angle : q % 2 === 0 ? 0 : Math.PI / 2;
    const to = i === count ? last.angle : q % 2 === 0 ? Math.PI / 2 : 0;
    arc += integratePolarChart(speed, from, to, body,
      body.equatorialRadiusKm * Math.abs(to - from));
  }
  return limitChartArcByPole(arc, omega, a, b, geoParams, body);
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
  return ellipsoidGreatCircleKm(a, b, omega, geoParams, body);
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
    // 分母は 1 − e²·sin² を cos² + δ²·sin² と書く（B337。e² は扁平率が 1 に
    // 近いと 1 に丸まり、極で分母が 0 になって面積が無限大になる）。
    // atanh(e·s) も、e·s が 1 に丸まる形を避けて
    // atanh(e·s) = log((1 + e·s)² / (1 − e²·sin²)) / 2 と書く。
    const w = ellipsoidDenominator(body, s, Math.cos(lat));
    // e が小さいときは atanh(e·s) そのまま（対数の形は 1 + e·s が 1 に丸まって
    // 0 になる）。e が大きいときは (1 + e·s)(1 − e·s) = w を使って、
    // s の符号で桁の落ちないほうの対数の形にする。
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

function flatZoneE2(body: GeoBody): number {
  // 球に近い形では 1-δ² の差し引きが離心率を失う。
  return body.polarRatio < 0.5 ? 1 - body.polarRatio ** 2 : body.eccentricitySquared;
}

/** B442: 帯の関数の atanh(e sinφ)。極で引き算から分母を作らない。 */
function flatZoneAtanh(e: number, sine: number, w: number): number {
  return e < 0.5 || Math.abs(sine) < 0.5
    ? Math.atanh(e * sine)
    : Math.sign(sine) * Math.log((1 + e * Math.abs(sine)) ** 2 / w) / 2;
}

interface ZoneReference {
  readonly lat: number;
  readonly sine: number;
  readonly cosine: number;
  readonly colat: number;
  readonly w: number;
  readonly atanh: number;
  readonly zone: number;
}

function flatZoneReference(body: GeoBody, lat: number): ZoneReference {
  const sine = Math.sin(lat * DEG_TO_RAD);
  const cosine = cosLatDeg(lat);
  const w = ellipsoidDenominator(body, sine, cosine);
  const e = Math.sqrt(flatZoneE2(body));
  const atanh = flatZoneAtanh(e, sine, w);
  return {
    lat, sine, cosine, colat: (90 - Math.abs(lat)) * DEG_TO_RAD, w, atanh,
    zone: body.polarRadiusKm ** 2 / 2 * (sine / w + atanh / e),
  };
}

/**
 * 2 つの帯の差を直接出す。s=sinφ, r=sinφ₀, w=1-e²s²。
 * s/w-r/w₀ = (s-r)(1+e²sr)/(w w₀)。
 * 近い極の s と r がともに 1 へ丸まっても、s-r 自体は余角の半角で出す。
 * atanh の差も引き算せず、差の公式の分母 1-e²sr を
 * (cos²φ+cos²φ₀+(s-r)²)/2+δ²sr にして極で桁を失わない。
 */
function flatZoneDifference(
  body: GeoBody,
  sine: number,
  cosine: number,
  sinDiff: number,
  reference: ZoneReference,
): number {
  if (sinDiff === 0) return 0;
  const delta2 = body.polarRatio ** 2;
  const e2 = flatZoneE2(body);
  const e = Math.sqrt(e2);
  const w = ellipsoidDenominator(body, sine, cosine);
  const sr = sine * reference.sine;
  // 反対の極どうしでは 1+e²sr も 0 に丸まる。1+sr を余弦と和から作る。
  const numeratorFactor = sr >= 0 ? 1 + e2 * sr
    : (cosine ** 2 + reference.cosine ** 2 + (sine + reference.sine) ** 2) / 2 - delta2 * sr;
  const rationalDiff = sinDiff * numeratorFactor / (w * reference.w);
  const denominator = (cosine ** 2 + reference.cosine ** 2 + sinDiff ** 2) / 2 + delta2 * sr;
  const ratio = e * sinDiff / denominator;
  const atanhOverE = Math.abs(ratio) < 1e-8
    ? sinDiff / denominator
    : (Math.abs(ratio) < 0.5 ? Math.atanh(ratio) : flatZoneAtanh(e, sine, w) - reference.atanh) / e;
  return body.polarRadiusKm ** 2 / 2 * (rationalDiff + atanhOverE);
}

function flatZoneDifferenceAtLatitude(body: GeoBody, lat: number, ref: ZoneReference): number {
  // sinφ - sinφ₀ = 2cos((φ+φ₀)/2)sin((φ-φ₀)/2)。
  // 同じ極の近くでは、cos の余角も各緯度の余緯度から積む。
  const cosMid = lat * ref.lat > 0
    ? Math.sin(((90 - Math.abs(lat)) + (90 - Math.abs(ref.lat))) * DEG_TO_RAD / 2)
    : Math.cos((lat + ref.lat) * DEG_TO_RAD / 2);
  const diff = 2 * cosMid * Math.sin((lat - ref.lat) * DEG_TO_RAD / 2);
  return flatZoneDifference(body, Math.sin(lat * DEG_TO_RAD), cosLatDeg(lat), diff, ref);
}

/** B442: 斜めの辺も極に近い側から積分する。左右の半球は別に積む。 */
function flatMeanZoneAlongEdge(
  lat1: number,
  lat2: number,
  reference: ZoneReference,
  body: GeoBody,
): number {
  const span = Math.abs(lat2 - lat1) * DEG_TO_RAD;
  if (span === 0) return flatZoneDifferenceAtLatitude(body, lat1, reference);
  const segment = (a: number, b: number) => {
    const hemisphere = a + b < 0 ? -1 : 1;
    // 帯は単調なので両端の差は被積分関数の大きさの上限。
    const maxDifference = Math.max(Math.abs(flatZoneDifferenceAtLatitude(body, a, reference)),
      Math.abs(flatZoneDifferenceAtLatitude(body, b, reference)));
    if (Math.max(Math.abs(a), Math.abs(b)) < POLAR_CHART_LAT) {
      return integrate(t => flatZoneDifferenceAtLatitude(body, a + (b - a) * t, reference),
        0, 1, maxDifference) * Math.abs(b - a) * DEG_TO_RAD;
    }
    const x1 = (90 - Math.abs(a)) * DEG_TO_RAD;
    const x2 = (90 - Math.abs(b)) * DEG_TO_RAD;
    const span = Math.abs(b - a) * DEG_TO_RAD;
    const value = (x: number) => {
      const sine = hemisphere * Math.cos(x);
      const cosine = Math.sin(x);
      const diff = hemisphere * reference.lat > 0
        ? -2 * hemisphere * Math.sin((x + reference.colat) / 2) * Math.sin((x - reference.colat) / 2)
        : sine - reference.sine;
      return flatZoneDifference(body, sine, cosine, diff, reference);
    };
    // 狭い帯では余角どうしの差を幅にしない。山から離れた区間を
    // 小さい幅で直接積む（両端の余角を引くと、面積の有効数字が減る）。
    if (span < Math.min(x1, x2) / 100) {
      const start = Math.min(x1, x2);
      return integrate((t) => value(start + span * t), 0, 1, maxDifference) * span;
    }
    const scale = Math.min(maxDifference * span,
      body.equatorialRadiusKm ** 2 * body.polarRatio + Math.abs(reference.zone) * span);
    return integratePolarChart(value, x1, x2, body, scale);
  };
  const total = lat1 * lat2 < 0 ? segment(lat1, 0) + segment(0, lat2) : segment(lat1, lat2);
  return total / span;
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

function flatRingAreaKm2(
  vertices: readonly WorldCoordinate[],
  lons: readonly number[],
  body: GeoBody,
): number {
  // 極に大きな面積が集中すると、輪の先頭を基準にしたときに小さな差が
  // 大きな帯面積の引き算に埋もれる。極から最も遠い頂点を基準とする。
  const refLat = vertices.reduce((best, vertex) =>
    Math.abs(vertex.lat) < Math.abs(best) ||
    (Math.abs(vertex.lat) === Math.abs(best) && vertex.lat < best)
      ? vertex.lat : best, vertices[0]?.lat ?? 0);
  const reference = flatZoneReference(body, refLat);
  let signed = 0;
  for (let i = 0; i < vertices.length; i += 1) {
    const j = (i + 1) % vertices.length;
    const v1 = vertices[i];
    const v2 = vertices[j];
    const lon1 = lons[i];
    const lon2 = lons[j];
    if (v1 === undefined || v2 === undefined || lon1 === undefined || lon2 === undefined) continue;
    const dLon = (lon2 - lon1) * DEG_TO_RAD;
    if (dLon === 0) continue;
    signed += dLon * flatMeanZoneAlongEdge(v1.lat, v2.lat, reference, body);
  }
  return Math.abs(signed);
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
  const firstLat = vertices[0]?.lat ?? 0;
  // 極の帯、狭い緯度帯、または δ² が小さく従来の積分の許容誤差に比べて
  // 帯の値が桁落ちしやすい形だけ差を直接積む。通常の輪は従来の速い経路。
  // 極に触れる面は扁平率によらず同じ経路なので、比 1e-6 の跳びはない。
  if (body.eccentricitySquared !== 0 && (
    body.polarRatio ** 2 < Math.sqrt(QUADRATURE_RELATIVE_TOLERANCE) ||
    vertices.some((vertex) => Math.abs(vertex.lat) >= POLAR_CHART_LAT) ||
    vertices.every((vertex) => Math.abs(vertex.lat - firstLat) <= 1e-5)
  )) {
    return flatRingAreaKm2(vertices, lons, body);
  }
  const refLat = firstLat * DEG_TO_RAD;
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
