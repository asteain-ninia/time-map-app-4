// 世界を一周する輪郭を持つ面の分割の計算（技術方針 §6.27）。
//
// 片の数え方は普通の面（`split-geometry.ts`）と同じにそろえる。外周が 1 つの面は、一周の海岸線を分断線で切ってから、普通の
// 穴を差し引く。穴の形で土地が離れても、同じ側の土地は 1 つの片である。外周が 2 つ以上の面と閉じた分断線は、2 つの側に
// 分ける。線を延ばして切ることはしない（延ばすと極まで届き、描いていない所で土地を割る）。
//
// 純粋。線と線の交点・片のたどり直しは `world-ring/world-area-ops.ts` の 1 本に任せる。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { anchorLonToRef, LONGITUDE_PERIOD, wholeTurnsOver } from '../geo/seam';
import { BOOLEAN_OP, isOk, settledIntersection } from '../geometry/boolean-ops';
import { locatePointInMultiPolygon, POINT_LOCATION, SEGMENT_RELATION, segmentsIntersect } from '../geometry/predicates';
import { quantizeCoordinate } from '../geometry/quantize';
import type { GeoMultiPolygon } from '../geometry/types';
import { areasMatchWithinRounding } from '../promotion/subtract-across-seam';
import { combineWorldAreas, divideWorldArea, normalizedWorldArea, WORLD_AREA_FAILURE } from '../world-ring/world-area-ops';
import { POLE_LAT } from '../world-ring/pole-corner';
import { isCalculable, withoutPassingPoints, worldPerimeter } from '../world-ring/world-land';
import {
  circlingLabelPoint,
  locateInWorldArea,
  oneTurnRings,
  operandArea,
  ordinaryRing,
  pointsOf,
  WORLD_RING_KIND,
  worldAreaDeg2,
  type CirclingRing,
  type WorldArea,
  type WorldPiece,
} from '../world-ring/world-ring';
import { interiorPoint } from './piece-summary';

export const WORLD_SPLIT_FAILURE = {
  NotDivided: 'not-divided',
  SelfCrossing: 'self-crossing',
  Calculation: 'calculation',
} as const;
type WorldSplitFailure = (typeof WORLD_SPLIT_FAILURE)[keyof typeof WORLD_SPLIT_FAILURE];

export type WorldSplit =
  | { readonly ok: true; readonly pieces: readonly WorldArea[] }
  | { readonly ok: false; readonly reason: WorldSplitFailure };

const failed = (reason: WorldSplitFailure): WorldSplit => ({ ok: false, reason });

/** 分断線。点は連続の経度で並び、どの辺も半周未満。 */
export interface WorldCut {
  readonly points: readonly WorldCoordinate[];
  readonly closed: boolean;
}

const isCircling = (piece: WorldPiece): boolean => piece.outer.kind === WORLD_RING_KIND.Circling;
const isOutside = (p: WorldCoordinate, area: WorldArea): boolean => locateInWorldArea(p, area) === POINT_LOCATION.Outside;
/** 片の中の点。 */
const pointWithin = (piece: WorldPiece): WorldCoordinate =>
  isCircling(piece) ? circlingLabelPoint(piece) : (interiorPoint(oneTurnRings([piece])[0]!) ?? piece.outer.points[0]!);

/** 開いた線が、土地にある極を 2 度以上通るか。極は 1 つの点なので、そこで自分と触れる。 */
const passesPoleTwice = (points: readonly WorldCoordinate[], area: WorldArea): boolean =>
  [POLE_LAT, -POLE_LAT].some((pole) =>
    points.filter(({ lat }, i) => lat === pole && points[i - 1]?.lat !== pole).length > 1 && !isOutside(createCoordinate(0, pole), area));

/** 線の辺を、始点と終点の組で返す。 */
const segmentsOf = (points: readonly WorldCoordinate[]): (readonly [WorldCoordinate, WorldCoordinate])[] =>
  points.slice(1).map((to, i) => [points[i]!, to]);

