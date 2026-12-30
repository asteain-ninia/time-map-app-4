// 世界を一周する輪が関わる土地の、重なり・引き算・見比べ（技術方針 §6.27）。
//
// 直轄領を作る・削る・土地を返す処理と、重なりの解決・結合が使う。確かめることは、普通の輪だけの計算
// （`promotion/subtract-across-seam.ts`）と同じで、引けたこと（面 = 残り + 共通部分）と、組み立てて読み直した土地が計算の
// 結果と同じことを見る。集合演算は `./world-area-ops` に任せる。
//
// 純粋（I/O・時計・乱数なし）。

import { coordinatesEqual, createCoordinate, type WorldCoordinate } from '../coordinate';
import { finishProcessSteps } from '../finish-steps';
import { gridInteriorParameter } from '../geo/grid-edge';
import { anchorLonToRef, commonLonFrame, LONGITUDE_PERIOD } from '../geo/seam';
import { BOOLEAN_OP, difference, intersection, isOk, settledDifference, settledIntersection } from '../geometry/boolean-ops';
import { toCell } from '../geometry/quantize';
import { EMPTY_MULTI_POLYGON, type GeoMultiPolygon } from '../geometry/types';
import { ringHasOneCellWidth } from '../knife/closed-split-width';
import { areasMatchWithinRounding, isRoundingSliver, netLonLatArea } from '../promotion/subtract-across-seam';
import type { Shape } from '../ring';
import { createVertexStore, type Vertex } from '../vertex';
import { vertexCoordKey } from '../vertex-weld';
import { nearWindows } from './near-windows';
import { isPole } from './pole-corner';
import { resolveWorldArea } from './recorded-shape';
import { combineWorldAreasSteps, normalizedWorldAreaSteps } from './world-area-ops';
import {
  developedRing,
  hasRepeatedPoint,
  isReadableRing,
  operandArea,
  ordinaryRing,
  WORLD_RING_KIND,
  worldAreaDeg2,
  worldAreaLatRange,
  type WorldArea,
  type WorldRing,
} from './world-ring';

const ringsOf = (area: WorldArea) => area.flatMap(({ outer, holes }) => [outer, ...holes]);

/**
 * 計算に使ってよい面か。読めない輪を持つ面は使わない。極に触れる角は、記録がそろっている（`editing/align-pole-corners.ts`）
 * ので、地図に描く形と計算で読む形が同じになる。
 */
export function isCalculable(area: WorldArea): boolean {
  let known = calculable.get(area);
  if (known === undefined) {
    known = ringsOf(area).every(isReadableRing);
    calculable.set(area, known);
  }
  return known;
}
/** 1 つの面を多くの相手と比べるので、面ごとに覚える。 */
const calculable = new WeakMap<WorldArea, boolean>();

/** 片の幅が 1 目盛り以上あるか。一周する外周を持つ片は、幅を調べずにあるとする。 */
const pieceHasOneCellWidth = ({ outer }: WorldArea[number]): boolean =>
  outer.kind === WORLD_RING_KIND.Circling || ringHasOneCellWidth(developedRing(outer));

/** 幅が 1 目盛り以上ある片があるか。 */
export const hasOneCellWidth = (area: WorldArea): boolean => area.some(pieceHasOneCellWidth);

/**
 * 平らな多角形の面を、計算用の面に変換する。同じ多角形には同じ面を返すため、面ごとのキャッシュが次の計算でも
 * 使える。
 */
export function worldAreaOfPlanar(shape: GeoMultiPolygon): WorldArea {
  let area = planarAreas.get(shape);
  if (area === undefined) {
    area = shape.map(([outer, ...holes]) => ({ outer: ordinaryRing(outer!), holes: holes.map(ordinaryRing) }));
    planarAreas.set(shape, area);
  }
  return area;
}
const planarAreas = new WeakMap<GeoMultiPolygon, WorldArea>();

