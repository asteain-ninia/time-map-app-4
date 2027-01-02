// 点と多角形、線分どうしの位置関係を調べる関数。
//
// 境界の扱いは次のとおり。
// - 点が辺か頂点の上にあれば `boundary` を返す。内側に数えるかは、呼び出し側が決める。
// - 線分どうしは、交差・端で触れる・一直線に重なる、を分けて返す。
//
// 経度は連続した値で渡す。

import { orient2d } from 'robust-predicates';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { isOnQuantizeGrid, QUANTIZE_SCALE, quantizeRing, quantizedEqual, toCellCoordinates } from './quantize';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from './types';

export const POINT_LOCATION = {
  Inside: 'inside',
  Outside: 'outside',
  Boundary: 'boundary',
} as const;

export type PointLocation = (typeof POINT_LOCATION)[keyof typeof POINT_LOCATION];

// これより小さい座標が混ざると、orient2d の途中の値が小さくなりすぎ、符号が 0 になったり
// 逆になったりする。そのときだけ、整数で計算し直す。
//
// この境目は計算の仕方を選ぶためのもので、「ほぼ一直線」とみなす許容差ではない。
const MIN_FAST_ORIENTATION_COORDINATE = 2 ** -350;
function orientationNeedsExact(a: WorldCoordinate, b: WorldCoordinate, c: WorldCoordinate): boolean {
  const t = MIN_FAST_ORIENTATION_COORDINATE;
  return (a.lon !== 0 && Math.abs(a.lon) < t) || (a.lat !== 0 && Math.abs(a.lat) < t) ||
    (b.lon !== 0 && Math.abs(b.lon) < t) || (b.lat !== 0 && Math.abs(b.lat) < t) ||
    (c.lon !== 0 && Math.abs(c.lon) < t) || (c.lat !== 0 && Math.abs(c.lat) < t);
}

/**
 * a→b→c の曲がる向き。符号だけに意味がある。`orient2d` に合わせ、(b - a) × (c -
 * a) とは逆の符号になる。
 *
 * ふつうの式は、丸め誤差で、一直線の点でも 0 にならず、a と b を入れ替えると符号が変わる。
 * `orient2d` は正しい符号を返す。座標がとても小さいときだけ、整数で計算し直す
 * （MIN_FAST_ORIENTATION_COORDINATE）。許容差は、座標の大きさで意味が変わるので使わない。
 *
 * 大きさは丸めを含むので、比を取って交点の位置に使ってはいけない。交点は
 * {@link exactCrossingPoint} で求める。
 */
function cross(a: WorldCoordinate, b: WorldCoordinate, c: WorldCoordinate): number {
  const fast = orient2d(a.lon, a.lat, b.lon, b.lat, c.lon, c.lat);
  return Math.abs(fast) >= 2 ** -1000 ? fast : crossSmall(a, b, c, fast);
}

/** 向きの符号だけを返す（度・格子の座標で共通）。 */
export function orientationSign(a: WorldCoordinate, b: WorldCoordinate, c: WorldCoordinate): number {
  return Math.sign(cross(a,b,c));
}

/** orient2d の返り値が極小のときの分。極小の座標が無ければ返り値のまま。 */
function crossSmall(a: WorldCoordinate, b: WorldCoordinate, c: WorldCoordinate, fast: number): number {
  if (!orientationNeedsExact(a, b, c)) return fast;
  const { scaled } = scaleDyadic([a.lon, a.lat, b.lon, b.lat, c.lon, c.lat]);
  const [ax, ay, bx, by, cx, cy] = scaled as [bigint, bigint, bigint, bigint, bigint, bigint];
  // 符号の向きを orient2d に合わせる。数値へ戻すと 0 になることがあるので、整数のまま符号を返す。
  const det = (ay - cy) * (bx - cx) - (ax - cx) * (by - cy);
  return det < 0n ? -1 : det > 0n ? 1 : 0;
}

/**
 * 点が輪の内側・外側・辺の上のどれかを調べる。最後の頂点から先頭へ戻る辺も含める。頂点が
 * 3 つ未満の輪には、内側が無い。
 *
 * `bySign` が真なら、割り算の式を使わず、向きの符号だけで決める（{@link pointInCells}）。
 * `edgesFor` を渡すと、それが選んだ辺だけを見る。
 */
