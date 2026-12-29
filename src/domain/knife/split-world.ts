// 世界を一周する輪郭を持つ面の分割の計算（技術方針 §6.27）。
//
// 片の数え方は普通の面（`split-geometry.ts`）と同じにそろえる。外周が 1 つの面は、一周の海岸線を分断線で切ってから、普通の
// 穴を差し引く。穴の形で土地が離れても、同じ側の土地は 1 つの片である。外周が 2 つ以上の面と閉じた分断線は、2 つの側に
// 分ける。線を延ばして切ることはしない（延ばすと極まで届き、描いていない所で土地を割る）。線が通らない外周の土地は、割らずに
// そのまま返す（行き先は `islands.ts` が決める）。
//
// 純粋。線と線の交点・片のたどり直しは `world-ring/world-area-ops.ts` の 1 本に任せる。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { longEdgeSplitPoints } from '../geo/long-edge';
import { anchorLonToRef, LONGITUDE_PERIOD, samePointKey, wholeTurnsOver } from '../geo/seam';
import { BOOLEAN_OP, isOk, settledIntersection } from '../geometry/boolean-ops';
import { POINT_LOCATION, SEGMENT_RELATION, segmentsIntersect } from '../geometry/predicates';
import { QUANTIZE_SCALE, quantizeCoordinate } from '../geometry/quantize';
import { multiPolygonBBox } from '../spatial/bbox';
import type { GeoMultiPolygon } from '../geometry/types';
import { areasMatchWithinRounding } from '../promotion/subtract-across-seam';
import { combineWorldAreas, divideWorldArea, normalizedWorldArea, WORLD_AREA_FAILURE } from '../world-ring/world-area-ops';
import { POLE_LAT, alongMeridian, isPole } from '../world-ring/pole-corner';
import { isCalculable, withoutPassingPoints, worldPerimeter } from '../world-ring/world-land';
import {
  circlingLabelPoint,
  developedRing,
  edgeLonSteps,
  locateInWorldArea,
  oneTurnRings,
  operandArea,
  ordinaryRing,
  pointsOf,
  WORLD_RING_KIND,
  worldAreaDeg2,
  worldAreaLatRange,
  type CirclingRing,
  type WorldArea,
  type WorldPiece,
  type WorldRing,
} from '../world-ring/world-ring';
import { interiorPoint } from './piece-summary';
import { insertBoundaryVertices } from '../geometry/insert-boundary-vertices';
import { newBoundaryPoints, sharedCutPointsByOutline, sharedPointsOnEdge, type BoundaryEdge, type OnEdge } from './shared-cut-points';

export const WORLD_SPLIT_FAILURE = {
  NotDivided: 'not-divided',
  SelfCrossing: 'self-crossing',
  Calculation: 'calculation',
} as const;
type WorldSplitFailure = (typeof WORLD_SPLIT_FAILURE)[keyof typeof WORLD_SPLIT_FAILURE];

export type WorldSplit =
  | {
      readonly ok: true;
      readonly pieces: readonly WorldArea[];
      /** 外周が 2 つ以上の面を分けたときの、外周ごとの土地。開いた線の `pieces` は線が切った所だけになる。 */
      readonly outlines?: readonly WorldOutline[];
    }
  | { readonly ok: false; readonly reason: WorldSplitFailure };

/** 外周 1 つ分の土地と、線が通ったときの 2 つの側。幾何で側が決まる線では割らない島の側も持つ。 */
interface WorldOutline {
  readonly whole: WorldPiece;
  readonly halves?: readonly [WorldArea, WorldArea];
  readonly defaultSide?: 0 | 1;
}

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

/** 外周が 2 つ以上の面を、外周ごとに、開いた線の左側と右側に分ける。 */
function divideManyPieces(area: WorldArea, points: readonly WorldCoordinate[]): WorldSplit {
  const outlines: WorldOutline[] = [];
  for (const whole of area) {
    const divided = divideOnePiece(whole, points);
    if (!divided.ok && divided.reason !== WORLD_SPLIT_FAILURE.NotDivided) return divided;
    if (!divided.ok) {
      outlines.push({ whole });
      continue;
    }
    const left = leftOfLine(divided.pieces, points);
    if (left === undefined) return failed(WORLD_SPLIT_FAILURE.Calculation);
    // `leftOfLine` は線の両側の片に左と右を同時に付けるので、左右のどちらも空にならない。
    outlines.push({ whole, halves: [divided.pieces.filter((_, i) => left[i]).flat(), divided.pieces.filter((_, i) => !left[i]).flat()] });
  }
  const halves = outlines.flatMap((outline) => (outline.halves === undefined ? [] : [outline.halves]));
  if (halves.length === 0) return failed(WORLD_SPLIT_FAILURE.NotDivided);
  return { ok: true, pieces: [halves.flatMap(([left]) => left), halves.flatMap(([, right]) => right)], outlines };
}