/** 普通の輪の両端をつなぎ、一周の輪郭になり、元の土地と過不足なく一致する場合だけ返す。 */
export function* joinedWorldAreaSteps(shape: GeoMultiPolygon): Generator<void, WorldArea | undefined, void> {
  // 角を削った後は、同じ位置に頂点がなくても東西の辺の途中が重なることがある。
  if (!commonLonFrame([shape]).wraps) return undefined;
  const original = worldAreaOfPlanar(shape);
  const joined = yield* normalizedWorldAreaSteps(original);
  if (!joined.ok || !joined.area.some(({ outer }) => outer.kind === WORLD_RING_KIND.Circling)) return undefined;
  if (joined.area.some(({ outer, holes }) =>
    hasRepeatedPoint({ outer, holes: holes.filter((hole) => hole.kind === WORLD_RING_KIND.Circling) }))) return undefined;
  return sameWorldLand(original, joined.area) ? joined.area : undefined;
}

export function joinedWorldArea(shape: GeoMultiPolygon): WorldArea | undefined {
  return finishProcessSteps(joinedWorldAreaSteps(shape));
}

/** 面の輪の長さの合計（地図の平面の度）。 */
export function worldPerimeter(area: WorldArea): number {
  let total = 0;
  for (const ring of ringsOf(area).map((r) => developedRing(r))) {
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length]!;
      total += Math.hypot(q.lon - p.lon, q.lat - p.lat);
    });
  }
  return total;
}

/** 世界の 1 周分。 */
const ONE_WORLD: GeoMultiPolygon = [[[
  createCoordinate(-180, -90), createCoordinate(180, -90), createCoordinate(180, 90), createCoordinate(-180, 90),
]]];

/** 面ごとの、1 周分の展開の控え。1 つの面を多くの相手と比べる。 */
const oneWorldOperands = new WeakMap<WorldArea, GeoMultiPolygon>();
function oneWorldOperand(area: WorldArea): GeoMultiPolygon {
  let operand = oneWorldOperands.get(area);
  if (operand === undefined) {
    operand = operandArea(area, -LONGITUDE_PERIOD / 2, LONGITUDE_PERIOD / 2);
    oneWorldOperands.set(area, operand);
  }
  return operand;
}

/**
 * 計算に使える 2 つの土地の共通部分を、西経 180 度から東経 180 度までの平らな多角形で返す。計算できなければ undefined。
 *
 * 集合演算の時間は頂点の数で決まるので、相手に届かない頂点を省いて渡す（{@link nearWindows}）。断られたら、省かない形で
 * 計算する。目盛りの整数で組み直す計算（`settledIntersection`）は、原点を面の範囲と最初の角から決めるので、省いた形では
 * 答えが変わりうる。
 *
 * 重なりの検出・削る前の確かめ・引いた後の検算が同じ 2 つの土地で計算するので、組ごとに覚える（B819）。面は書き替えない
 * 値で、控えは 2 つの面のどちらかが使われなくなれば一緒に捨てる。
 */
function commonInOneWorld(a: WorldArea, b: WorldArea): GeoMultiPolygon | undefined {
  let byOther = commons.get(a);
  if (byOther === undefined) commons.set(a, (byOther = new WeakMap()));
  if (!byOther.has(b)) byOther.set(b, computeCommonInOneWorld(a, b));
  return byOther.get(b);
}
const commons = new WeakMap<WorldArea, WeakMap<WorldArea, GeoMultiPolygon | undefined>>();

function computeCommonInOneWorld(a: WorldArea, b: WorldArea): GeoMultiPolygon | undefined {
  const [whole, other] = [oneWorldOperand(a), oneWorldOperand(b)];
  const near = intersection(nearWindows(whole, other), nearWindows(other, whole));
  const common = isOk(near) ? near : settledIntersection(whole, other);
  const once = isOk(common) ? settledIntersection(common.result, ONE_WORLD) : common;
  return isOk(once) ? once.result : undefined;
}