function locateInRing(point: WorldCoordinate, ring: GeoRing, bySign: boolean, edgesFor?: EdgesFor): PointLocation {
  const n = ring.length;
  if (n === 0) return POINT_LOCATION.Outside;

  let inside = false;
  const chosen = edgesFor?.(ring, point);
  const count = chosen?.length ?? n;
  for (let k = 0; k < count; k += 1) {
    // 辺は、頂点 j から次の頂点 i まで。
    const j = chosen === undefined ? k : chosen[k]!;
    const i = j + 1 === n ? 0 : j + 1;
    const a = ring[i];
    const b = ring[j];
    if (a === undefined || b === undefined) continue;
    // 点の緯度にかからない辺は、点を通らず、またぎもしない。向きの計算は重いので先に飛ばす。
    if ((a.lat > point.lat && b.lat > point.lat) || (a.lat < point.lat && b.lat < point.lat)) continue;
    const side = cross(a, b, point);
    if (side === 0 && onSegmentBox(point, a, b)) {
      return POINT_LOCATION.Boundary;
    }
    // 頂点の緯度は、片方だけに数える。両方に数えると、頂点を通る線で 2 回数えてしまう。座標がとても
    // 小さいと、割り算の式が崩れるので、符号で決める。
    const straddles = a.lat > point.lat !== b.lat > point.lat;
    const intersects =
      straddles &&
      (bySign || orientationNeedsExact(a, b, point)
        ? (b.lat > a.lat ? side < 0 : side > 0)
        : point.lon < ((b.lon - a.lon) * (point.lat - a.lat)) / (b.lat - a.lat) + a.lon);
    if (intersects) inside = !inside;
  }
  return inside ? POINT_LOCATION.Inside : POINT_LOCATION.Outside;
}

/**
 * 点が面の内側・外側・境のどれかを調べる。穴の中は外側、穴の縁は境。穴の中の飛び地は別の
 * 面なので、面ごとに調べる。
 */
export function pointInPolygon(point: WorldCoordinate, polygon: GeoPolygon): PointLocation {
  return locateInPolygon(point, polygon, false);
}

/**
 * {@link pointInPolygon} の、格子の整数で受ける形。向きの符号だけで決めるので、丸めが入らない。
 * 割り算の式は、大きい整数では、辺の近くの点を反対側とすることがある。
 *
 * `edgesFor` で見る辺を絞れる。答えは変わらない。
 */
export function pointInCells(point: WorldCoordinate, polygon: GeoPolygon, edgesFor?: EdgesFor): PointLocation {
  return locateInPolygon(point, polygon, true, edgesFor);
}

/** 点の上を通るか、点から東へ引いた線と交わりうる辺の番号。undefined なら全部を調べる。 */
type EdgesFor = (ring: GeoRing, point: WorldCoordinate) => readonly number[] | undefined;

function locateInPolygon(point: WorldCoordinate, polygon: GeoPolygon, bySign: boolean, edgesFor?: EdgesFor): PointLocation {
  const outer = polygon[0];
  if (outer === undefined) return POINT_LOCATION.Outside;

  const outerLoc = locateInRing(point, outer, bySign, edgesFor);
  if (outerLoc !== POINT_LOCATION.Inside) {
    return outerLoc;
  }
  // 穴の中なら外側、穴の縁なら境。
  for (let i = 1; i < polygon.length; i += 1) {
    const hole = polygon[i];
    if (hole === undefined) continue;
    const holeLoc = locateInRing(point, hole, bySign, edgesFor);
    if (holeLoc === POINT_LOCATION.Boundary) return POINT_LOCATION.Boundary;
    if (holeLoc === POINT_LOCATION.Inside) return POINT_LOCATION.Outside;
  }
  return POINT_LOCATION.Inside;
}

/**
 * 点が、面の集まりのどこにあるか。どれか 1 つの内側なら内側、そうでなくどれかの縁の上なら境、
 * どちらでもなければ外側。
 */
export function locatePointInMultiPolygon(point: WorldCoordinate, mp: GeoMultiPolygon): PointLocation {
  let sawBoundary = false;
  for (const polygon of mp) {
    const location = pointInPolygon(point, polygon);
    if (location === POINT_LOCATION.Inside) return POINT_LOCATION.Inside;
    if (location === POINT_LOCATION.Boundary) sawBoundary = true;
  }
  return sawBoundary ? POINT_LOCATION.Boundary : POINT_LOCATION.Outside;
}