/**
 * 面 `area` を、普通の閉じた線の内側と外側（この順）に分ける。土地がない側は空。
 * 差は組み直して求めることがあるので（`combineWorldAreas`）、内側と外側の広さの和が元の面と合うかを確かめる。
 */
function cutLoop(area: WorldArea, points: readonly WorldCoordinate[]): WorldSplit {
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
  return { ok: true, pieces: [inside.area, outside.area] };
}

export function divideByLoop(area: WorldArea, points: readonly WorldCoordinate[]): WorldSplit {
  const cut = cutLoop(area, points);
  return cut.ok && cut.pieces.some((side) => side.length === 0) ? failed(WORLD_SPLIT_FAILURE.NotDivided) : cut;
}

/** 輪の実在する辺を連続経度で返す。1〜2 点の一周の辺も、極に向かう経線も元の記録から読む。 */
function realEdges(ring: WorldRing): readonly (BoundaryEdge | undefined)[] {
  const steps = edgeLonSteps(ring.points, ring.kind === WORLD_RING_KIND.Circling);
  if (steps === undefined) return [];
  return ring.points.map((p, i) => {
    const q = ring.points[(i + 1) % ring.points.length]!;
    if (isPole(p) || isPole(q)) return alongMeridian(p, q);
    return [p, createCoordinate(p.lon + steps[i]! / QUANTIZE_SCALE, q.lat)] as const;
  });
}

/** 分断線の新しい点を、接する別の外周の実在する辺にも戻す。極の線など展開上だけの辺には挿さない。 */
function shareWorldCutPoints(outlines: readonly WorldOutline[], cutter: readonly BoundaryEdge[]): readonly WorldOutline[] {
  const added = outlines.map(({ whole, halves }) => {
    const known = new Set(pointsOf([whole]).map(samePointKey));
    return newBoundaryPoints((halves?.flat() ?? []).flatMap(({ outer, holes }) =>
      [outer, ...holes].flatMap((ring) => realEdges(ring).filter((edge): edge is BoundaryEdge => edge !== undefined))), known);
  });
  if (added.every((points) => points.length === 0)) return outlines;
  const boundaries = outlines.map(({ whole }) => [whole.outer, ...whole.holes].flatMap((ring) =>
    realEdges(ring).filter((edge): edge is BoundaryEdge => edge !== undefined)));
  const shared = sharedCutPointsByOutline(boundaries, added, outlines.map(() => cutter));
  const insert = (ring: WorldRing, candidates: readonly OnEdge[]): WorldRing => {
    if (candidates.length === 0) return ring;
    const edges = realEdges(ring);
    const known = new Set(ring.points.map(samePointKey));
    const hits = edges.map((edge) => edge === undefined ? [] : sharedPointsOnEdge(edge[0], edge[1], candidates)
      .filter(({ coordinate }) => !known.has(samePointKey(coordinate))));
    let points = insertBoundaryVertices(ring.points, (_p, _q, i) => hits[i] ?? []);
    if (points !== ring.points && ring.kind === WORLD_RING_KIND.Circling && edgeLonSteps(points, true) === undefined) {
      // 1〜2点の一周輪は長い補辺を持てるが点を足した後は短い辺で一周する必要がある。
      // 元の実在する経路を使い、挿入後にも半周以上残る区間だけ必要最小限に分ける。
      points = insertBoundaryVertices(ring.points, (_p, _q, i) => {
        const edge = edges[i];
        if (edge === undefined) return [];
        const added = [...(hits[i] ?? [])].sort((a, b) => a.parameter - b.parameter);
        const path = [edge[0], ...added.map(({ coordinate }) => coordinate), edge[1]];
        return path.slice(1).flatMap((to, j) => [
          ...longEdgeSplitPoints(path[j]!, to),
          ...(j === path.length - 2 ? [] : [to]),
        ]).map((coordinate, parameter) => ({ coordinate, parameter }));
      });
    }
    return points === ring.points ? ring : { ...ring, points };
  };
  const share = (piece: WorldPiece, candidates: readonly OnEdge[]): WorldPiece => ({
    outer: insert(piece.outer, candidates), holes: piece.holes.map((hole) => insert(hole, candidates)),
  });
  return outlines.map((outline, i) => {
    const candidates = shared[i]!;
    if (candidates.length === 0) return outline;
    const whole = share(outline.whole, candidates);
    const halves = outline.halves === undefined ? undefined :
      [outline.halves[0].map((piece) => share(piece, candidates)), outline.halves[1].map((piece) => share(piece, candidates))] as const;
    return { ...outline, whole, ...(halves === undefined ? {} : { halves }) };
  });
}

