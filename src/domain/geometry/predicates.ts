// U06 geometric predicates — small, self-implemented pure functions (spec
// §実装方針「幾何述語の独立実装」). NOT delegated to polygon-clipping: these are
// the cheap, exact, boundary-explicit primitives the upper layers use for
// real-time edit-constraint checks (FR-25 / FR-32) and per-frame collision
// (FR-89 / 教訓5.38) where calling the boolean kernel would be wrong.
//
// Boundary conventions are fixed here and frozen by tests:
//   - pointInPolygon: a point exactly on an edge or vertex is reported via an
//     explicit `boundary` classification, so callers choose whether the boundary
//     counts as inside (FR-26「境界の接触は重なりに含めない」needs this distinction).
//   - segmentsIntersect: proper crossing, endpoint touch and collinear overlap
//     are returned as distinct cases (教訓5.38: 衝突検出と応答を分ける).
//
// Coordinates are plain continuous scalars; seam unwrap (U05) is applied
// upstream so these predicates operate on a single continuous coordinate system
// (单一真实源). All functions are pure.

import { orient2d } from 'robust-predicates';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { isOnQuantizeGrid, QUANTIZE_SCALE, quantizeRing, quantizedEqual, toCellCoordinates } from './quantize';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from './types';

// --- point-in-polygon -------------------------------------------------------

export const POINT_LOCATION = {
  Inside: 'inside',
  Outside: 'outside',
  Boundary: 'boundary',
} as const;

export type PointLocation = (typeof POINT_LOCATION)[keyof typeof POINT_LOCATION];

// B224: orient2d の展開の積は、座標が極小だと非正規化数まで小さくなって
// 符号が 0 へ潰れることがある。尺度が大きく混ざる入力では、差の丸めと
// 非正規化数の丸めが重なって符号が反転することもある（監査の反例:
// a=(2^-1021-2^-1074, 3*2^-54)、b=(2^-1021, 3*2^-54+2^-105)、c=(0, 2^-106)
// で本当の符号は負なのに orient2d は +2^-1074 を返す）。反転も潰れも、
// 返る値が非正規化数の桁まで小さいときに限る（座標は createCoordinate で
// 9e8 以下に限られ、相対誤差の分は orient2d の誤差境界が受け持つため、
// 残る絶対誤差は非正規化数の桁だけ）。そこで |返り値| が 2^-1000 以上なら
// そのまま使い、それ未満で極小の座標が混ざっていれば exactCrossingPoint と
// 同じ整数の分解で符号を求め直す。通常の座標の経路には判定の費用を足さない。
// 非ゼロの座標が全部 2^-350 以上なら、その格子は 2^-402 より細かくならず、
// 差の積は 2^-804 の倍数で、非正規化数の境界 2^-1022 に余裕がある。
// この境目は計算経路の選択で、「ほぼ一直線」の許容差ではない。
const MIN_FAST_ORIENTATION_COORDINATE = 2 ** -350;
function orientationNeedsExact(a: WorldCoordinate, b: WorldCoordinate, c: WorldCoordinate): boolean {
  const t = MIN_FAST_ORIENTATION_COORDINATE;
  return (a.lon !== 0 && Math.abs(a.lon) < t) || (a.lat !== 0 && Math.abs(a.lat) < t) ||
    (b.lon !== 0 && Math.abs(b.lon) < t) || (b.lat !== 0 && Math.abs(b.lat) < t) ||
    (c.lon !== 0 && Math.abs(c.lon) < t) || (c.lat !== 0 && Math.abs(c.lat) < t);
}