/** 開いた線が、面の中か海岸線の上で自分と交わるか触れるか。1 周離れた所どうしも見る。 */
function crossesItselfInside(points: readonly WorldCoordinate[], area: WorldArea): boolean {
  const segments = segmentsOf(points);
  return segments.some(([a, b], i) =>
    segments.slice(i).some(([c, d], k) => {
      const [west, east] = [Math.min(a.lon, b.lon), Math.max(a.lon, b.lon)];
      return wholeTurnsOver(Math.min(c.lon, d.lon), Math.max(c.lon, d.lon), west, east).some((turn) => {
        // 自分と、点を共有する隣の辺は、同じ周では比べない。
        if (turn === 0 && k <= 1) return false;
        const [from, to] = [createCoordinate(c.lon + turn, c.lat), createCoordinate(d.lon + turn, d.lat)];
        const { relation, point } = segmentsIntersect(a, b, from, to);
        return relation !== SEGMENT_RELATION.Disjoint &&
          (point === undefined || !isOutside(point, area));
      });
    }),
  );
}

/**
 * 外周が 1 つの面を、開いた線で分ける。海岸線だけで分けた片ごとに、普通の穴で離れた土地をまとめる。線の余った端が
 * 穴との間に切り離した土地も、まとめると元に戻る。海岸線が分かれず、穴との間だけが切り離されるときは、それを片にする。
 */
function divideOnePiece(piece: WorldPiece, points: readonly WorldCoordinate[]): WorldSplit {
  const cut = { points, closed: false };
  const divided = divideWorldArea([piece], cut);
  if (!divided.ok) {
    return failed(divided.reason === WORLD_AREA_FAILURE.NotDivided ? WORLD_SPLIT_FAILURE.NotDivided : WORLD_SPLIT_FAILURE.Calculation);
  }
  const alone = divided.area.map((part): WorldArea => [part]);
  const circlingHoles = piece.holes.filter(({ kind }) => kind === WORLD_RING_KIND.Circling);
  if (circlingHoles.length === piece.holes.length) return { ok: true, pieces: alone };
  const filled = divideWorldArea([{ outer: piece.outer, holes: circlingHoles }], cut);
  if (!filled.ok) {
    return filled.reason === WORLD_AREA_FAILURE.NotDivided ? { ok: true, pieces: alone } : failed(WORLD_SPLIT_FAILURE.Calculation);
  }
  const groups = filled.area.map((): WorldPiece[] => []);
  for (const part of divided.area) {
    const inside = pointWithin(part);
    const at = filled.area.findIndex((whole) => locateInWorldArea(inside, [whole]) === POINT_LOCATION.Inside);
    if (at < 0) return failed(WORLD_SPLIT_FAILURE.Calculation);
    groups[at]!.push(part);
  }
  const pieces: WorldArea[] = [];
  for (const group of groups) {
    if (group.length === 0) return failed(WORLD_SPLIT_FAILURE.Calculation);
    const joined = group.length === 1 ? undefined : normalizedWorldArea(group);
    if (joined?.ok === false) return failed(WORLD_SPLIT_FAILURE.Calculation);
    const keep = [...pointsOf([piece]), ...groups.filter((g) => g !== group).flatMap(pointsOf)];
    pieces.push(joined === undefined ? group : withoutPassingPoints(joined.area, keep));
  }
  return { ok: true, pieces };
}

/** 線の両側へずらす量（度）。 */
const SIDE_STEP = 1e-5;

