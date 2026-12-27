// 作図の点の並びから、世界を一周する輪郭を読む（FR-07、技術方針 §6.27）。面の追加と、穴・飛び地の追加が使う。確定・仮の
// 描画・案内の文は、同じ {@link readCirclingDraft} の答えを使う。
//
// 3 点以上は、置いた点を短いほうでつないで閉じると世界を一周するかで決める。極に点がある輪は一周と読まない。極へは最後の
// 点からまっすぐ向かい、極の線を通って閉じるので、普通の輪郭になる（`pole-corner.ts`）。1〜2 点は形から決まらないので、利用者が
// 一周と決めたときだけ一周と読む。1 点の輪（緯度の円）と 2 点の輪は、そのまま記録できるので点を足さない。

import type { WorldCoordinate } from '../coordinate';
import { closingEdgeCirclesWorld, longEdgeSplitPoints, longEdgeStartIndexes, placedShortWay } from '../geo/long-edge';
import { LONGITUDE_PERIOD, samePointAcrossSeam } from '../geo/seam';
import { quantizeCoordinate } from '../geometry/quantize';
import { POLE_SIDE, type PoleSide } from '../ring';
import { isPole } from './pole-corner';
import { circlingFlaws } from './recorded-shape';
import { circlingRing, isReadableRing, worldAreaDeg2, type CirclingRing } from './world-ring';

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

/** 作図中の輪の、一周の輪郭に関わる部分。`P` は置いた点（座標と、吸着先などの付属の情報）。 */
export interface CirclingDraft<P> {
  readonly vertices: readonly P[];
  /** 点が 1〜2 個の輪を、利用者が一周と決めたか。 */
  readonly circledByUser: boolean;
  /** 輪の内側が広がる極の側。決まっていなければ null で、近い極の側と読む。 */
  readonly circlingSide: PoleSide | null;
}

interface Placed {
  readonly coordinate: WorldCoordinate;
}

export interface CirclingReading<P> {
  /** 記録する点。最初の点に重ねた最後の点を除き、半周以上の辺に点を足したもの。 */
  readonly vertices: readonly P[];
  readonly ring: CirclingRing;
}

/** 一周と決められるのは、1〜2 点を置いた間だけである。 */
export const canCircleDraft = ({ vertices }: { readonly vertices: readonly unknown[] }): boolean =>
  vertices.length > 0 && vertices.length < 3;

/** 作図中の形が世界を一周するなら、その輪郭。一周しなければ null。`added` は、足す点を作る。 */
export function readCirclingDraft<P extends Placed>(
  draft: CirclingDraft<P>,
  added: (coordinate: WorldCoordinate) => P,
): CirclingReading<P> | null {
  let { vertices } = draft;
  if (canCircleDraft(draft)) {
    if (!draft.circledByUser) return null;
  } else {
    if (!circlesAsDrawn(vertices.map((v) => v.coordinate))) return null;
    if (samePointAcrossSeam(vertices[0]!.coordinate, vertices.at(-1)!.coordinate)) vertices = vertices.slice(0, -1);
    if (vertices.length > 2) vertices = splitLongEdges(vertices, added);
  }
  const points = vertices.map((v) => v.coordinate);
  return { vertices, ring: circlingRing(points, draft.circlingSide ?? nearerPole(points)) };
}

/** 3 点以上の並びが、短いほうでつないで閉じると世界を一周するか。 */
const circlesAsDrawn = (points: readonly WorldCoordinate[]): boolean =>
  !points.some(isPole) && closingEdgeCirclesWorld(points);

/** 置いた辺のうち半周以上のものに、置いた向きのまま点を足す。 */
function splitLongEdges<P extends Placed>(
  vertices: readonly P[],
  added: (coordinate: WorldCoordinate) => P,
): readonly P[] {
  const points = vertices.map((v) => v.coordinate);
  const long = new Set(longEdgeStartIndexes(points, false));
  if (long.size === 0) return vertices;
  return vertices.flatMap((v, i) => (long.has(i) ? [v, ...longEdgeSplitPoints(points[i]!, points[i + 1]!).map(added)] : [v]));
}