/**
 * 2D orientation of a→b→c: the SIGN of the determinant, using the
 * `orient2d` convention (opposite to (b - a) × (c - a)),
 * computed with `robust-predicates`' adaptive `orient2d`. The naive float
 * expression `(bx-ax)(cy-ay) - (by-ay)(cx-ax)` is NOT sign-exact: for a point
 * that lies on the line through a,b the residual can be a tiny non-zero float
 * (e.g. ~1e-18) AND its sign flips when a,b are swapped, which makes every
 * predicate built on it (boundary tests, `segmentsIntersect`, self-intersection,
 * hole containment) orientation-dependent and wrong on collinear grid points
 * (Codex反例: 点 (.2,.4) on (.1,.1)-(.3,.7)). Within the normal coordinate
 * range orient2d returns an exact, orientation-symmetric sign. B224: for very
 * small binary64 inputs the sign can collapse to 0 or flip, so a very small
 * result with a very small coordinate is recomputed with exact dyadic arithmetic (see
 * MIN_FAST_ORIENTATION_COORDINATE). Collinearity is then exactly zero regardless of vertex
 * order. A fixed epsilon would be coordinate-scale
 * dependent and is therefore deliberately NOT used (单一真实源: one robust sign
 * shared by every predicate below).
 *
 * Only the sign is contractually meaningful; callers compare against 0 / use the
 * returned magnitude solely as that sign. （大きさは丸めを含むので、比を取って交点の位置に
 * 使ってはいけない。交点は {@link exactCrossingPoint} が厳密に求める。）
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
  // orient2d の符号の向きに合わせる。行列式を number へ戻すと、非正規化数に
  // なって符号がまた消えるため、整数のまま符号だけを返す。
  const det = (ay - cy) * (bx - cx) - (ax - cx) * (by - cy);
  return det < 0n ? -1 : det > 0n ? 1 : 0;
}

/**
 * Classify a point against a single closed ring (the ray-casting / crossing-
 * number test). Returns `boundary` when the point lies on any edge, otherwise
 * `inside` / `outside` by odd/even crossing count. The ring is implicitly closed
 * (last vertex → first vertex edge included). A ring with fewer than 3 vertices
 * has no interior, so any on-edge point is `boundary` and everything else is
 * `outside`.
 *
 * `bySign` は、辺のどちら側かを割り算の式でなく向きの符号で決める（{@link pointInCells}）。`edgesFor` を渡すと、それが
 * 選んだ辺だけを見る。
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
    // 点の緯度に掛からない辺は、点を載せも、またぎもしない。向きの計算は重いので先に飛ばす（B490）。
    if ((a.lat > point.lat && b.lat > point.lat) || (a.lat < point.lat && b.lat < point.lat)) continue;
    const side = cross(a, b, point);
    if (side === 0 && onSegmentBox(point, a, b)) {
      return POINT_LOCATION.Boundary;
    }
    // Standard crossing test on the latitude axis; strict-below avoids double-
    // counting a vertex that the ray passes exactly through.
    // B224: 極小の座標では割り算の前の積も潰れるので、辺が点の緯度をまたぐ
    // ときだけ、上の符号そのもので決める（交点の経度 - 点の経度は
    // -D / (b.lat - a.lat) で、D は orient2d の行列式）。通常の座標の式と
    // その丸め（B163 の短い 2 周目の引きずり）は今までどおりにする。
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
 * Classify a point against a polygon (outer ring at index 0, holes at 1..),
 * honouring holes: a point inside the outer ring but inside a hole is `outside`;
 * a point on any ring (outer or hole) is `boundary`. This is the穴を考慮した内外
 * 判定 of acceptance criterion 3 — it backs FR-25's containment checks.
 *
 * Enclaves (a territory ring nested inside a hole) are represented as a *separate*
 * polygon piece in the multi-polygon model, so a single `GeoPolygon` here is one
 * outer + its direct holes; callers test each polygon piece in turn.
 */
export function pointInPolygon(point: WorldCoordinate, polygon: GeoPolygon): PointLocation {
  return locateInPolygon(point, polygon, false);
}

/**
 * {@link pointInPolygon} の、目盛りの整数（とその半分）で受ける形。辺のどちら側かも向きの符号で決めるので、答えに
 * 丸めが入らない。割り算の式は、桁の大きい目盛りの整数では辺の近くの点を反対側と読むことがある。
 *
 * 頂点の多いリングでは、`edgesFor` で見る辺を絞れる。答えは変わらない。
 */
export function pointInCells(point: WorldCoordinate, polygon: GeoPolygon, edgesFor?: EdgesFor): PointLocation {
  return locateInPolygon(point, polygon, true, edgesFor);
}

/** 点の上を通るか、点から東への半直線と交わりうる辺の番号（始点の頂点の番号）の全部。undefined なら全部の辺を見る。 */
type EdgesFor = (ring: GeoRing, point: WorldCoordinate) => readonly number[] | undefined;