export const SEGMENT_RELATION = {
  /** 共通の点が無い。 */
  Disjoint: 'disjoint',
  /** 途中で 1 点だけ交わる。 */
  Proper: 'proper',
  /** 端で触れるだけ。 */
  Endpoint: 'endpoint',
  /** 一直線に重なる。 */
  Collinear: 'collinear',
} as const;

export type SegmentRelation = (typeof SEGMENT_RELATION)[keyof typeof SEGMENT_RELATION];

export interface SegmentIntersection {
  readonly relation: SegmentRelation;
  /** 交わる点か、触れる点。ほかのときは無い。 */
  readonly point?: WorldCoordinate;
}

function onSegmentBox(p: WorldCoordinate, a: WorldCoordinate, b: WorldCoordinate): boolean {
  return (
    p.lon >= Math.min(a.lon, b.lon) &&
    p.lon <= Math.max(a.lon, b.lon) &&
    p.lat >= Math.min(a.lat, b.lat) &&
    p.lat <= Math.max(a.lat, b.lat)
  );
}

/** 倍精度の値を「整数 × 2^指数」に分ける（厳密。値は有限であること）。 */
const F64 = new Float64Array(1);
const U64 = new BigUint64Array(F64.buffer);
function decompose(value: number): { readonly mantissa: bigint; readonly exponent: number } {
  F64[0] = value;
  const bits = U64[0]!;
  const biased = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & 0xfffffffffffffn;
  // 正規化数は隠れた 1 ビットを足す。非正規化数は指数 1 と同じ位取り。
  const magnitude = biased === 0 ? fraction : fraction | (1n << 52n);
  const mantissa = bits >> 63n === 0n ? magnitude : -magnitude;
  return { mantissa, exponent: biased === 0 ? 1 : biased };
}

/** 倍精度の値を、位取りをそろえた整数にする。誤差は無い。 */
function scaleDyadic(values: readonly number[]): { readonly scaled: bigint[]; readonly minExponent: number } {
  const parts = values.map(decompose);
  // 0 は位取りに関係しない。
  let minExponent = Infinity;
  for (const part of parts) {
    if (part.mantissa !== 0n && part.exponent < minExponent) minExponent = part.exponent;
  }
  const scaled = parts.map((part) =>
    part.mantissa === 0n ? 0n : part.mantissa << BigInt(part.exponent - minExponent),
  );
  return { scaled, minExponent };
}

/**
 * 指数が 1 のときの位取り（2^-1074）。{@link decompose} の整数 × 2^(指数 - 1075) が、
 * 元の値になる。
 */
const EXPONENT_BIAS_BITS = 1075;
const GRID_PER_DEGREE = BigInt(QUANTIZE_SCALE);

/** 分数を、いちばん近い整数に丸める。ちょうど半分は +∞ の側（`Math.round` と同じ）。 */
function roundRatio(numerator: bigint, denominator: bigint): bigint {
  const doubled = 2n * numerator + denominator;
  const divisor = 2n * denominator;
  const truncated = doubled / divisor;
  // BigInt の割り算は 0 の側へ切り捨てるので、負のときは 1 つ下げる。
  return doubled < 0n && truncated * divisor !== doubled ? truncated - 1n : truncated;
}

/**
 * 交わる 2 本の線分の交点を、格子の上の点で返す。整数だけで計算するので、線分の順や向きを
 * 変えても結果は同じ。
 *
 * 交点は p1 + t (p2 - p1)、t = D1 / (D1 - D2)。D1 と D2 は、p1 と p2 が線 p3→p4 からどちら
 * 側にどれだけ離れているか。
 *
 * 浮動小数では計算しない。
 * - 座標の差の積で分母を作ると、ほぼ平行な 2 本で 0 になり、交点が無限大になる。
 * - `cross` の値の比を使うと、大きさに丸めがあるので、ほぼ平行な 2 本で 1 度以上ずれる。
 * - 比だけを正しく求めて倍精度で掛けても、線分の向きによって 1 目盛り違う点になる。
 *
 * 分母が 0 に丸められたとき「交わらない」とするのもいけない。本当は交わっているので、
 * 交差を見落とす。
 *
 * `undefined` を返すのは、D1 と D2 の符号が違っていないときだけ。
 */