/**
 * 計算に使える 2 つの土地の、共通部分の面積（地図の平面上の度の 2 乗）。計算できなければ undefined。土地の計算の
 * 検算に使うため、丸めだけの細い片も数える。輪としてたどらないため、輪に書けない細い片が混ざっても計算できる。
 */
export function worldCommonDeg2(a: WorldArea, b: WorldArea): number | undefined {
  const common = commonInOneWorld(a, b);
  return common === undefined ? undefined : netLonLatArea(common);
}

/**
 * 計算に使える土地の面積（地図の平面上の度の 2 乗）。重なった片と、1 周ずれて重なる箇所は 1 度だけ数える。計算に
 * 使えないか、計算できなければ undefined。
 */
export function worldLandDeg2(area: WorldArea): number | undefined {
  if (!isCalculable(area)) return undefined;
  const once = settledIntersection(oneWorldOperand(area), ONE_WORLD);
  return isOk(once) ? netLonLatArea(once.result) : undefined;
}

/**
 * 集合演算に 1 度通した面（重なった片と、1 周ずれて重なる所を 1 度だけ数えたもの）の広さ。計算できなければ undefined。
 *
 * 引いた結果は集合演算の答えなので、もう重なりを持たず、もう 1 度通しても同じ土地になる。輪の広さをそのまま数えて覚える。
 * 1 つの面から多くの相手を順に引くとき（重なりの解決）、引くたびに面の全部を集合演算へ通し直さずに済む。
 */
const unitedDeg2 = new WeakMap<WorldArea, number | undefined>();
function* unitedDeg2Steps(area: WorldArea): Generator<void, number | undefined, void> {
  if (!unitedDeg2.has(area)) {
    const whole = yield* normalizedWorldAreaSteps(area);
    unitedDeg2.set(area, whole.ok ? worldAreaDeg2(whole.area) : undefined);
  }
  return unitedDeg2.get(area);
}
/** `from` が集合演算の答えなら、同じ土地を書いた `to` もそう読む。 */
function carryUnited(from: WorldArea, to: WorldArea): void {
  const deg2 = unitedDeg2.get(from);
  if (deg2 !== undefined && !unitedDeg2.has(to)) unitedDeg2.set(to, deg2);
}

export type WorldSubtraction =
  | { readonly kind: 'ok'; readonly area: WorldArea }
  | { readonly kind: 'empty' }
  | { readonly kind: 'rejected' };

/**
 * `subject` から `clip` を引く。`clip` の片どうしは、重なっていても接していてもよい。引けたことは、面 = 残り + 共通部分 で確かめる。残りが座標の丸めだけでできる細い片のときは、残りなしと
 * する（目盛りの上で潰れて輪にならないか、幅が 1 目盛りに満たない）。
 */
export const subtractWorldLand = (subject: WorldArea, clip: WorldArea): WorldSubtraction =>
  finishProcessSteps(subtractWorldLandSteps(subject, clip));

/** {@link subtractWorldLand} を、集合演算 1 回ごとと、その前後の組み立てごとに区切って進める。 */
export function* subtractWorldLandSteps(subject: WorldArea, clip: WorldArea): Generator<void, WorldSubtraction, void> {
  if (!isCalculable(subject) || !isCalculable(clip)) return { kind: 'rejected' };
  const whole = yield* unitedDeg2Steps(subject);
  yield;
  const rest = yield* combineWorldAreasSteps(BOOLEAN_OP.Difference, subject, clip);
  yield;
  const common = worldCommonDeg2(subject, clip);
  if (whole === undefined || common === undefined) return { kind: 'rejected' };
  if (!rest.ok) return { kind: worldLandWithinRoundingOf(subject, clip) ? 'empty' : 'rejected' };
  const margin = worldPerimeter(subject) + worldPerimeter(clip);
  const left = worldAreaDeg2(rest.area);
  if (!areasMatchWithinRounding(whole, left + common, margin)) return { kind: 'rejected' };
  unitedDeg2.set(rest.area, left);
  if (rest.area.length === 0) return { kind: 'empty' };
  // 普通の面の引き算（`subtractAcrossSeam`）と同じ決まり（B921）。
  return !hasOneCellWidth(rest.area) && subject.every(pieceHasOneCellWidth) ? { kind: 'empty' } : { kind: 'ok', area: rest.area };
}