function locateInPolygon(point: WorldCoordinate, polygon: GeoPolygon, bySign: boolean, edgesFor?: EdgesFor): PointLocation {
  const outer = polygon[0];
  if (outer === undefined) return POINT_LOCATION.Outside;

  const outerLoc = locateInRing(point, outer, bySign, edgesFor);
  if (outerLoc !== POINT_LOCATION.Inside) {
    // On the outer boundary => boundary; outside the outer ring => outside.
    return outerLoc;
  }
  // Inside the outer ring: a hole flips it back to outside, a hole edge is boundary.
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
 * 点を、多角形の集まりの全体に対して分類する。どれか 1 つの多角形の内側なら内側、内側が無くてどれかの縁の上なら縁、
 * どちらも無ければ外。「内側か」は `=== Inside`、「完全に外か（縁にも乗らない）」は `=== Outside` で聞く。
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

/** Convenience boolean: strictly interior (not on boundary). */
export function isPointStrictlyInside(point: WorldCoordinate, polygon: GeoPolygon): boolean {
  return pointInPolygon(point, polygon) === POINT_LOCATION.Inside;
}

// --- segment intersection ---------------------------------------------------

export const SEGMENT_RELATION = {
  /** No common point at all. */
  Disjoint: 'disjoint',
  /** Interiors cross at a single point (a proper crossing). */
  Proper: 'proper',
  /** They meet only at a shared endpoint (touch, no interior crossing). */
  Endpoint: 'endpoint',
  /** Collinear and sharing more than a point (overlapping run). */
  Collinear: 'collinear',
} as const;

export type SegmentRelation = (typeof SEGMENT_RELATION)[keyof typeof SEGMENT_RELATION];

export interface SegmentIntersection {
  readonly relation: SegmentRelation;
  /**
   * The single intersection point for a `proper` crossing, or the touch point
   * for an `endpoint` contact. Absent for `disjoint` and `collinear` (a
   * collinear overlap is a run, not a single point — 教訓5.18: absence is
   * explicit, not a falsy sentinel).
   */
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

/** Align the finite binary64 values to a common integer place value, exactly. */
function scaleDyadic(values: readonly number[]): { readonly scaled: bigint[]; readonly minExponent: number } {
  const parts = values.map(decompose);
  // Zero does not constrain the place value.
  let minExponent = Infinity;
  for (const part of parts) {
    if (part.mantissa !== 0n && part.exponent < minExponent) minExponent = part.exponent;
  }
  const scaled = parts.map((part) =>
    part.mantissa === 0n ? 0n : part.mantissa << BigInt(part.exponent - minExponent),
  );
  return { scaled, minExponent };
}

/** 倍精度の指数欄 1 の位取り（2^-1074）。{@link decompose} の整数 × 2^(指数 - 1075) が値になる。 */
const EXPONENT_BIAS_BITS = 1075;
const GRID_PER_DEGREE = BigInt(QUANTIZE_SCALE);

/** 分数 numerator / denominator（denominator > 0）を、いちばん近い整数へ丸める（半分は +∞ 側。`Math.round` と同じ向き）。 */
function roundRatio(numerator: bigint, denominator: bigint): bigint {
  const doubled = 2n * numerator + denominator;
  const divisor = 2n * denominator;
  const truncated = doubled / divisor;
  // BigInt の割り算は 0 の側へ切り捨てる。負で割り切れないときは 1 つ下げて床にする。
  return doubled < 0n && truncated * divisor !== doubled ? truncated - 1n : truncated;
}

/**
 * 交わっている（Proper）2 本の線分の交点を、量子化の格子の上の点として返す。入力の倍精度の値を
 * そのまま整数に直し、交点も格子への丸めも整数だけで厳密に求める。だから引数の順（2 本の入れ替え、
 * 向きの反転）で結果が変わらない。
 *
 * 交点は p1 + t (p2 - p1)、t = D1 / (D1 - D2)。D1・D2 は p1・p2 が線 p3→p4 のどちら側にどれだけ
 * 離れているか（外積）で、交わっていれば符号が互い違いになり、分母は 0 にならない。
 *
 * 浮動小数の式を使わない理由（どれも実際に踏んだ）:
 *   - 座標の差の積で分母 (p1-p2)×(p3-p4) を作る素朴な式は、ほぼ平行に交わる 2 本で分母が 0 に
 *     丸まる。交点が無限大になり、量子化が RangeError を投げた（頂点を引いて辺に沿って滑る
 *     2 周目で起きた）。
 *   - `cross`（orient2d）の値の比 d1 / (d1 - d2) は例外にはならないが、orient2d は符号だけが
 *     厳密で大きさは丸めを含むので、ほぼ平行な 2 本では交点が線に沿って 1 度以上ずれ、引数の
 *     順でも変わる。
 *   - 比だけを厳密に求めて倍精度で p1 + t (p2 - p1) を計算すると、格子の境目の近くで、線分の
 *     向きによって格子 1 つぶん違う点になる。
 * 分母が 0 に丸まったとき「交わらない」に倒す案も採らない: 向きの符号は厳密なので本当に
 * 交わっており、関係だけを読む呼び出し元（自分の輪の交わり・重なり・輪の入れ子）が交差を
 * 見落とす。
 *
 * `undefined` を返すのは、整数で求めた D1・D2 の符号が互い違いでないときだけ。B224 では
 * cross の極小入力も整数の符号で比べるようにした。この確認は交点の計算にも残す。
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
  // 交点の座標（揃えた位取りの整数の単位）= (c1・|D2| + c2・|D1|) / (|D1| + |D2|)。
  const weight1 = -side2;
  const weight2 = side1;
  const total = weight1 + weight2;
  // 整数 1 つは 2^(minExponent - 1075) 度。格子は 1 度に QUANTIZE_SCALE 個。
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

/**
 * Classify the intersection of two segments [p1,p2] and [p3,p4], distinguishing
 * a proper crossing, an endpoint-only touch, a collinear overlap, and disjoint
 * (acceptance criterion 3 / 教訓5.38). This lets upper-layer collision response
 * treat an existing edge contact (t=0) differently from a new crossing, and lets
 * FR-26 keep boundary contact out of "overlap".
 */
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
 * {@link segmentsIntersect} の、交点を求めない形。Proper のとき `point` は無い。交点は度の座標として作るので、目盛りの
 * 整数の線分（{@link pointInCells} と同じ座標）はこちらで比べる。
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

  // Proper crossing: each segment straddles the other's supporting line.
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return { relation: SEGMENT_RELATION.Proper };
  }

  // Collinear cases: all four cross products zero AND the bounding boxes overlap
  // on the shared line beyond a single point.
  if (d1 === 0 && d2 === 0 && d3 === 0 && d4 === 0) {
    const touching =
      onSegmentBox(p1, p3, p4) ||
      onSegmentBox(p2, p3, p4) ||
      onSegmentBox(p3, p1, p2) ||
      onSegmentBox(p4, p1, p2);
    if (!touching) return { relation: SEGMENT_RELATION.Disjoint };
    // Distinguish a shared-endpoint-only collinear touch from a real overlap.
    const sharedOnly = collinearSharedEndpointOnly(p1, p2, p3, p4);
    if (sharedOnly !== undefined) {
      return { relation: SEGMENT_RELATION.Endpoint, point: sharedOnly };
    }
    return { relation: SEGMENT_RELATION.Collinear };
  }

  // Non-proper but a zero cross product means an endpoint lies on the other
  // segment (a touch). Report the touching endpoint.
  if (d1 === 0 && onSegmentBox(p1, p3, p4)) return { relation: SEGMENT_RELATION.Endpoint, point: p1 };
  if (d2 === 0 && onSegmentBox(p2, p3, p4)) return { relation: SEGMENT_RELATION.Endpoint, point: p2 };
  if (d3 === 0 && onSegmentBox(p3, p1, p2)) return { relation: SEGMENT_RELATION.Endpoint, point: p3 };
  if (d4 === 0 && onSegmentBox(p4, p1, p2)) return { relation: SEGMENT_RELATION.Endpoint, point: p4 };

  return { relation: SEGMENT_RELATION.Disjoint };
}