function exactCrossingPoint(
  p1: WorldCoordinate,
  p2: WorldCoordinate,
  p3: WorldCoordinate,
  p4: WorldCoordinate,
): WorldCoordinate | undefined {
  const { scaled, minExponent } = scaleDyadic([p1.lon, p1.lat, p2.lon, p2.lat, p3.lon, p3.lat, p4.lon, p4.lat]);
  const [x1, y1, x2, y2, x3, y3, x4, y4] = scaled as [
    bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint,
  ];
  const ex = x4 - x3;
  const ey = y4 - y3;
  let side1 = ex * (y1 - y3) - ey * (x1 - x3);
  let side2 = ex * (y2 - y3) - ey * (x2 - x3);
  if (side1 < 0n) {
    side1 = -side1;
    side2 = -side2;
  }
  if (side1 <= 0n || side2 >= 0n) return undefined;
  // 交点 = (c1・|D2| + c2・|D1|) / (|D1| + |D2|)。
  const weight1 = -side2;
  const weight2 = side1;
  const total = weight1 + weight2;
  // 整数の 1 は 2^(minExponent - 1075) 度。格子は 1 度に QUANTIZE_SCALE 個。
  const shift = BigInt(minExponent - EXPONENT_BIAS_BITS);
  const onGrid = (c1: bigint, c2: bigint): number => {
    const numerator = (c1 * weight1 + c2 * weight2) * GRID_PER_DEGREE;
    const cell =
      shift >= 0n
        ? roundRatio(numerator << shift, total)
        : roundRatio(numerator, total << -shift);
    return Number(cell) / QUANTIZE_SCALE;
  };
  return createCoordinate(onGrid(x1, x2), onGrid(y1, y2));
}

/** 2 本の線分 [p1,p2] と [p3,p4] の関係と、交わる点を調べる。 */
export function segmentsIntersect(
  p1: WorldCoordinate,
  p2: WorldCoordinate,
  p3: WorldCoordinate,
  p4: WorldCoordinate,
): SegmentIntersection {
  const contact = segmentRelation(p1, p2, p3, p4);
  if (contact.relation !== SEGMENT_RELATION.Proper) return contact;
  const point = exactCrossingPoint(p1, p2, p3, p4);
  // 交点の厳密な符号の検算にも合わない場合は、交差としない。
  if (point === undefined) return { relation: SEGMENT_RELATION.Disjoint };
  return { relation: SEGMENT_RELATION.Proper, point };
}

/**
 * {@link segmentsIntersect} のうち、交点を求めない版。交点は度単位で求めるので、格子の整数の
 * 線分にはこちらを使う。
 */
export function segmentRelation(
  p1: WorldCoordinate,
  p2: WorldCoordinate,
  p3: WorldCoordinate,
  p4: WorldCoordinate,
): SegmentIntersection {
  const d1 = cross(p3, p4, p1);
  const d2 = cross(p3, p4, p2);
  const d3 = cross(p1, p2, p3);
  const d4 = cross(p1, p2, p4);

  // 交差: どちらの線分も、相手の線の両側にまたがる。
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return { relation: SEGMENT_RELATION.Proper };
  }

  // 一直線に並ぶ。
  if (d1 === 0 && d2 === 0 && d3 === 0 && d4 === 0) {
    const touching =
      onSegmentBox(p1, p3, p4) ||
      onSegmentBox(p2, p3, p4) ||
      onSegmentBox(p3, p1, p2) ||
      onSegmentBox(p4, p1, p2);
    if (!touching) return { relation: SEGMENT_RELATION.Disjoint };
    // 端で触れるだけか、重なっているかを分ける。
    const sharedOnly = collinearSharedEndpointOnly(p1, p2, p3, p4);
    if (sharedOnly !== undefined) {
      return { relation: SEGMENT_RELATION.Endpoint, point: sharedOnly };
    }
    return { relation: SEGMENT_RELATION.Collinear };
  }

  // 端が相手の線分の上にある。その端を返す。
  if (d1 === 0 && onSegmentBox(p1, p3, p4)) return { relation: SEGMENT_RELATION.Endpoint, point: p1 };
  if (d2 === 0 && onSegmentBox(p2, p3, p4)) return { relation: SEGMENT_RELATION.Endpoint, point: p2 };
  if (d3 === 0 && onSegmentBox(p3, p1, p2)) return { relation: SEGMENT_RELATION.Endpoint, point: p3 };
  if (d4 === 0 && onSegmentBox(p4, p1, p2)) return { relation: SEGMENT_RELATION.Endpoint, point: p4 };

  return { relation: SEGMENT_RELATION.Disjoint };
}

