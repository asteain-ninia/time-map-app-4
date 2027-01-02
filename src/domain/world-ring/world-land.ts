// 世界を一周する輪が関わる土地の、重なり・引き算・比較（技術方針 §6.27）。直轄領を作る・削る
// 処理と、重なりの解決・結合が使う。
//
// ふつうの輪だけの計算（`promotion/subtract-across-seam.ts`）と同じく、正しく引けたか（面 = 残り +
// 共通部分）と、記録し直した土地が同じかを確かめる。

import { coordinatesEqual, createCoordinate, type WorldCoordinate } from '../coordinate';
import { finishProcessSteps } from '../finish-steps';
import { gridInteriorParameter } from '../geo/grid-edge';
import { anchorLonToRef, commonLonFrame, LONGITUDE_PERIOD } from '../geo/seam';
import { BOOLEAN_OP, difference, intersection, isOk, settledDifference, settledIntersection } from '../geometry/boolean-ops';
import { QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import { EMPTY_MULTI_POLYGON, type GeoMultiPolygon, type GeoRing } from '../geometry/types';
import { ringHasOneCellWidth } from '../knife/closed-split-width';
import { areasMatchWithinRounding, isRoundingSliver, netLonLatArea } from '../promotion/subtract-across-seam';
import type { Shape } from '../ring';
import { createVertexStore, type Vertex } from '../vertex';
import { vertexCoordKey } from '../vertex-weld';
import { nearWindows } from './near-windows';
import { isPole, isPoleLineEdge } from './pole-corner';
import { resolveWorldArea } from './recorded-shape';
import { combineWorldAreasSteps, normalizedWorldAreaSteps } from './world-area-ops';
import {
  circlingCourse,
  developedRing,
  hasRepeatedPoint,
  isReadableRing,
  operandArea,
  ordinaryRing,
  WORLD_RING_KIND,
  worldAreaDeg2,
  worldAreaLatRange,
  type WorldArea,
  type WorldPiece,
  type WorldRing,
} from './world-ring';

const ringsOf = (area: WorldArea) => area.flatMap(({ outer, holes }) => [outer, ...holes]);

/** 計算に使える面か。読めない輪があれば使えない。 */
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

/** 平らな多角形の面を、計算用の面にする。同じ多角形には同じ面を返すので、保存した計算結果を使い回せる。 */
export function worldAreaOfPlanar(shape: GeoMultiPolygon): WorldArea {
  let area = planarAreas.get(shape);
  if (area === undefined) {
    area = shape.map(([outer, ...holes]) => ({ outer: ordinaryRing(outer!), holes: holes.map(ordinaryRing) }));
    planarAreas.set(shape, area);
  }
  return area;
}
const planarAreas = new WeakMap<GeoMultiPolygon, WorldArea>();

/** 北極の点と南極の点が隣り合い、同じ経線の上にある辺か。 */
const joinsPoles = (a: WorldCoordinate, b: WorldCoordinate): boolean =>
  isPole(a) && isPole(b) && a.lat !== b.lat && a.lon === b.lon;
const hasEdgeBetweenPoles = (ring: GeoRing): boolean => ring.some((a, i) => joinsPoles(a, ring[(i + 1) % ring.length]!));

/**
 * 平らな多角形の東西の端をつなぐときに使う、計算用の面。北極の点と南極の点が隣り合う辺には、途中に
 * 点を 1 つ置く。経度の連続した多角形では経線が決まっているが、計算用の輪では、この辺の経線を
 * 判定できない（./pole-corner）。置いた点は元の面に無いので、記録する形には残さない。
 */
export function joinableAreaOfPlanar(shape: GeoMultiPolygon): WorldArea {
  const area = worldAreaOfPlanar(shape);
  if (!shape.some(([outer]) => hasEdgeBetweenPoles(outer!))) return area;
  return area.map(({ outer: { points }, holes }) => ({
    outer: ordinaryRing(points.flatMap((a, i) =>
      joinsPoles(a, points[(i + 1) % points.length]!) ? [a, createCoordinate(a.lon, 0)] : [a])),
    holes,
  }));
}

/** `p` が、`a` から `b` へ同じ経線の上をまっすぐ進む途中の点か。 */
const isMidMeridian = (a: WorldCoordinate, p: WorldCoordinate, b: WorldCoordinate): boolean =>
  [a, b].every(({ lon }) => (toCell(lon) - toCell(p.lon)) % toCell(LONGITUDE_PERIOD) === 0)
  && (a.lat - p.lat) * (b.lat - p.lat) < 0;

/**
 * {@link joinableAreaOfPlanar} が `shapes` に置いた点を、計算の結果 `area` から除く。元の面
 * （`shapes` と `others`）が持つ点と、置いた点と同じ位置で輪郭が曲がる角は残す。除くと経線が
 * 決まらない辺が残るなら undefined。
 */
export function withoutPlacedPoints(
  area: WorldArea, shapes: readonly GeoMultiPolygon[], others: readonly WorldCoordinate[] = [],
): WorldArea | undefined {
  const edged = shapes.filter((shape) => joinableAreaOfPlanar(shape) !== worldAreaOfPlanar(shape));
  if (edged.length === 0) return area;
  const placed = new Set(edged.flatMap((shape) => ringsOf(joinableAreaOfPlanar(shape)).flatMap(({ points }) => points.map(vertexCoordKey))));
  for (const p of [...shapes.flat(3), ...others]) placed.delete(vertexCoordKey(p));
  const thinned = <R extends WorldRing>(ring: R): R => ({
    ...ring,
    points: ring.points.filter((p, i, all) => !placed.has(vertexCoordKey(p))
      || !isMidMeridian(all[(i + all.length - 1) % all.length]!, p, all[(i + 1) % all.length]!)),
  });
  const out = area.map(({ outer, holes }) => ({ outer: thinned(outer), holes: holes.map(thinned) }));
  if (ringsOf(out).some(({ points }) => hasEdgeBetweenPoles(points))) return undefined;
  carryUnited(area, out);
  return out;
}

const isCirclingArea = (area: WorldArea): boolean => area.some(({ outer }) => outer.kind === WORLD_RING_KIND.Circling);

/** 東西の端をつないだ面。元の土地と過不足なく一致する場合だけ返す。 */
function* endsJoinedSteps(shape: GeoMultiPolygon): Generator<void, WorldArea | undefined, void> {
  const original = joinableAreaOfPlanar(shape);
  const joined = yield* normalizedWorldAreaSteps(original);
  if (!joined.ok || !sameWorldLand(original, joined.area)) return undefined;
  return withoutPlacedPoints(joined.area, [shape]);
}

/** 普通の輪の両端をつないだ結果、一周の輪郭になり、かつ元の土地と過不足なく一致する場合だけ返す。 */
export function* joinedWorldAreaSteps(shape: GeoMultiPolygon): Generator<void, WorldArea | undefined, void> {
  // 角を削った後は、同じ位置に頂点がなくても東西の辺の途中が重なることがある。
  if (!commonLonFrame([shape]).wraps) return undefined;
  const joined = yield* endsJoinedSteps(shape);
  return joined !== undefined && isCirclingArea(joined) && !joined.some(coastsTouch) ? joined : undefined;
}

/** 片の一周の海岸線どうしが、同じ点を通るか。 */
const coastsTouch = ({ outer, holes }: WorldPiece): boolean =>
  hasRepeatedPoint({ outer, holes: holes.filter((hole) => hole.kind === WORLD_RING_KIND.Circling) });

export function joinedWorldArea(shape: GeoMultiPolygon): WorldArea | undefined {
  return finishProcessSteps(joinedWorldAreaSteps(shape));
}

/**
 * 東西の端で切れた土地をつないで、切り口を除いた面。切り口が無いか、次のどれかなら undefined。
 *   - つないだ土地が、元の土地と一致しない。
 *   - 1 周より長く巻く普通の輪になる（{@link widerThanTurn}）。
 *   - 一周の輪郭にならず、切り口の端が海岸線にある。両端の頂点の片方が無くなり、それを使う隣との
 *     共有が切れるため。一周の輪郭では、`editing/share-joined-ends.ts` が隣をそろえる。
 *
 * {@link joinedWorldArea} と違い、海岸線どうしが 1 点で触れる帯もつなぐ。
 */
export function worldAreaWithoutCut(shape: GeoMultiPolygon): WorldArea | undefined {
  // 片ごとに経度を寄せると一周しない土地でも、切り口の両側の片は 1 周離れている。
  if (!spansTurn(shape) && !commonLonFrame([shape]).wraps) return undefined;
  const joined = finishProcessSteps(endsJoinedSteps(shape));
  if (joined === undefined || borderLength(joined) > borderLength(joinableAreaOfPlanar(shape)) - 1 / QUANTIZE_SCALE) return undefined;
  if (isCirclingArea(joined)) return joined;
  return joined.some(({ outer }) => widerThanTurn(outer)) || cutEndsOnCoast(shape, joined) ? undefined : joined;
}

/** 経度の幅が 1 周に届くか。 */
function spansTurn(shape: GeoMultiPolygon): boolean {
  let west = Infinity, east = -Infinity;
  for (const [outer] of shape) for (const { lon } of outer!) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  return toCell(east) - toCell(west) >= toCell(LONGITUDE_PERIOD);
}

/** 土地の境の長さ（地図の平面の度）。極の線は数えない。 */
function borderLength(area: WorldArea): number {
  let total = 0;
  for (const ring of ringsOf(area)) {
    const points = ring.kind === WORLD_RING_KIND.Circling ? circlingCourse(ring)! : developedRing(ring);
    points.forEach((p, i) => {
      const q = points[i + 1] ?? (ring.kind === WORLD_RING_KIND.Circling ? p : points[0]!);
      if (!isPoleLineEdge(p, q)) total += Math.hypot(q.lon - p.lon, q.lat - p.lat);
    });
  }
  return total;
}

/** 元の輪の東西の両端にある同じ位置の頂点が、つないだ面の輪に残るか。 */
function cutEndsOnCoast(shape: GeoMultiPolygon, joined: WorldArea): boolean {
  const lons = new Map<string, number>();
  const ends = new Set<string>();
  for (const p of shape.flat(2)) {
    const key = vertexCoordKey(p);
    if (!isPole(p) && Math.abs((lons.get(key) ?? p.lon) - p.lon) > LONGITUDE_PERIOD / 2) ends.add(key);
    lons.set(key, p.lon);
  }
  return ringsOf(joined).some(({ points }) => points.some((p) => ends.has(vertexCoordKey(p))));
}

/** 1 周より長く巻く普通の輪か、読めない輪か。穴が別の周へ移ることがあるので、つながない。 */
export function widerThanTurn(ring: WorldRing): boolean {
  if (ring.kind === WORLD_RING_KIND.Circling) return false;
  if (!isReadableRing(ring)) return true;
  let west = Infinity, east = -Infinity;
  for (const { lon } of developedRing(ring)) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  return east - west > LONGITUDE_PERIOD;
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
 * 2 つの土地の共通部分を、-180 度から 180 度までの平らな多角形で返す。計算できなければ
 * undefined。
 *
 * 速くするため、相手に届かない頂点を省いて渡す（{@link nearWindows}）。断られたら、
 * 省かずに計算する。組み直す計算（`settledIntersection`）は、省くと答えが変わることがある。
 *
 * 同じ 2 つの土地で何度も計算するので、組ごとに覚えておく。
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
 * 2 つの土地の共通部分の面積（度の 2 乗）。計算できなければ undefined。計算を確かめるのに
 * 使うので、丸めでできた細い所も数える。
 */
export function worldCommonDeg2(a: WorldArea, b: WorldArea): number | undefined {
  const common = commonInOneWorld(a, b);
  return common === undefined ? undefined : netLonLatArea(common);
}

/**
 * 土地の面積（度の 2 乗）。重なった所と、1 周ずれて重なる所は 1 度だけ数える。計算できなければ
 * undefined。
 */
export function worldLandDeg2(area: WorldArea): number | undefined {
  if (!isCalculable(area)) return undefined;
  const once = settledIntersection(oneWorldOperand(area), ONE_WORLD);
  return isOk(once) ? netLonLatArea(once.result) : undefined;
}

/**
 * 集合演算に 1 度通した面の広さ。計算できなければ undefined。
 *
 * 引いた結果はもう重なりが無いので、輪の広さをそのまま数えて覚える。1 つの面から順に引くとき、
 * 毎回計算し直さずに済む。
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
 * `subject` から `clip` を引く。`clip` の面どうしは重なっていてもよい。面 = 残り + 共通部分
 * になるかを確かめる。残りが丸めでできた細い所だけなら、残りなしとする。
 */
export const subtractWorldLand = (subject: WorldArea, clip: WorldArea): WorldSubtraction =>
  finishProcessSteps(subtractWorldLandSteps(subject, clip));

/** {@link subtractWorldLand} を、途中で止められるように区切って進める。 */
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
  // ふつうの引き算（`subtractAcrossSeam`）と同じ決まり。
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
 * 2 つの土地の重なりを、-180 度から 180 度までの平らな多角形で返す。丸めでできた細い所は除く。
 * 計算できなければ undefined。緯度の範囲が離れていれば、計算しない。
 */
export function worldOverlap(a: WorldArea, b: WorldArea): GeoMultiPolygon | undefined {
  const [latsA, latsB] = [latRangeOf(a), latRangeOf(b)];
  if (latsA === undefined || latsB === undefined) return undefined;
  if (latsA.north <= latsB.south || latsB.north <= latsA.south) return EMPTY_MULTI_POLYGON;
  if (!isCalculable(a) || !isCalculable(b)) return undefined;
  return commonInOneWorld(a, b)?.filter((polygon) => !isRoundingSliver(polygon));
}

/** 2 つの土地の重なりの広さ（度の 2 乗）。計算できなければ undefined。 */
export function worldOverlapDeg2(a: WorldArea, b: WorldArea): number | undefined {
  const overlap = worldOverlap(a, b);
  return overlap === undefined ? undefined : netLonLatArea(overlap);
}

/**
 * `subject` が、丸めでできた細い所を除いて `clip` の中にあるか。計算できなければ偽。
 *
 * 輪にはせず、差を 1 周分だけ見る。残りが丸めの切れ端だけだと差が断られるので、そのときは
 * `settledDifference` で引く。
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

/**
 * 種類と極の側も含めて、同じ順の同じ座標の輪か。丸めたり逆順にしたりはしない。始点が何度も
 * 出るときは最初だけを試し、違えば通常の検算を行う。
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

/** {@link shapeKeepsWorldLand} を、途中で止められるように区切って進める。 */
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
 * 面の輪から、辺の途中にちょうどある点のうち、`keepPoints` に無いものを除く。無くなった境の
 * 端を、海岸線に残さないため。除くと半周以上の辺か 3 点未満の輪になる点は残す。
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