/**
 * For two collinear segments, return the single shared point iff they touch at
 * exactly one common endpoint and do not otherwise overlap; otherwise undefined
 * (they overlap along a run, or are disjoint). Used to keep "two edges that meet
 * end-to-end" classified as an endpoint touch, not a collinear overlap.
 */
function collinearSharedEndpointOnly(
  p1: WorldCoordinate,
  p2: WorldCoordinate,
  p3: WorldCoordinate,
  p4: WorldCoordinate,
): WorldCoordinate | undefined {
  // Project onto the dominant axis to order the four points along the line.
  const horizontal = Math.abs(p2.lon - p1.lon) >= Math.abs(p2.lat - p1.lat);
  const key = (c: WorldCoordinate): number => (horizontal ? c.lon : c.lat);
  const aMin = Math.min(key(p1), key(p2));
  const aMax = Math.max(key(p1), key(p2));
  const bMin = Math.min(key(p3), key(p4));
  const bMax = Math.max(key(p3), key(p4));
  // Overlap interval on the shared line.
  const lo = Math.max(aMin, bMin);
  const hi = Math.min(aMax, bMax);
  if (lo > hi) return undefined; // disjoint
  if (lo < hi) return undefined; // genuine overlapping run
  // lo === hi: they meet at exactly one point. Identify it among the endpoints.
  for (const c of [p1, p2, p3, p4]) {
    if (key(c) === lo) return c;
  }
  return undefined;
}