/** 一直線に並ぶ 2 本が、端の 1 点だけで触れるなら、その点。重なるか離れていれば undefined。 */
function collinearSharedEndpointOnly(
  p1: WorldCoordinate,
  p2: WorldCoordinate,
  p3: WorldCoordinate,
  p4: WorldCoordinate,
): WorldCoordinate | undefined {
  // 長いほうの軸で並べる。
  const horizontal = Math.abs(p2.lon - p1.lon) >= Math.abs(p2.lat - p1.lat);
  const key = (c: WorldCoordinate): number => (horizontal ? c.lon : c.lat);
  const aMin = Math.min(key(p1), key(p2));
  const aMax = Math.max(key(p1), key(p2));
  const bMin = Math.min(key(p3), key(p4));
  const bMax = Math.max(key(p3), key(p4));
  // 重なる範囲。
  const lo = Math.max(aMin, bMin);
  const hi = Math.min(aMax, bMax);
  if (lo > hi) return undefined; // disjoint
  if (lo < hi) return undefined; // genuine overlapping run
  // 1 点だけで触れている。その端を探す。
  for (const c of [p1, p2, p3, p4]) {
    if (key(c) === lo) return c;
  }
  return undefined;
}

/** 辺の番号と外接矩形。走査する軸と、もう片方の軸で持つ。 */
interface SweepEdge {
  readonly index: number;
  readonly min: number;
  readonly max: number;
  readonly sideMin: number;
  readonly sideMax: number;
}

/**
 * 輪の辺を、走査する軸の順に並べる。辺の重なりが少ないほうの軸を選ぶ。縦に長い境界を経度の順に
 * 走査すると、全部の辺の組を比べることになるため。
 */
function sortedRingEdges(ring: GeoRing): SweepEdge[] {
  const n = ring.length;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let lonSum = 0;
  let latSum = 0;
  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a === undefined || b === undefined) continue;
    minLon = Math.min(minLon, a.lon);
    maxLon = Math.max(maxLon, a.lon);
    minLat = Math.min(minLat, a.lat);
    maxLat = Math.max(maxLat, a.lat);
    lonSum += Math.abs(b.lon - a.lon);
    latSum += Math.abs(b.lat - a.lat);
  }
  const byLat = latSum * (maxLon - minLon) < lonSum * (maxLat - minLat);
  const edges: SweepEdge[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a === undefined || b === undefined) continue;
    const [p, q, r, s] = byLat ? [a.lat, b.lat, a.lon, b.lon] : [a.lon, b.lon, a.lat, b.lat];
    edges.push({ index: i, min: Math.min(p, q), max: Math.max(p, q), sideMin: Math.min(r, s), sideMax: Math.max(r, s) });
  }
  edges.sort((x, y) => x.min - y.min);
  return edges;
}

/**
 * 輪が自分と交わるか。隣の辺と頂点を共有するのは数えない。離れた辺どうしは、
 * 交差・接触・重なりのどれでも数える。
 *
 * 辺を 1 つの軸の順に並べ、範囲の重なる組だけを調べる。海岸線のような輪なら、ほぼ頂点の数に
 * 比例する時間で済む。
 *
 * 格子の上の輪は、ring-relation.ts と同じく格子の整数で比べる。`savedCoordinates` には、
 * 周回をそろえる前の座標を渡す。
 */
export function ringSelfIntersects(ring: GeoRing, savedCoordinates: GeoRing = ring): boolean {
  return scanSelfCrossings(ring, savedCoordinates, () => true);
}

/**
 * 輪の中で交わっている辺の組の数。編集で増えたかを比べるのに使う。もとから交わっている輪の編集を
 * 止めないため。
 */
export function ringSelfCrossingCount(ring: GeoRing, savedCoordinates: GeoRing = ring): number {
  let count = 0;
  scanSelfCrossings(ring, savedCoordinates, () => {
    count += 1;
    return false;
  });
  return count;
}

/**
 * 輪の全部の頂点が、一直線に並んでいるか。頂点が 3 つ未満でも、全部が同じ点でも真。
 *
 * 確定の検査では、自己交差より先に調べる。逆だと「交差しない形に」と案内してしまう。面積が
 * 0 かでは決めない。左右が同じ大きさの 8 の字も 0 になる。
 *
 * 全部の頂点が格子の上にあれば、格子の整数で比べる。倍精度の値では、格子の上で一直線の
 * 点もわずかにずれる（(0,0)(0.1,0.3)(0.3,0.9)）。格子の外の頂点があれば、丸めずに倍精度の値で
 * 比べる。
 */