/** 面ごとの緯度の範囲の控え。1 つの面を、多くの相手と比べる。 */
const latRanges = new WeakMap<WorldArea, NonNullable<ReturnType<typeof worldAreaLatRange>>>();
/** 緯度の範囲（{@link worldAreaLatRange}）。読めない輪があれば undefined。 */
function latRangeOf(area: WorldArea): ReturnType<typeof worldAreaLatRange> {
  const range = latRanges.get(area) ?? worldAreaLatRange(area);
  if (range !== undefined) latRanges.set(area, range);
  return range;
}

/**
 * 2 つの土地の重なりを、西経 180 度から東経 180 度までの平らな多角形で返す。座標の丸めだけでできる細い片は除く。
 * 計算に使えない面（{@link isCalculable}）があるか、計算できなければ undefined。緯度の範囲が離れている相手とは重ならないので、
 * 計算しない（頂点の多い面と多くの相手を比べるときの時間にも効く）。
 */
export function worldOverlap(a: WorldArea, b: WorldArea): GeoMultiPolygon | undefined {
  const [latsA, latsB] = [latRangeOf(a), latRangeOf(b)];
  if (latsA === undefined || latsB === undefined) return undefined;
  if (latsA.north <= latsB.south || latsB.north <= latsA.south) return EMPTY_MULTI_POLYGON;
  if (!isCalculable(a) || !isCalculable(b)) return undefined;
  return commonInOneWorld(a, b)?.filter((polygon) => !isRoundingSliver(polygon));
}

/** 2 つの土地の重なりの広さ（地図の平面の上の度の 2 乗）。計算できなければ undefined。 */
export function worldOverlapDeg2(a: WorldArea, b: WorldArea): number | undefined {
  const overlap = worldOverlap(a, b);
  return overlap === undefined ? undefined : netLonLatArea(overlap);
}

/**
 * `subject` の土地が、座標の丸めでできる細い片を除いて `clip` の中にあるか。計算できなければ偽。
 *
 * 輪にはたどり直さず、展開した多角形の差を 1 周分だけ見る。残るのが丸めの片だけのとき、片は目盛りの上で潰れて輪に
 * ならず、差が断られるので、断られたら組み直す計算（`settledDifference`）で引く。
 */
export function worldLandWithinRoundingOf(subject: WorldArea, clip: WorldArea): boolean {
  if (![...ringsOf(subject), ...ringsOf(clip)].every(isReadableRing)) return false;
  const [west, east] = [-LONGITUDE_PERIOD, LONGITUDE_PERIOD];
  const [a, b] = [operandArea(subject, west, east), operandArea(clip, west, east)];
  const direct = difference(a, b);
  const rest = isOk(direct) ? direct : settledDifference(a, b);
  if (!isOk(rest)) return false;
  const once = settledIntersection(rest.result, ONE_WORLD);
  return (
    isOk(once) &&
    areasMatchWithinRounding(netLonLatArea(once.result), 0, worldPerimeter(subject) + worldPerimeter(clip)) &&
    once.result.every(isRoundingSliver)
  );
}

export const sameWorldLand = (a: WorldArea, b: WorldArea): boolean =>
  worldLandWithinRoundingOf(a, b) && worldLandWithinRoundingOf(b, a);