/** 片が、線の左と右のどちらにあるか。両側にあるか、線に触れない片があれば undefined。 */
function leftOfLine(pieces: readonly WorldArea[], points: readonly WorldCoordinate[]): readonly boolean[] | undefined {
  const sides = pieces.map(() => new Set<boolean>());
  const corners = pieces.flatMap(pointsOf);
  for (const [a, b] of segmentsOf(points)) {
    const [dLon, dLat] = [b.lon - a.lon, b.lat - a.lat];
    const length = Math.hypot(dLon, dLat);
    const at = [0, length];
    for (const p of corners) {
      const [x, y] = [anchorLonToRef(p.lon, (a.lon + b.lon) / 2) - a.lon, p.lat - a.lat];
      const along = (x * dLon + y * dLat) / length;
      if (along > 0 && along < length && Math.abs(dLon * y - dLat * x) / length < SIDE_STEP / 100) at.push(along);
    }
    at.sort((p, q) => p - q);
    for (let i = 1; i < at.length; i += 1) {
      const middle = (at[i - 1]! + at[i]!) / 2 / length;
      const step = Math.min(SIDE_STEP, (at[i]! - at[i - 1]!) / 4) / length;
      const beside = (sign: 1 | -1): number => {
        const p = createCoordinate(a.lon + dLon * middle - sign * dLat * step, a.lat + dLat * middle + sign * dLon * step);
        return pieces.findIndex((piece) => locateInWorldArea(p, piece) === POINT_LOCATION.Inside);
      };
      const [left, right] = [beside(1), beside(-1)];
      if (left < 0 || right < 0 || left === right) continue;
      sides[left]!.add(true);
      sides[right]!.add(false);
    }
  }
  return sides.every(({ size }) => size === 1) ? sides.map((side) => side.has(true)) : undefined;
}

/**
 * 外周が 2 つ以上の面を、開いた線の左右の 2 つの側に分ける。線が切らない片は、片の中の点が線を延ばしたどちら側に
 * あるか（`isLeft`）で分ける。
 */
function divideManyPieces(
  area: WorldArea,
  points: readonly WorldCoordinate[],
  isLeft: (p: WorldCoordinate) => boolean,
): WorldSplit {
  const left: WorldPiece[] = [];
  const right: WorldPiece[] = [];
  const whole: WorldPiece[] = [];
  for (const piece of area) {
    const divided = divideOnePiece(piece, points);
    if (!divided.ok && divided.reason !== WORLD_SPLIT_FAILURE.NotDivided) return divided;
    if (!divided.ok) {
      whole.push(piece);
      continue;
    }
    const sides = leftOfLine(divided.pieces, points);
    if (sides === undefined) return failed(WORLD_SPLIT_FAILURE.Calculation);
    divided.pieces.forEach((part, i) => (sides[i]! ? left : right).push(...part));
  }
  // 切れた外周が 1 つでもあれば、`leftOfLine` は線の両側の片に左と右を同時に付けるので、左右のどちらも空にならない。
  if (left.length === 0) return failed(WORLD_SPLIT_FAILURE.NotDivided);
  for (const piece of whole) (isLeft(pointWithin(piece)) ? left : right).push(piece);
  return { ok: true, pieces: [left, right] };
}

/**
 * 面 `area` を、普通の閉じた線の内側と外側（この順）に分ける。どちらかに土地が無ければ `NotDivided`。穴あけも使う。
 * 差は組み直して求めることがあるので（`combineWorldAreas`）、内側と外側の広さの和が元の面と合うかを確かめる。
 */
export function divideByLoop(area: WorldArea, points: readonly WorldCoordinate[]): WorldSplit {
  const loop: WorldArea = [{ outer: ordinaryRing(points), holes: [] }];
  const inside = combineWorldAreas(BOOLEAN_OP.Intersection, area, loop);
  const outside = combineWorldAreas(BOOLEAN_OP.Difference, area, loop);
  const whole = normalizedWorldArea(area);
  if (!inside.ok || !outside.ok || !whole.ok) return failed(WORLD_SPLIT_FAILURE.Calculation);
  // 線が自分と交わる点などから極へ延びる片は、土地の点が 1 つだけになり、極の角をそろえると幅が無くなる。
  if (![inside.area, outside.area, loop].every(isCalculable)) return failed(WORLD_SPLIT_FAILURE.Calculation);
  const sum = worldAreaDeg2(inside.area) + worldAreaDeg2(outside.area);
  if (!areasMatchWithinRounding(worldAreaDeg2(whole.area), sum, worldPerimeter(area) + worldPerimeter(loop))) {
    return failed(WORLD_SPLIT_FAILURE.Calculation);
  }
  if (inside.area.length === 0 || outside.area.length === 0) return failed(WORLD_SPLIT_FAILURE.NotDivided);
  return { ok: true, pieces: [inside.area, outside.area] };
}