export function ringIsCollinear(ring: GeoRing): boolean {
  if (ring.length < 3) return true;
  // `cross` は数の組にしか依らないので、目盛りの整数もそのまま渡せる。
  const points: GeoRing = ring.every(isOnQuantizeGrid)
    ? toCellCoordinates(ring)
    : ring;
  const a = points[0]!;
  // 最初に見つかる「a と違う点」を通る直線を基準にする。1 つも無ければ全部同じ点である。
  const b = points.find((p) => p.lon !== a.lon || p.lat !== a.lat);
  if (b === undefined) return true;
  return points.every((p) => cross(a, b, p) === 0);
}

/**
 * 輪が面積を囲めないか。面の追加と確定の検査の両方が使う。
 *
 * 格子の上かは、保存する座標（`savedCoordinates`）で決める。`measuredRing` は連続した
 * 経度なので、360 を足した丸めで格子から外れることがある。保存する座標が全部格子の上なら、
 * 丸めてから {@link ringIsCollinear} に渡す。
 */
export function ringHasNoArea(
  savedCoordinates: readonly WorldCoordinate[],
  measuredRing: GeoRing,
): boolean {
  const onGrid = savedCoordinates.every(isOnQuantizeGrid);
  return ringIsCollinear(onGrid ? quantizeRing(measuredRing) : measuredRing);
}

/** 交わる辺の組ごとに `found` を呼ぶ。真が返ったら、そこで止める。 */
function scanSelfCrossings(ring: GeoRing, savedCoordinates: GeoRing, found: () => boolean): boolean {
  const n = ring.length;
  if (n < 3) return false;
  // 格子の外の座標があれば、丸めずに比べる。丸めると、無かった接触ができる。
  const onGrid = savedCoordinates.every(isOnQuantizeGrid);
  const points = onGrid ? toCellCoordinates(ring) : ring;
  const edges = sortedRingEdges(points);
  const m = edges.length;
  for (let x = 0; x < m; x += 1) {
    const ea = edges[x];
    if (ea === undefined) continue;
    for (let y = x + 1; y < m; y += 1) {
      const eb = edges[y];
      if (eb === undefined) continue;
      // 並べてあるので、これより後の辺は重ならない。
      if (eb.min > ea.max) break;
      // もう片方の軸で離れている組を飛ばす。接するものは残す。
      if (eb.sideMin > ea.sideMax || eb.sideMax < ea.sideMin) continue;
      const i = ea.index < eb.index ? ea.index : eb.index;
      const j = ea.index < eb.index ? eb.index : ea.index;
      // 頂点を共有する、隣どうしの辺か。最後の辺と最初の辺も隣。
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      const a1 = points[i];
      const a2 = points[(i + 1) % n];
      const b1 = points[j];
      const b2 = points[(j + 1) % n];
      if (a1 === undefined || a2 === undefined || b1 === undefined || b2 === undefined) {
        continue;
      }
      // 整数座標で交点そのものは求めない。ring-relation.ts と同じ述語。
      const rel = (onGrid ? segmentRelation(a1, a2, b1, b2) : segmentsIntersect(a1, a2, b1, b2)).relation;
      if (adjacent) {
        // 隣どうしは、折り返して重なるときだけ数える。
        if (rel === SEGMENT_RELATION.Collinear && found()) return true;
        continue;
      }
      if (rel === SEGMENT_RELATION.Proper || rel === SEGMENT_RELATION.Collinear) {
        if (found()) return true;
        continue;
      }
      // 離れた辺が端で触れる。輪が同じ点を 2 回通っている。
      if (rel === SEGMENT_RELATION.Endpoint && found()) return true;
    }
  }
  return false;
}

/** 格子に丸めると長さが 0 になる辺があるか。 */
export function ringHasZeroLengthEdge(ring: GeoRing): boolean {
  return ringZeroLengthEdgeCount(ring) > 0;
}

/** 長さ 0 の辺の数。編集の前後を比べるのに使う。 */
export function ringZeroLengthEdgeCount(ring: GeoRing): number {
  const n = ring.length;
  if (n < 2) return 0;
  let count = 0;
  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a === undefined || b === undefined) continue;
    if (quantizedEqual(a, b)) count += 1;
  }
  return count;
}