/** 輪郭に近い極の側。地図の上で狭いほうの土地になる側で、同じ広さなら北。 */
function nearerPole(points: readonly WorldCoordinate[]): PoleSide {
  const north = circlingRing(points, POLE_SIDE.North);
  if (!isReadableRing(north)) return POLE_SIDE.North;
  const deg2 = (outer: CirclingRing): number => worldAreaDeg2([{ outer, holes: [] }]);
  return deg2(circlingRing(points, POLE_SIDE.South)) < deg2(north) ? POLE_SIDE.South : POLE_SIDE.North;
}

/** 一周の輪郭を確定できない理由。確定できるなら null。 */
export function circlingProblem(ring: CirclingRing): CirclingProblem | null {
  if (ring.points.some((p) => isPole(quantizeCoordinate(p)))) return CIRCLING_PROBLEM.PolePoint;
  const [a, b] = ring.points;
  if (ring.points.length === 2 && samePointAcrossSeam({ ...a!, lat: 0 }, { ...b!, lat: 0 })) {
    return CIRCLING_PROBLEM.SameLongitude;
  }
  const flaws = circlingFlaws(ring);
  return flaws === undefined || flaws.crossings > 0 || flaws.zeroLength > 0 ? CIRCLING_PROBLEM.SelfIntersecting : null;
}

export const oppositeSide = (side: PoleSide): PoleSide =>
  side === POLE_SIDE.North ? POLE_SIDE.South : POLE_SIDE.North;

/**
 * 3 点以上で一周した輪の最初の点に `at` が `reachDeg` 度以内で重なるなら、最初の点を、最後の点から短いほうでつながる
 * 周で返す。ここを押すのは輪を閉じる操作なので、点を足さない。
 */
export function firstPointWithin(
  points: readonly WorldCoordinate[],
  at: WorldCoordinate,
  reachDeg: number,
): WorldCoordinate | null {
  if (points.length < 3 || !circlesAsDrawn(points)) return null;
  const first = placedShortWay(points.at(-1)!, points[0]!);
  const near = placedShortWay(first, at);
  return Math.hypot(near.lon - first.lon, near.lat - first.lat) <= reachDeg ? first : null;
}

/**
 * 連続の経度で、同じ場所を同じ周で通るか。描いた形の右の端と左の端は、同じ場所を別の周で通る（B665）。同じ頂点に吸着しても
 * 別の点なので、2 つ目は頂点を共有しない点として置く。
 */
export const onSameTurn = (a: WorldCoordinate, b: WorldCoordinate): boolean => Math.abs(a.lon - b.lon) < LONGITUDE_PERIOD / 2;

/** 最初の点を押して閉じた直後の 1 回の配置で、点の数が `from` から `to` になったこと。角も足すと、1 回で 2 つ増える。 */
export interface PlacementAfterFirst {
  readonly from: number;
  readonly to: number;
}

/**
 * 点が `count` 個ある作図から、最後の 1 回の配置を取り消した後の、点の数と、最初の点を押した直後の印。最初の点を押した直後の
 * 配置なら、足した角も一緒に戻し、押した直後の状態にする（B665）。点が無いときは呼ばない。
 */
export function undonePlacement(count: number, afterFirst: readonly PlacementAfterFirst[]): {
  readonly count: number;
  readonly returnedToFirst: boolean;
  readonly afterFirst: readonly PlacementAfterFirst[];
} {
  const last = afterFirst.at(-1);
  return last?.to === count
    ? { count: last.from, returnedToFirst: true, afterFirst: afterFirst.slice(0, -1) }
    : { count: count - 1, returnedToFirst: false, afterFirst };
}

/**
 * 最初の点を押して一周した輪を閉じた後に、続けて `next` を置くときの、最初の点と同じ場所の角。地図の左右の端まで描く形では、
 * 右の端の角が、左の端の最初の点と同じ場所になる（B665）。`next` が最後の点と最初の点の間なら、海岸線に点を足す操作なので null。
 * 最後の点がもう最初の点と同じ場所にあるときも null。
 */
export function cornerAtFirst(points: readonly WorldCoordinate[], next: WorldCoordinate): WorldCoordinate | null {
  const [first, last] = [points[0], points.at(-1)];
  if (first === undefined || last === undefined || samePointAcrossSeam(first, last)) return null;
  const corner = placedShortWay(last, first);
  const toFirst = corner.lon - last.lon;
  const toNext = placedShortWay(last, next).lon - last.lon;
  const between = toNext * toFirst > 0 && Math.abs(toNext) < Math.abs(toFirst);
  return between && !isPole(next) ? null : corner;
}