/**
 * 面 `area` を、世界を一周する線の北側と南側（この順）に分ける。`north` は、北側を内側にした線の輪。片側に土地が無ければ
 * `NotDivided`。線がどの土地も切らなくても、両側に土地があれば分ける。
 */
export function divideByCirclingLine(area: WorldArea, north: CirclingRing): WorldSplit {
  const divided = divideWorldArea(area, north);
  const parts = divided.ok || divided.reason !== WORLD_AREA_FAILURE.NotDivided ? divided : normalizedWorldArea(area);
  if (!parts.ok) return failed(WORLD_SPLIT_FAILURE.Calculation);
  const northOfLine: WorldArea = [{ outer: north, holes: [] }];
  const isNorth = (piece: WorldPiece): boolean => locateInWorldArea(pointWithin(piece), northOfLine) === POINT_LOCATION.Inside;
  const pieces = [parts.area.filter(isNorth), parts.area.filter((piece) => !isNorth(piece))];
  return pieces.some((piece) => piece.length === 0) ? failed(WORLD_SPLIT_FAILURE.NotDivided) : { ok: true, pieces };
}

/** 面 `area` を分断線で分ける。`isLeft` は、点が開いた線を延ばした左側にあるか。 */
export function divideCirclingFace(area: WorldArea, cut: WorldCut, isLeft: (p: WorldCoordinate) => boolean): WorldSplit {
  const { points, closed } = cut;
  if (closed) return divideByLoop(area, points);
  if (passesPoleTwice(points, area) || crossesItselfInside(points, area)) return failed(WORLD_SPLIT_FAILURE.SelfCrossing);
  const endsOutside = isOutside(points[0]!, area) && isOutside(points[points.length - 1]!, area);
  if (area.length > 1) return endsOutside ? divideManyPieces(area, points, isLeft) : failed(WORLD_SPLIT_FAILURE.NotDivided);
  const divided = divideOnePiece(area[0]!, points);
  // 1 か所だけを切る線は、両端が面の外に要る。両側に一周の海岸線がある土地を 2 か所で切ると、どちらの片も一周しない。
  const onceCut = divided.ok && divided.pieces.length === 2 && divided.pieces.some((piece) => piece.some(isCircling));
  return onceCut && !endsOutside ? failed(WORLD_SPLIT_FAILURE.NotDivided) : divided;
}

/** 点 `center` を真ん中にした 1 周の範囲の、平らな多角形。画面の下見と、片の方角・番号の位置に使う。 */
export function flatOneTurn(area: WorldArea, center: number): GeoMultiPolygon {
  const west = quantizeCoordinate(createCoordinate(center - LONGITUDE_PERIOD / 2, 0)).lon;
  const east = west + LONGITUDE_PERIOD;
  const turn: GeoMultiPolygon = [[[
    createCoordinate(west, -90), createCoordinate(east, -90), createCoordinate(east, 90), createCoordinate(west, 90),
  ]]];
  const flat = settledIntersection(operandArea(area, west, east), turn);
  return isOk(flat) ? flat.result : oneTurnRings(area);
}

/** 点が、線を延ばした刃 `blade` の中にあるか。経度は線の真ん中 `center` に近い周で読む。 */
export const insideBlade = (p: WorldCoordinate, blade: GeoMultiPolygon, center: number): boolean =>
  locatePointInMultiPolygon(createCoordinate(anchorLonToRef(p.lon, center), p.lat), blade) === POINT_LOCATION.Inside;
