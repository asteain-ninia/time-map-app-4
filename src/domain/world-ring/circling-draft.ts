// 作図の点の並びから、世界を一周する輪郭を読む（FR-07、技術方針 §6.27）。面の追加と、穴・飛び地の追加が使う。確定・仮の
// 描画・案内の文は、同じ {@link readCirclingDraft} の答えを使う。
//
// 3 点以上は、置いた点を短いほうでつないで閉じると世界を一周するかで決める。極に点がある輪は一周と読まない。極へは最後の
// 点からまっすぐ向かい、極の線を通って閉じるので、普通の輪郭になる（`pole-corner.ts`）。1〜2 点は形から決まらないので、利用者が
// 一周と決めたときだけ一周と読む。1 点の輪（緯度の円）と 2 点の輪は、そのまま記録できるので点を足さない。

import type { WorldCoordinate } from '../coordinate';
import { closingEdgeCirclesWorld, longEdgeSplitPoints, longEdgeStartIndexes, placedShortWay } from '../geo/long-edge';
import { LONGITUDE_PERIOD, samePointAcrossSeam, unwrapRing } from '../geo/seam';
import { quantizeCoordinate } from '../geometry/quantize';
import { POLE_SIDE, type PoleSide } from '../ring';
import { alignedOrder, isPole } from './pole-corner';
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
 * 3 点以上で一周した輪の最初の点に `at` が `reachDeg` 度以内で重なるなら、最初の点を、最後の点から短い方向でつながる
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

/** 並びの最後の点が吸着した頂点を、前の点がもう使っているときの、2 つの点の関わり。 */
export const VERTEX_REUSE = {
  /** 同じ周で、同じ頂点をもう一度通る。1 つの輪は同じ頂点を 2 回引けないので、置けない（FR-32）。 */
  SameTurn: 'same-turn',
  /** 別の周で通る、右の端と左の端の角（B665）。頂点を共有しない点として置ける。 */
  OtherTurn: 'other-turn',
} as const;

export type VertexReuse = (typeof VERTEX_REUSE)[keyof typeof VERTEX_REUSE];

/**
 * 連続した経度で並べた `points` の最後の点が吸着した頂点を、それより前の点が使っているか。`uses` は、指定した番号の
 * 点がその頂点を使っているかを返す。使っていなければ null。間に極の点があれば、別の周とみなす。極はどの経度にも
 * 存在するため、極を通って同じ場所へ戻る線は、世界を一周した線である可能性がある。どちらかは、後続の点で決まる。
 */
export function vertexReuseOf(points: readonly WorldCoordinate[], uses: (index: number) => boolean): VertexReuse | null {
  const last = points.length - 1;
  const used = points.flatMap((_, i) => (i < last && uses(i) ? [i] : []));
  if (used.length === 0) return null;
  const sameTurn = (i: number): boolean =>
    onSameTurn(points[i]!, points[last]!) && !points.slice(i + 1, last).some(isPole);
  return used.some(sameTurn) ? VERTEX_REUSE.SameTurn : VERTEX_REUSE.OtherTurn;
}

/** 同じ場所の 2 点が、連続した経度の上でも同じ周にあるか。 */
const onSameTurn = (a: WorldCoordinate, b: WorldCoordinate): boolean => Math.abs(a.lon - b.lon) < LONGITUDE_PERIOD / 2;

/**
 * 最初の点を押して輪を閉じた記録。`at` は、押したときの点の数。`corner` は、続けて点を置いたときに角になる点。null
 * のときは、吸着を切って最初の点のすぐ横に置いた `at` 個目の点で、それより前に押した所を角にしない。
 */
export interface FirstPress<P> {
  readonly at: number;
  readonly corner: P | null;
}

/** 最初の点を押したことを `presses` に足す。押せるのは、世界を一周した並びだけ（{@link firstPointWithin}）。 */
export const pressedFirst = <P>(presses: readonly FirstPress<P>[], at: number, corner: P): readonly FirstPress<P>[] =>
  [...pressesWithin(presses, at - 1), { at, corner }];

/**
 * 吸着を切って最初の点のすぐ横に点を置くことを `presses` に足す。`count` は、置く前の点の数。その点が輪の端なので、前に最初の
 * 点を押した所は角でない。
 */
export const placedBesideFirst = <P>(presses: readonly FirstPress<P>[], count: number): readonly FirstPress<P>[] =>
  presses.length === 0 ? presses : [...presses, { at: count + 1, corner: null }];

/** 点を `count` 個に戻した後も残る、最初の点を押したこと。 */
export const pressesWithin = <P>(presses: readonly FirstPress<P>[], count: number): readonly FirstPress<P>[] =>
  presses.every(({ at }) => at <= count) ? presses : presses.filter(({ at }) => at <= count);