/** 外周ごとに切り、全部入った外周と切った外周を区別したまま両側に組む。 */
function divideGeometricOutlines(area: WorldArea, cutter: WorldRing, cut: (whole: WorldPiece) => WorldSplit): WorldSplit {
  const outlines: WorldOutline[] = [];
  for (const whole of area) {
    const divided = cut(whole);
    if (!divided.ok) return divided;
    const [inside, outside] = divided.pieces;
    if (inside === undefined || outside === undefined || inside.length + outside.length === 0) return failed(WORLD_SPLIT_FAILURE.Calculation);
    if (inside.length === 0 || outside.length === 0) {
      outlines.push({ whole, defaultSide: inside.length === 0 ? 1 : 0 });
    } else {
      outlines.push({ whole, halves: [inside, outside] });
    }
  }
  const shared = shareWorldCutPoints(outlines, realEdges(cutter).filter((edge): edge is BoundaryEdge => edge !== undefined));
  const pieces = ([0, 1] as const).map((side) => shared.flatMap(({ whole, halves, defaultSide }) => halves?.[side] ?? (defaultSide === side ? [whole] : [])));
  if (!shared.every(({ whole }) => isCalculable([whole])) || !pieces.every(isCalculable)) {
    return failed(WORLD_SPLIT_FAILURE.Calculation);
  }
  if (pieces.some((side) => side.length === 0)) return failed(WORLD_SPLIT_FAILURE.NotDivided);
  return { ok: true, pieces, outlines: shared };
}

/** 普通の閉じた線の外接矩形にかからない外周は計算に渡さない。 */
function cutClosedOutlines(area: WorldArea, points: readonly WorldCoordinate[]): WorldSplit {
  const box = multiPolygonBBox([[points]]);
  return divideGeometricOutlines(area, ordinaryRing(points), (whole) => {
    const land = worldAreaLatRange([whole]);
    const outside = { ok: true, pieces: [[], [whole]] } as const;
    if (box !== undefined && land !== undefined) {
      if (land.north < box.minY || land.south > box.maxY) return outside;
      if (whole.outer.kind === WORLD_RING_KIND.Ordinary) {
        const bounds = multiPolygonBBox([[developedRing(whole.outer)]]);
        if (bounds !== undefined && wholeTurnsOver(bounds.minX, bounds.maxX, box.minX, box.maxX).length === 0) return outside;
      }
    }
    return cutLoop([whole], points);
  });
}

/**
 * 面 `area` を、世界を一周する線の北側と南側（この順）に分ける。`north` は、北側を内側にした線の輪。片側に土地が無ければ
 * `NotDivided`。線がどの土地も切らなくても、両側に土地があれば分ける。
 */
function cutByCirclingLine(area: WorldArea, north: CirclingRing): WorldSplit {
  const divided = divideWorldArea(area, north);
  const parts = divided.ok || divided.reason !== WORLD_AREA_FAILURE.NotDivided ? divided : normalizedWorldArea(area);
  if (!parts.ok) return failed(WORLD_SPLIT_FAILURE.Calculation);
  const northOfLine: WorldArea = [{ outer: north, holes: [] }];
  const isNorth = (piece: WorldPiece): boolean => locateInWorldArea(pointWithin(piece), northOfLine) === POINT_LOCATION.Inside;
  const pieces = [parts.area.filter(isNorth), parts.area.filter((piece) => !isNorth(piece))];
  return { ok: true, pieces };
}

export function divideByCirclingLine(area: WorldArea, north: CirclingRing): WorldSplit {
  if (area.length < 2) {
    const divided = cutByCirclingLine(area, north);
    return divided.ok && divided.pieces.some((side) => side.length === 0) ? failed(WORLD_SPLIT_FAILURE.NotDivided) : divided;
  }
  const southLat = Math.min(...north.points.map(({ lat }) => lat));
  const northLat = Math.max(...north.points.map(({ lat }) => lat));
  return divideGeometricOutlines(area, north, (whole) => {
    const range = worldAreaLatRange([whole]);
    if (range !== undefined && range.south > northLat) return { ok: true, pieces: [[whole], []] };
    if (range !== undefined && range.north < southLat) return { ok: true, pieces: [[], [whole]] };
    return cutByCirclingLine([whole], north);
  });
}

/** 面 `area` を分断線で分ける。 */
export function divideCirclingFace(area: WorldArea, cut: WorldCut): WorldSplit {
  const { points, closed } = cut;
  if (closed) return area.length > 1 ? cutClosedOutlines(area, points) : divideByLoop(area, points);
  if (passesPoleTwice(points, area) || crossesItselfInside(points, area)) return failed(WORLD_SPLIT_FAILURE.SelfCrossing);
  const endsOutside = isOutside(points[0]!, area) && isOutside(points[points.length - 1]!, area);
  if (area.length > 1) return endsOutside ? divideManyPieces(area, points) : failed(WORLD_SPLIT_FAILURE.NotDivided);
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