// --- self-intersection ------------------------------------------------------

/** An edge record for the sort-and-sweep pruning (index + its AABB, on the sweep axis and across it). */
interface SweepEdge {
  readonly index: number;
  readonly min: number;
  readonly max: number;
  readonly sideMin: number;
  readonly sideMax: number;
}

/**
 * Build the ring's defined edges with their AABBs, sorted along the sweep axis. 掃く向きは、辺の重なりの少ないほうの軸
 * （辺の長さの和 ÷ 全体の幅が小さいほう）。縦にまっすぐな長い境は、経度で掃くと全部の辺の組が重なる。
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
 * True iff the ring's edges cross one another (a non-simple polygon).
 * Adjacent edges share an endpoint by construction; that shared endpoint is NOT
 * counted as a self-intersection. A proper crossing between non-adjacent edges,
 * or a collinear overlap between non-adjacent edges, IS a self-intersection.
 *
 * ENUMERATION (Codex perf MED「O(n²) — 10万頂点で固まる」根治): the candidate edge
 * pairs are pruned by a SORT-AND-SWEEP over the edges' intervals on one axis (lon or
 * lat, whichever the edges overlap less on) — sort once, then for each edge test only
 * the later edges whose interval still overlaps (plus an AABB reject on the other axis). Real (coastline-shaped) rings
 * have short, spatially spread edges, so the pair count drops from n²/2 to
 * near-linear; a pathological ring (every edge spanning the full range) can
 * still degrade to O(n²) — exactness always wins over speed (R2). This is an
 * INTERNAL transient sort, not a spatial index: the U06 spec's「やらないこと」
 * (RBush による候補絞り込みは上位の責務) prohibits cross-shape candidate
 * narrowing, not an implementation detail inside one exact predicate. The exact
 * decision per pair is independent of the enumeration order. B643: on-grid rings use the same
 * cell-coordinate relation as ring-relation.ts; off-grid rings (hand-edited files) retain
 * the binary64 predicate. savedCoordinates may be supplied before seam alignment.
 *
 * Adjacent pairs are never lost to pruning: they share a vertex, so their lon
 * intervals always overlap and the lat reject (strict inequalities) cannot drop
 * a touching pair.
 */
export function ringSelfIntersects(ring: GeoRing, savedCoordinates: GeoRing = ring): boolean {
  return scanSelfCrossings(ring, savedCoordinates, () => true);
}

