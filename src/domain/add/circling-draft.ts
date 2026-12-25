// 面の作図の点の並びから、世界を一周する輪郭を読む（FR-07、技術方針 §6.27）。確定・仮の描画・案内の文が、
// 同じ {@link readCircling} の答えを使う。
//
// 3 点以上は、置いた点を短いほうでつないで閉じると世界を一周するかで決める。1〜2 点は形から決まらないので、利用者が
// 一周と決めたときだけ一周と読む。1 点の輪（緯度の円）と 2 点の輪は、そのまま記録できるので点を足さない。

import type { WorldCoordinate } from '../coordinate';
import { closingEdgeCirclesWorld, longEdgeSplitPoints, longEdgeStartIndexes, placedShortWay } from '../geo/long-edge';
import { samePointAcrossSeam } from '../geo/seam';
import { quantizeCoordinate } from '../geometry/quantize';
import { POLE_SIDE, type PoleSide } from '../ring';
import { isPole } from '../world-ring/pole-corner';
import { circlingFlaws } from '../world-ring/recorded-shape';
import { circlingRing, isReadableRing, worldAreaDeg2, type CirclingRing } from '../world-ring/world-ring';

import { ADD_TOOL_KIND, placedVertex, type AddSession, type PlacedVertex } from './session';

/** 一周の輪郭を確定できない理由。 */
export const CIRCLING_PROBLEM = {
  /** 極に頂点がある。極はどの経度でもあるので、どちら回りの輪か決まらない。 */
  PolePoint: 'pole-point',
  /** 2 点の経度が同じで、どちら回りか決まらない。 */
  SameLongitude: 'same-longitude',
  /** 輪郭が自分と交わる。世界を 2 周以上回る形も必ず交わる。 */
  SelfIntersecting: 'self-intersecting',
} as const;

export type CirclingProblem = (typeof CIRCLING_PROBLEM)[keyof typeof CIRCLING_PROBLEM];

export interface CirclingReading {
  /** 記録する点。最初の点に重ねた最後の点を除き、半周以上の辺に点を足したもの。 */
  readonly vertices: readonly PlacedVertex[];
  readonly ring: CirclingRing;
}

/** 一周と決められるのは、面の作図で 1〜2 点を置いた間だけである。 */
export const canCircleWorld = (session: AddSession): boolean =>
  session.tool === ADD_TOOL_KIND.Face && session.vertices.length > 0 && session.vertices.length < 3;

/** 利用者が一周と決めた作図にする。 */
export const circleWorld = (session: AddSession): AddSession => ({ ...session, circledByUser: true });

/** 作図中の形が世界を一周するなら、その輪郭。一周しなければ null。 */
export function readCircling(session: AddSession): CirclingReading | null {
  let { vertices } = session;
  if (canCircleWorld(session)) {
    if (!session.circledByUser) return null;
  } else {
    if (session.tool !== ADD_TOOL_KIND.Face || !closingEdgeCirclesWorld(vertices.map((v) => v.coordinate))) return null;
    if (samePointAcrossSeam(vertices[0]!.coordinate, vertices.at(-1)!.coordinate)) vertices = vertices.slice(0, -1);
    if (vertices.length > 2) vertices = splitLongEdges(vertices);
  }
  const points = vertices.map((v) => v.coordinate);
  return { vertices, ring: circlingRing(points, session.circlingSide ?? nearerPole(points)) };
}

/** 置いた辺のうち半周以上のものに、置いた向きのまま点を足す。 */
function splitLongEdges(vertices: readonly PlacedVertex[]): readonly PlacedVertex[] {
  const points = vertices.map((v) => v.coordinate);
  const long = new Set(longEdgeStartIndexes(points, false));
  if (long.size === 0) return vertices;
  return vertices.flatMap((v, i) =>
    long.has(i) ? [v, ...longEdgeSplitPoints(points[i]!, points[i + 1]!).map((p) => placedVertex(p))] : [v],
  );
}

/** 輪郭に近い極の側。地図の上で狭いほうの土地になる側で、同じ広さなら北。 */
function nearerPole(points: readonly WorldCoordinate[]): PoleSide {
  const north = circlingRing(points, POLE_SIDE.North);
  if (!isReadableRing(north)) return POLE_SIDE.North;
  const deg2 = (outer: CirclingRing): number => worldAreaDeg2([{ outer, holes: [] }]);
  return deg2(circlingRing(points, POLE_SIDE.South)) < deg2(north) ? POLE_SIDE.South : POLE_SIDE.North;
}

/** 一周の輪郭を確定できない理由。確定できるなら null。 */
export function circlingProblem({ ring }: CirclingReading): CirclingProblem | null {
  if (ring.points.some((p) => isPole(quantizeCoordinate(p)))) return CIRCLING_PROBLEM.PolePoint;
  const [a, b] = ring.points;
  if (ring.points.length === 2 && samePointAcrossSeam({ ...a!, lat: 0 }, { ...b!, lat: 0 })) {
    return CIRCLING_PROBLEM.SameLongitude;
  }
  const flaws = circlingFlaws(ring);
  return flaws === undefined || flaws.crossings > 0 || flaws.zeroLength > 0 ? CIRCLING_PROBLEM.SelfIntersecting : null;
}

/** 土地を反対の極の側にする。一周していない作図はそのまま返す。 */
export function flipCirclingSide(session: AddSession): AddSession {
  const side = readCircling(session)?.ring.poleSide;
  if (side === undefined) return session;
  return { ...session, circlingSide: side === POLE_SIDE.North ? POLE_SIDE.South : POLE_SIDE.North };
}

/**
 * 3 点以上で一周した輪の最初の点に `at` が `reachDeg` 度以内で重なるなら、最初の点を、最後の点から短いほうでつながる
 * 周で返す。ここを押すのは輪を閉じる操作なので、点を足さない。
 */
export function firstPointWithin(session: AddSession, at: WorldCoordinate, reachDeg: number): WorldCoordinate | null {
  if (canCircleWorld(session) || readCircling(session) === null) return null;
  const first = placedShortWay(session.vertices.at(-1)!.coordinate, session.vertices[0]!.coordinate);
  const near = placedShortWay(first, at);
  return Math.hypot(near.lon - first.lon, near.lat - first.lat) <= reachDeg ? first : null;
}