/**
 * 置いた点の並びに、最初の点を押した所の角を足した並び（B665。技術方針 §6.27）。地図の左右の端まで描く形では、右の端の角が、
 * 左の端の最初の点と同じ場所になる。確定・仮の線・知らせは、どれもこの並びを読む。
 *
 * 押したことが角なのか、輪を閉じただけなのかは、置いた点の全部で決める。角なしの並びが世界を一周するなら、閉じただけで、後の
 * 点は海岸線に足した点である。一周しないなら、折り返したか極に触れた形で、押した所は角である。何度も押したら、最後に押した
 * ときだけを見る。押すたびに、それまでの並びは一周しているので、前に押した所は角でない。
 */
export function withFirstCorner<P extends Placed>(vertices: readonly P[], presses: readonly FirstPress<P>[]): readonly P[] {
  const press = presses.at(-1);
  if (press === undefined || press.corner === null || press.at >= vertices.length) return vertices;
  const points = vertices.map((v) => v.coordinate);
  if (circlesAsDrawn(points)) return vertices;
  // 隣の点がもう最初の点と同じ場所にあれば、その点が角である。
  if ([press.at - 1, press.at].some((i) => samePointAcrossSeam(points[i]!, points[0]!))) return vertices;
  return continueFrom(vertices.slice(0, press.at), [press.corner, ...vertices.slice(press.at)]);
}

/** 角を入れたり除いたりしたところから、置き直したときと同じ周でつなぐ。 */
function continueFrom<P extends Placed>(head: readonly P[], rest: readonly P[]): readonly P[] {
  let previous = head.at(-1)?.coordinate;
  return [...head, ...rest.map((v) => ({ ...v, coordinate: (previous = placedShortWay(previous, v.coordinate)) }))];
}

/**
 * 極を通って最初の点へ戻った後に続けて描いたとき、その点が左右の端の別の角かどうかを判定し直す。極を押した
 * 経度によらず、確定時と同じく両隣の経線に極の点をそろえてから、最初の点と同じ周の点だけを除く。置いた点は
 * 残しておくので、さらに点を置いて一周すれば、端の角として使える。
 */
function withoutPoleClosures<P extends Placed>(vertices: readonly P[]): readonly P[] {
  const first = vertices[0]?.coordinate;
  if (first === undefined || isPole(first)) return vertices;
  const pole = vertices.findIndex((v) => isPole(v.coordinate));
  if (pole < 0) return vertices;
  const repeatsFirst = (i: number): boolean =>
    i >= 3 && i > pole && i < vertices.length - 1 && samePointAcrossSeam(vertices[i]!.coordinate, first);
  if (!vertices.some((_, i) => repeatsFirst(i))) return vertices;
  const points = vertices.map((v) => v.coordinate);
  const order = alignedOrder(points);
  if (order === undefined) return vertices;
  const indices = order === 'aligned' ? points.map((_, i) => i) : order;
  const ring = unwrapRing(indices.map((p) => typeof p === 'number' ? points[p]! : p));
  const start = ring[indices.indexOf(0)]!;
  // 極の点は増減し、並びの始まりも変わる。極でない点は元の番号で引ける。
  const closed = new Set<number>();
  indices.forEach((index, i) => {
    if (typeof index === 'number' && repeatsFirst(index) && onSameTurn(ring[i]!, start)) closed.add(index);
  });
  if (closed.size === 0) return vertices;
  return continueFrom([], vertices.filter((_, i) => !closed.has(i)));
}

/**
 * 輪を閉じるために最初の点と同じ場所に置いた点を除く。世界を一周する並びの末尾は {@link readCirclingDraft} が除く。
 */
export function withoutClosingPoint<P extends Placed>(vertices: readonly P[]): readonly P[] {
  let count = vertices.length;
  while (count > 3 && samePointAcrossSeam(vertices[count - 1]!.coordinate, vertices[0]!.coordinate)) count -= 1;
  if (count < vertices.length && circlesAsDrawn(vertices.map((v) => v.coordinate))) return vertices;
  return withoutPoleClosures(count === vertices.length ? vertices : vertices.slice(0, count));
}

/** `next` は、次の点を置いた後の並び。次の点を除いた並びを返す。次の点が輪を閉じるなら、同じ場所に先に置いた点も除く。 */
export function beforeNextPoint<P extends Placed>(next: readonly P[]): readonly P[] {
  if (next.length > 1 && samePointAcrossSeam(next.at(-1)!.coordinate, next[0]!.coordinate)) {
    return withoutClosingPoint(next.slice(0, -1));
  }
  return withoutPoleClosures(next).slice(0, -1);
}