/**
 * 輪の中で交わっている辺の組の数（{@link ringSelfIntersects} が真と読む組を全部数える。判定は同じ 1 本）。
 * 「この編集で交差が増えたか」を比べるのに使う（もとから交差している輪の編集を止めない）。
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
 * その環の頂点が **全部 1 本の直線の上に並んでいる** か。頂点が 3 個未満の環と、全部が同じ点の環も真。
 *
 * 一直線に並んだ点は面積を囲めない。ところが {@link ringSelfIntersects} はこれを「交差している」と
 * 答えるので、確定の関門は一直線を**先に**見分ける（順番が逆だと「交差しない形状にしてください」と
 * 案内されて、何を直せばよいのか分からない）。
 *
 * 面積が 0 という条件では足りない: 対称な蝶結び（0,0）(2,2)(2,0)(0,2) は符号つき面積が
 * ちょうど 0 になるが、これは正真正銘の自己交差であって「一直線」ではない。だから
 * **共線性そのもの**を {@link cross} の符号で見る（厳密で、しきい値を持たない。技術方針 R2）。
 *
 * どの数で比べるかは、環の点が保存の目盛りの上にあるかで決まる。
 *   - 全部の点が目盛りの上にある環は、**目盛りの整数**で比べる。座標は目盛りの倍数を倍精度の数で
 *     持つので、目盛りの上で一直線の点も、倍精度の値としてはわずかに外れる（(0,0)(0.1,0.3)(0.3,0.9)）。
 *   - 目盛りの外の点（手で書き換えたファイルなどの頂点）を含む環は、保存される値そのものである倍精度の値で比べる。
 *     目盛りへ丸めて一直線とは言わない。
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
 * 輪が面積を囲めない形（全部の点が一直線）か。**座標の整え方の決まりはこの 1 本**で、
 * 面の追加と確定の関門の両方がここを通る（開発ガイド §5.44。写しを作らない）。
 *
 * 目盛りの上かどうかは **保存の座標**（`savedCoordinates`。面の追加では吸着先の座標）で決める。
 * 測る座標（`measuredRing`）は連続の経度で、±360 の足し算の丸めで目盛りから外れることがあるため、
 * 保存の座標が全部目盛りの上なら測る座標を目盛りへ寄せてから {@link ringIsCollinear} に渡す。
 * 目盛りの外の点（手で書き換えたファイルなどの頂点）を含む輪は、保存される値そのものである測る座標をそのまま渡し、
 * 目盛りへ丸めて一直線とは言わない。
 */
export function ringHasNoArea(
  savedCoordinates: readonly WorldCoordinate[],
  measuredRing: GeoRing,
): boolean {
  const onGrid = savedCoordinates.every(isOnQuantizeGrid);
  return ringIsCollinear(onGrid ? quantizeRing(measuredRing) : measuredRing);
}

/** 交わる辺の組ごとに `found` を呼ぶ。`found` が真を返したらそこで止めて真を返す。 */
function scanSelfCrossings(ring: GeoRing, savedCoordinates: GeoRing, found: () => boolean): boolean {
  const n = ring.length;
  if (n < 3) return false;
  // B643: 格子の上の座標はリング間の関係と同じ整数で比べる。周をそろえる前の
  // 保存座標が格子外なら、頂点の位置を丸めて新しい接触を作らない。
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
      // Sweep cut: sorted along the axis, so once an edge starts past ea's far end
      // no later edge can overlap ea on it.
      if (eb.min > ea.max) break;
      // AABB reject on the other axis (strict: touching boxes are kept, so shared-vertex
      // pairs always reach the exact predicate).
      if (eb.sideMin > ea.sideMax || eb.sideMax < ea.sideMin) continue;
      const i = ea.index < eb.index ? ea.index : eb.index;
      const j = ea.index < eb.index ? eb.index : ea.index;
      // Edges that share a vertex: the consecutive pair and the wrap-around pair
      // joining the last edge to the first.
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
        // Adjacent edges legitimately meet at the shared vertex (endpoint). Only
        // a collinear overlap (edges fold back on each other) is a defect.
        if (rel === SEGMENT_RELATION.Collinear && found()) return true;
        continue;
      }
      if (rel === SEGMENT_RELATION.Proper || rel === SEGMENT_RELATION.Collinear) {
        if (found()) return true;
        continue;
      }
      // Non-adjacent edges touching at an endpoint also breaks simplicity
      // (a pinch point where the ring revisits a vertex).
      if (rel === SEGMENT_RELATION.Endpoint && found()) return true;
    }
  }
  return false;
}

// --- zero-length edge -------------------------------------------------------

/**
 * True iff the ring (treated as implicitly closed) contains an edge whose two
 * endpoints coincide *after quantization* — a zero-length edge (FR-32 / 教訓R2).
 * Uses the SAME quantization grid as the boolean-op front half (单一真实源),
 * so "what the op snaps away" and "what this predicate flags" agree exactly.
 */
export function ringHasZeroLengthEdge(ring: GeoRing): boolean {
  return ringZeroLengthEdgeCount(ring) > 0;
}

/** 長さ 0 の辺の数（{@link ringHasZeroLengthEdge} と同じ判定。前後を比べるのに使う）。 */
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