/** 種類と極の側を含め、度の座標の巡回順が厳密に等しい輪か。始点が複数回出るときは、最初の対応だけ試し、
 * 一致を証明できなければ従来の検算に任せる。丸め・経度の折り畳み・逆順への置き換えはしない。
 */
function sameRingExactly(a: WorldRing, b: WorldRing): boolean {
  if (a.kind !== b.kind || a.points.length !== b.points.length) return false;
  if (a.kind === WORLD_RING_KIND.Circling &&
      (b.kind !== WORLD_RING_KIND.Circling || a.poleSide !== b.poleSide)) return false;
  if (a.points.length === 0) return true;
  const start = b.points.findIndex((p) => coordinatesEqual(a.points[0]!, p));
  return start >= 0 && a.points.every((p, i) => coordinatesEqual(p, b.points[(start + i) % b.points.length]!));
}

/** 外周とそれに属する穴を片ごとに比べる。片や穴の並びが違うときにも検算を残す。 */
function sameAreaExactly(a: WorldArea, b: WorldArea): boolean {
  return a.length === b.length && a.every((piece, i) => {
    const other = b[i]!;
    return sameRingExactly(piece.outer, other.outer) &&
      piece.holes.length === other.holes.length &&
      piece.holes.every((hole, j) => sameRingExactly(hole, other.holes[j]!));
  });
}

/** 記録の形を読み直した土地が、計算の結果 `area` と同じか。 */
export const shapeKeepsWorldLand = (shape: Shape, vertices: readonly Vertex[], area: WorldArea): boolean =>
  finishProcessSteps(shapeKeepsWorldLandSteps(shape, vertices, area));

/** {@link shapeKeepsWorldLand} を、片方向の見比べ（{@link sameWorldLand}）ごとに区切って進める。 */
export function* shapeKeepsWorldLandSteps(
  shape: Shape,
  vertices: readonly Vertex[],
  area: WorldArea,
): Generator<void, boolean, void> {
  const recorded = resolveWorldArea(shape, createVertexStore(vertices));
  if (recorded === undefined || !isCalculable(recorded)) return false;
  if (sameAreaExactly(recorded, area)) {
    carryUnited(area, recorded);
    return true;
  }
  if (!worldLandWithinRoundingOf(recorded, area)) return false;
  yield;
  return worldLandWithinRoundingOf(area, recorded);
}

/**
 * 面の輪から、両隣を結ぶ辺の上にちょうど乗る点のうち、`keepPoints` に無いものを除く。足して無くなった境の、海岸線に
 * 乗っていた端を残さない。除くと半周以上の辺か 3 点未満の輪になる点は残す。
 */
export function withoutPassingPoints(area: WorldArea, keepPoints: readonly WorldCoordinate[]): WorldArea {
  const keep = new Set(keepPoints.map(vertexCoordKey));
  const thinned = <R extends WorldRing>(ring: R): R => {
    const points = [...ring.points];
    for (let i = points.length - 1; i >= 0 && points.length > 3; i -= 1) {
      const p = points[i]!;
      const [a, b] = [points[(i + points.length - 1) % points.length]!, points[(i + 1) % points.length]!];
      if ([a, p, b].some(isPole) || keep.has(vertexCoordKey(p))) continue;
      const cell = ({ lon, lat }: WorldCoordinate) => ({ lon: toCell(anchorLonToRef(lon, p.lon)), lat: toCell(lat) });
      const [from, to] = [cell(a), cell(b)];
      if (Math.abs(to.lon - from.lon) >= toCell(LONGITUDE_PERIOD / 2)) continue;
      if (gridInteriorParameter(from, to, cell(p)) !== undefined) points.splice(i, 1);
    }
    return points.length === ring.points.length ? ring : { ...ring, points };
  };
  const out = area.map(({ outer, holes }) => ({ outer: thinned(outer), holes: holes.map(thinned) }));
  carryUnited(area, out);
  return out;
}
