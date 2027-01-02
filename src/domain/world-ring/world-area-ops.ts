// 世界を一周する輪のある面の、和・差・共通部分と、線での分割。
//
// 2 つの面を何周分も並べたふつうの多角形にして（./world-ring）、集合演算に渡す。結果から
// 1 周分の境だけを取り、360 度ずれた同じ点をつないで輪をたどり直す。たどって経度が 360 度進めば
// 一周の輪、進まなければふつうの輪になる。極の線の上の点は全部 1 つの点とみなし、極の線に沿う辺は
// 捨てる。
//
// 結果の点は、元の頂点・交点・半周以上の辺を分ける点だけ（{@link fillLongEdges}）。頂点の番号は、
// 呼び出し側が座標で引く（`piece-vertices.ts` の `pieceVertexIds`）。
//
// 分割では、面の中を通る線を両向きの辺として足してたどる。線の両側が別の輪になる。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { finishProcessSteps } from '../finish-steps';
import { gridInteriorParameter } from '../geo/grid-edge';
import { longEdgeSplitPoints, longEdgeStartIndexes } from '../geo/long-edge';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { LONGITUDE_PERIOD, samePointKey, storedCoordinate } from '../geo/seam';
import { BOOLEAN_OP, difference, intersection, isOk, settledCut, settledDifference, settledIntersection, union, type BooleanOp } from '../geometry/boolean-ops';
import { insertBoundaryVertices } from '../geometry/insert-boundary-vertices';
import { locatePointInMultiPolygon, POINT_LOCATION, segmentRelation, SEGMENT_RELATION, segmentsIntersect } from '../geometry/predicates';
import { quantizeCoordinate, QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import { parentsByContainment, RING_CONTAINMENT } from '../geometry/ring-relation';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { POLE_SIDE } from '../ring';
import { alongMeridian, isPole, isPoleLineEdge } from './pole-corner';
import {
  circlingCourse,
  circlingRing,
  developedRing,
  exactCellAreaX2,
  locateCell,
  operandArea,
  ordinaryRing,
  pointsOf,
  UnreadableRingError,
  WORLD_RING_KIND,
  worldRingContainment,
  WHOLE_WORLD_RING,
  type CirclingRing,
  type WorldArea,
  type WorldRing,
} from './world-ring';

export const WORLD_AREA_FAILURE = {
  /** 集合演算が断ったか、結果の境界を輪につなげなかった。 */
  Calculation: 'calculation',
  /** 輪か線が読めない（一周しない、ちょうど 180 度の辺がある、など）。 */
  Unreadable: 'unreadable',
  /** 線が面を 2 つ以上に分けない（分割だけ）。 */
  NotDivided: 'not-divided',
} as const;
export type WorldAreaFailure = (typeof WORLD_AREA_FAILURE)[keyof typeof WORLD_AREA_FAILURE];

export type WorldAreaResult =
  | { readonly ok: true; readonly area: WorldArea }
  | { readonly ok: false; readonly reason: WorldAreaFailure };

const failed = (reason: WorldAreaFailure): WorldAreaResult => ({ ok: false, reason });

/** 計算の途中で、結果を書けないと分かったときの例外。この中だけでスローしてキャッチする。 */
class Unwritable extends Error {
  constructor(readonly reason: WorldAreaFailure) {
    super(reason);
  }
}

const TURN = LONGITUDE_PERIOD * QUANTIZE_SCALE;
const POLE = 90 * QUANTIZE_SCALE;
const modTurn = (cells: number): number => ((cells % TURN) + TURN) % TURN;

/** 格子の整数の点と辺。辺は、土地を左に見て進む。`to` の経度は `from` から続く。 */
interface Cell {
  readonly lon: number;
  readonly lat: number;
}
interface Edge {
  readonly from: Cell;
  readonly to: Cell;
}

const cellOf = (p: WorldCoordinate): Cell => ({ lon: toCell(p.lon), lat: toCell(p.lat) });
const degreesOf = (c: Cell): WorldCoordinate => createCoordinate(c.lon / QUANTIZE_SCALE, c.lat / QUANTIZE_SCALE);
/** 同じ点なら同じ文字列。経度は 1 周の違いを同じとみなし、極は経度によらず 1 点。 */
const nodeOf = ({ lon, lat }: Cell): string =>
  Math.abs(lat) === POLE ? (lat > 0 ? 'N' : 'S') : `${String(modTurn(lon))},${String(lat)}`;
const isPoleNode = (node: string): boolean => node === 'N' || node === 'S';
/** 符号付きの面積の 2 倍（反時計回りが正）。桁が落ちないよう、最初の点からの差で計算する。 */
const signedArea = (cells: readonly Cell[]): number =>
  planarRingSignedAreaX2(cells.map((c) => ({ lon: c.lon - cells[0]!.lon, lat: c.lat - cells[0]!.lat })));
const pointKey = (p: WorldCoordinate): string => (isPole(p) ? (p.lat > 0 ? 'N' : 'S') : samePointKey(p));

type Vector = readonly [bigint, bigint];
const vector = (from: Cell, to: Cell): Vector => [BigInt(to.lon - from.lon), BigInt(to.lat - from.lat)];
const cross = (a: Vector, b: Vector): bigint => a[0] * b[1] - a[1] * b[0];

/**
 * `base` から時計回りに `v` までの角。0: 半回転未満、1: ちょうど半回転、2: 半回転より大きい、3:
 * 1 回転。
 */
function clockwiseClass(base: Vector, v: Vector): number {
  const turn = cross(base, v);
  if (turn !== 0n) return turn < 0n ? 0 : 2;
  return base[0] * v[0] + base[1] * v[1] < 0n ? 1 : 3;
}

function clockwiseOrder(base: Vector, u: Vector, v: Vector): number {
  const byClass = clockwiseClass(base, u) - clockwiseClass(base, v);
  if (byClass !== 0) return byClass;
  const turn = cross(u, v);
  return turn < 0n ? -1 : turn > 0n ? 1 : 0;
}

/**
 * 辺 `arriving` の先で、次に進む辺。土地は左にあるので、来た向きから時計回りに探す。極では、
 * 土地の側の極の線に沿って（北極なら西、南極なら東へ）進み、最初に極を出る辺を選ぶ。
 */
function nextEdge(arriving: Edge, leaving: readonly Edge[]): Edge {
  if (leaving.length === 1) return leaving[0]!;
  const back = vector(arriving.to, arriving.from);
  const north = arriving.to.lat === POLE;
  if (Math.abs(arriving.to.lat) !== POLE) {
    return [...leaving].sort((a, b) => clockwiseOrder(back, vector(a.from, a.to), vector(b.from, b.to)))[0]!;
  }
  const along: Vector = [north ? 1n : -1n, 0n];
  const distance = (edge: Edge): number => {
    const around = north ? modTurn(arriving.to.lon - edge.from.lon) : modTurn(edge.from.lon - arriving.to.lon);
    return around === 0 && clockwiseClass(back, vector(edge.from, edge.to)) !== 0 ? TURN : around;
  };
  return [...leaving].sort(
    (a, b) => distance(a) - distance(b) || clockwiseOrder(along, vector(a.from, a.to), vector(b.from, b.to)),
  )[0]!;
}

/** 全部の辺を、境を 1 周する列に分ける。入る辺と出る辺の数が合わない点があれば undefined。 */
function walkEdges(edges: readonly Edge[]): Edge[][] | undefined {
  const leaving = new Map<string, Edge[]>();
  const balance = new Map<string, number>();
  for (const edge of edges) {
    const from = nodeOf(edge.from);
    const to = nodeOf(edge.to);
    leaving.set(from, [...(leaving.get(from) ?? []), edge]);
    balance.set(from, (balance.get(from) ?? 0) + 1);
    balance.set(to, (balance.get(to) ?? 0) - 1);
  }
  for (const count of balance.values()) if (count !== 0) return undefined;
  const used = new Set<Edge>();
  const walks: Edge[][] = [];
  for (const start of edges) {
    if (used.has(start)) continue;
    const walk: Edge[] = [];
    for (let edge = start; !used.has(edge); edge = nextEdge(edge, leaving.get(nodeOf(edge.to))!)) {
      used.add(edge);
      walk.push(edge);
    }
    walks.push(walk);
  }
  return walks;
}

/** 同じ点を 2 度通る列を、その点で分ける。1 つの輪は同じ頂点を 2 回使えないため。 */
function splitAtRepeats(walk: readonly Edge[]): Edge[][] {
  const loops: Edge[][] = [];
  const stack: Edge[] = [];
  const at = new Map<string, number>();
  for (const edge of walk) {
    const node = nodeOf(edge.from);
    const seen = at.get(node);
    if (seen !== undefined) {
      const loop = stack.splice(seen);
      for (const passed of loop) at.delete(nodeOf(passed.from));
      loops.push(loop);
    }
    at.set(node, stack.length);
    stack.push(edge);
  }
  loops.push(stack);
  return loops;
}

/** 土地を左に見て進む輪 1 つ。 */
interface Loop {
  readonly ring: WorldRing;
  /** 土地を外から囲む輪か。偽なら穴。一周の輪では、土地が北側にあるか。 */
  readonly bounds: boolean;
}

/** 輪の点を、元の頂点の座標（あれば実体のまま）か、保存する座標に直す。 */
type Stored = (point: WorldCoordinate) => WorldCoordinate;

function storedFrom(originals: readonly WorldCoordinate[]): Stored {
  const byKey = new Map<string, WorldCoordinate>();
  for (const point of originals) {
    const key = pointKey(point);
    if (!byKey.has(key)) byKey.set(key, point);
  }
  return (point) => byKey.get(pointKey(point)) ?? storedCoordinate(point);
}

/** 半周以上の辺を分ける点を足す（{@link longEdgeSplitPoints}）。 */
function fillLongEdges(points: GeoRing, closed: boolean): GeoRing {
  const long = new Set(longEdgeStartIndexes(points, closed));
  if (long.size === 0) return points;
  return insertBoundaryVertices(points, (a, b, i) =>
    long.has(i)
      ? longEdgeSplitPoints(a, b).map((coordinate) => ({ coordinate, parameter: Math.abs(coordinate.lon - a.lon) }))
      : [],
  );
}

/** 列を連続した経度に直したもの。`turns` は 1 回りで進む周の数（東が正）。0 ならふつうの輪。 */
interface Course {
  readonly points: GeoRing;
  readonly turns: number;
}

function courseOf(edges: readonly Edge[]): Course | undefined {
  const poleAt = edges.findIndex(({ from }) => isPoleNode(nodeOf(from)));
  const advance = edges.reduce((sum, { from, to }) => sum + to.lon - from.lon, 0);
  if (poleAt < 0 && advance !== 0 && Math.abs(advance) !== TURN) throw new Unwritable(WORLD_AREA_FAILURE.Calculation);
  const ordered = poleAt <= 0 ? edges : [...edges.slice(poleAt), ...edges.slice(0, poleAt)];
  const first = ordered[0]!.from;
  let lon = first.lon;
  const cells: Cell[] = [];
  ordered.forEach(({ from, to }, i) => {
    cells.push({ lon, lat: from.lat });
    lon += to.lon - from.lon;
    if (Math.abs(to.lat) !== POLE) return;
    // 極に着いたら、次に出る経度まで極の線に沿って進む。最初の極へ戻る分は、閉じる辺が担う。
    cells.push({ lon, lat: to.lat });
    const next = ordered[i + 1]?.from.lon;
    if (next !== undefined) lon += to.lat > 0 ? -modTurn(lon - next) : modTurn(next - lon);
  });
  if (poleAt < 0 && advance !== 0) {
    // 1 周ちょうどの列。終わりの点も含める。
    cells.push({ lon, lat: first.lat });
    return { points: cells.map(degreesOf), turns: Math.sign(advance) };
  }
  return signedArea(cells) === 0 ? undefined : { points: cells.map(degreesOf), turns: 0 };
}

function circlingLoop({ points, turns }: Course, stored: Stored): Loop {
  const written = (course: GeoRing): CirclingRing =>
    circlingRing(course.slice(0, -1).map(stored), turns > 0 ? POLE_SIDE.North : POLE_SIDE.South);
  // 書いた点の並びを読み直して、同じ辺になるかを確かめる。1〜2 点の輪は半周以上の辺を持てるので、
  // 長さでは決めない。
  const edgeSet = (course: GeoRing): string =>
    course.slice(1).map((to, i) => undirected({ from: cellOf(course[i]!), to: cellOf(to) })).sort().join('|');
  const reads = (course: GeoRing): boolean => {
    const again = circlingCourse(written(course));
    return again !== undefined && edgeSet(again) === edgeSet(course);
  };
  // 3 点以上で半周以上の辺が無い並びは、短いほうでつなぐとそのまま元へ戻る。
  if (points.length > 3 && longEdgeStartIndexes(points, false).length === 0) return { ring: written(points), bounds: turns > 0 };
  const course = reads(points) ? points : fillLongEdges(points, false);
  if (!reads(course)) throw new Unwritable(WORLD_AREA_FAILURE.Calculation);
  return { ring: written(course), bounds: turns > 0 };
}

function ordinaryLoop({ points }: Course, stored: Stored): Loop {
  const bounds = signedArea(points.map(cellOf)) > 0;
  // 極に触れる所は、両隣の経線の上の極の点に開いて書く（./pole-corner）。
  const written = fillLongEdges(points, true).map((p) => (isPole(p) ? storedCoordinate(p) : stored(p)));
  // 1 目盛りしか離れていない 2 本の長い辺は、分ける点が同じになる。同じ頂点を 2 回使う輪は
  // 書けない。
  const coast = written.filter((p) => !isPole(p));
  if (new Set(coast.map(pointKey)).size < coast.length) throw new Unwritable(WORLD_AREA_FAILURE.Calculation);
  return { ring: ordinaryRing(written), bounds };
}

/** 輪の、地図の平面での内側の広さ（度の 2 乗）。 */
const innerDeg2 = (ring: WorldRing): number => Math.abs(planarRingSignedAreaX2(developedRing(ring))) / 2;

const flipped = (ring: CirclingRing): CirclingRing => ({
  ...ring,
  poleSide: ring.poleSide === POLE_SIDE.North ? POLE_SIDE.South : POLE_SIDE.North,
});

const holds = (outer: WorldRing, inner: WorldRing): boolean =>
  worldRingContainment(outer, inner) === RING_CONTAINMENT.Within;

/**
 * 計算の前の一周の輪。{@link southIsOuter} が、どちらを外周にするかを決めるのに使う。
 * ふつうの輪は数えない。
 */
export interface PriorRings {
  readonly outers: readonly WorldRing[];
  readonly holes: readonly WorldRing[];
}

const isCircling = ({ kind }: WorldRing): boolean => kind === WORLD_RING_KIND.Circling;
const priorRingsOf = (area: WorldArea): PriorRings => ({
  outers: area.map(({ outer }) => outer).filter(isCircling),
  holes: area.flatMap(({ holes }) => holes).filter(isCircling),
});

/**
 * 土地が 2 つの一周の輪に挟まれるとき、南側の `south` を外周にするか。元の外周の頂点を多く
 * 持つほうを外周にする（`promotion/ring-identity.ts` と同じ考え方）。同じなら、元の穴の頂点を
 * 多く持つほうを穴にする。それでも決まらなければ、赤道に近いほうを外周にする。
 */
export function southIsOuter(south: WorldRing, north: WorldRing, prior: PriorRings): boolean {
  const inherited = (ring: WorldRing, from: readonly WorldRing[]): number => {
    const own = new Set(ring.points.map(pointKey));
    return Math.max(0, ...from.map(({ points }) => new Set(points.map(pointKey).filter((key) => own.has(key))).size));
  };
  const reach = (ring: WorldRing): number =>
    ring.points.reduce((sum, p) => sum + Math.abs(p.lat), 0) / ring.points.length;
  return (
    inherited(south, prior.outers) - inherited(north, prior.outers) ||
    inherited(north, prior.holes) - inherited(south, prior.holes) ||
    reach(north) - reach(south)
  ) >= 0;
}

/**
 * 輪を面に組み立てる。一周の輪は並ぶ順から外周と穴を決め、ふつうの穴は入れ子で持ち主を決める。
 *
 * 一周の線が無いのに持ち主の無い穴があれば、その外側は全部土地なので、外周は世界の全部になる。
 * そのとき、ほかの面はどれも、持ち主の無い穴の中にある。違えば計算の誤りなので、書けないとする。
 */
function assemble(loops: readonly Loop[], prior: PriorRings): WorldArea {
  const pieces: { readonly outer: WorldRing; readonly holes: WorldRing[] }[] = [];
  // 一周の輪は交わらないので、北側の面積の大きい順に並べると、南から北の順になる。分割で同じ線の
  // 両側が土地のときは、南の土地を閉じる輪を先にする。同じ線でも、始点と向きで面積の誤差が
  // 違うので、先に計算した面積を両方に使う。
  const northOfLine = new Map<string, number>();
  const northDeg2 = (ring: CirclingRing): number => {
    const line = ring.points.map(pointKey).sort().join(' ');
    const north = northOfLine.get(line) ?? innerDeg2({ ...ring, poleSide: POLE_SIDE.North });
    northOfLine.set(line, north);
    return north;
  };
  const circles = loops
    .flatMap(({ ring, bounds }) =>
      ring.kind === WORLD_RING_KIND.Circling
        ? [{ ring, bounds, north: northDeg2(ring) }]
        : [])
    .sort((a, b) => b.north - a.north || Number(a.bounds) - Number(b.bounds));
  let south: CirclingRing | undefined;
  circles.forEach(({ ring, bounds }, i) => {
    if (bounds ? south !== undefined : south === undefined && i > 0) {
      throw new Unwritable(WORLD_AREA_FAILURE.Calculation);
    }
    if (bounds) south = ring;
    else if (south === undefined) pieces.push({ outer: ring, holes: [] });
    else {
      pieces.push(southIsOuter(south, ring, prior)
        ? { outer: south, holes: [flipped(ring)] }
        : { outer: ring, holes: [flipped(south)] });
      south = undefined;
    }
  });
  if (south !== undefined) pieces.push({ outer: south, holes: [] });
  const ordinary = loops.filter(({ ring }) => ring.kind === WORLD_RING_KIND.Ordinary);
  for (const { ring, bounds } of ordinary) if (bounds) pieces.push({ outer: ring, holes: [] });
  const holes = ordinary.flatMap(({ ring, bounds }) => (bounds ? [] : [ring]));
  const circlingHoles = pieces.map((piece) => [...piece.holes]);
  const rings = [...pieces.map(({ outer }) => outer), ...holes];
  const parents = holes.length === 0 ? [] : parentsByContainment(
    rings.map((ring, i) => ({ isOuter: i < pieces.length, size: innerDeg2(ring) })),
    (outer, inner) =>
      // 同じ線を使う外周（切り抜いた面）は、その穴の持ち主ではない。
      outer < pieces.length &&
      holds(rings[outer]!, rings[inner]!) &&
      !(rings[outer]!.kind === WORLD_RING_KIND.Ordinary && holds(rings[inner]!, rings[outer]!)) &&
      !circlingHoles[outer]!.some((hole) => holds(hole, rings[inner]!)),
  );
  const unowned: WorldRing[] = [];
  holes.forEach((hole, i) => {
    const parent = parents[pieces.length + i];
    (parent === undefined ? unowned : pieces[parent]!.holes).push(hole);
  });
  if (unowned.length === 0) return pieces;
  if (circles.length > 0 || !pieces.every(({ outer }) => unowned.some((hole) => holds(hole, outer)))) {
    throw new Unwritable(WORLD_AREA_FAILURE.Calculation);
  }
  return [{ outer: WHOLE_WORLD_RING, holes: unowned }, ...pieces];
}

function areaFromEdges(
  edges: readonly Edge[],
  originals: readonly WorldCoordinate[],
  prior: PriorRings,
): WorldArea | undefined {
  const walks = walkEdges(edges);
  if (walks === undefined) return undefined;
  const stored = storedFrom(originals);
  const courses = walks.flatMap(splitAtRepeats).flatMap((loop) => courseOf(loop) ?? []);
  return assemble(courses.map((course) => (course.turns === 0 ? ordinaryLoop : circlingLoop)(course, stored)), prior);
}

/** 1 周分の辺を取る範囲の西の端（度）。 */
const WINDOW_WEST = -180;
/** 集合演算へ渡す経度の範囲。辺は、東へも西へも 1 周近くまで続くことがある。 */
const DEVELOPED = { west: WINDOW_WEST - LONGITUDE_PERIOD, east: WINDOW_WEST + 2 * LONGITUDE_PERIOD } as const;

/** 辺の途中にある点を、辺に沿った順で返す。`near` なら、1 目盛り以内の点も含める。 */
type PointsAlong = (edge: Edge, near: boolean) => Cell[];

/** 点が辺から 1 目盛り以内にあり、両端からは 1 目盛りより離れていれば、始点からの距離。 */
function nearParameter({ from, to }: Edge, p: Cell): number | undefined {
  const [dLon, dLat] = [to.lon - from.lon, to.lat - from.lat];
  const [x, y] = [p.lon - from.lon, p.lat - from.lat];
  const length = Math.hypot(dLon, dLat);
  const at = (x * dLon + y * dLat) / length;
  return at > 1 && at < length - 1 && Math.abs(dLon * y - dLat * x) <= length ? at : undefined;
}

function pointsAlong(points: readonly WorldCoordinate[]): PointsAlong {
  const unique = new Map(points.filter((p) => !isPole(p)).map((p) => {
    const cell = { lon: modTurn(toCell(p.lon)), lat: toCell(p.lat) };
    return [nodeOf(cell), cell];
  }));
  const cells = [...unique.values()].sort((a, b) => a.lon - b.lon);
  /** `lon` 以上の最初の点の番号。 */
  const firstFrom = (lon: number): number => {
    let low = 0;
    let high = cells.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (cells[middle]!.lon < lon) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return (edge, near) => {
    const { from, to } = edge;
    const margin = near ? 1 : 0;
    const west = Math.min(from.lon, to.lon) - margin;
    const east = Math.max(from.lon, to.lon) + margin;
    const hits: { readonly cell: Cell; readonly at: number }[] = [];
    for (let turn = Math.floor(west / TURN); turn * TURN <= east; turn += 1) {
      for (let i = firstFrom(west - turn * TURN); i < cells.length; i += 1) {
        const cell = { lon: cells[i]!.lon + turn * TURN, lat: cells[i]!.lat };
        if (cell.lon > east) break;
        const at = near ? nearParameter(edge, cell) : gridInteriorParameter(from, to, cell);
        if (at !== undefined) hits.push({ cell, at: Number(at) });
      }
    }
    return hits.sort((a, b) => a.at - b.at).map(({ cell }) => cell);
  };
}

/**
 * 結果から、1 周分の辺を、土地を左に見る向きで取り出す。
 *
 * 集合演算は一直線の途中の点を消し、どれを消すかは周ごとに違う。1 周分を取る前に、
 * 消えた元の頂点を全部の周に戻してそろえる。
 */
function boundaryEdges(area: GeoMultiPolygon, along: PointsAlong, near: boolean): Edge[] {
  const from0 = toCell(WINDOW_WEST);
  const edges: Edge[] = [];
  for (const polygon of area) {
    polygon.forEach((ring, index) => {
      const cells = ring.map(cellOf);
      if ((signedArea(cells) > 0) !== (index === 0)) cells.reverse();
      cells.forEach((from, i) => {
        const to = cells[(i + 1) % cells.length]!;
        if (Math.abs(from.lat) === POLE && from.lat === to.lat) return;
        if (Math.max(from.lon, to.lon) < from0 || Math.min(from.lon, to.lon) >= from0 + TURN) return;
        let last = from;
        for (const next of [...along({ from, to }, near), to]) {
          if (last.lon >= from0 && last.lon < from0 + TURN) edges.push({ from: last, to: next });
          last = next;
        }
      });
    });
  }
  return matchedEnds(edges);
}

/**
 * 辺の途中にちょうどある相手の頂点を入れる。入れないと、斜めの辺に相手の角が接する箇所を、
 * 集合演算が誤差によって接していないと判定する。`restoreDroppedPoints` は 1 周分しか戻さないので、
 * ここでは使えない。
 */
function withPointsOnEdges(area: GeoMultiPolygon, along: PointsAlong): GeoMultiPolygon {
  return area.map((polygon) => polygon.map((ring) => ring.flatMap((p, i) =>
    [p, ...along({ from: cellOf(p), to: cellOf(ring[(i + 1) % ring.length]!) }, false).map(degreesOf)])));
}

/** 周ごとに交点の丸めが 1 目盛り違うと、辺がつながらない。隣の目盛りにある始点へ合わせる。 */
function matchedEnds(edges: readonly Edge[]): Edge[] {
  const starts = new Set(edges.map(({ from }) => nodeOf(from)));
  return edges.map((edge) => {
    if (starts.has(nodeOf(edge.to))) return edge;
    for (const dLon of [0, -1, 1]) {
      for (const dLat of [0, -1, 1]) {
        const to = { lon: edge.to.lon + dLon, lat: edge.to.lat + dLat };
        if (starts.has(nodeOf(to))) return { from: edge.from, to };
      }
    }
    return edge;
  });
}

/**
 * 同じ所を逆向きに通る辺の組を除く。1 目盛りしか離れていない 2 本の辺に同じ点を戻すと、
 * 間の土地が無くなるため。
 */
function withoutOpposites(edges: readonly Edge[]): Edge[] {
  const waiting = new Map<string, Edge[]>();
  const key = ({ from, to }: Edge): string => `${nodeOf(from)} ${nodeOf(to)} ${String(to.lon - from.lon)}`;
  for (const edge of edges) {
    if ((waiting.get(key(reversed(edge))) ?? []).pop() !== undefined) continue;
    waiting.set(key(edge), [...(waiting.get(key(edge)) ?? []), edge]);
  }
  return [...waiting.values()].flat();
}

const KERNEL = {
  [BOOLEAN_OP.Union]: union,
  [BOOLEAN_OP.Difference]: difference,
  [BOOLEAN_OP.Intersection]: intersection,
} as const;

const SETTLED = { [BOOLEAN_OP.Difference]: settledDifference, [BOOLEAN_OP.Intersection]: settledIntersection } as const;

/**
 * 2 つの面の和・差・共通部分。元の頂点は、そのままの座標で結果に残る。一直線の途中で消えた頂点も
 * 戻す。
 *
 * 差と共通部分は、集合演算が断ったら、格子の整数で組み直す
 * （`settledDifference`・`settledIntersection`）。斜めの海岸線に角が接する所で、丸めによって細い
 * 隙間ができ、断られることがあるため。差を使う側は、広さを確かめること。
 */
export const combineWorldAreas = (op: BooleanOp, a: WorldArea, b: WorldArea): WorldAreaResult =>
  finishProcessSteps(combineWorldAreasSteps(op, a, b));

/** {@link combineWorldAreas} を、途中で止められるように区切って進める。 */
export function* combineWorldAreasSteps(op: BooleanOp, a: WorldArea, b: WorldArea): Generator<void, WorldAreaResult, void> {
  try {
    return written(yield* combineSteps(op, a, b));
  } catch (error) {
    return refusalOf(error);
  }
}

/** 集合演算へ渡す 2 つの面と、結果へ戻す元の頂点。 */
interface Developed {
  readonly originals: readonly WorldCoordinate[];
  readonly along: PointsAlong;
  readonly operands: readonly [GeoMultiPolygon, GeoMultiPolygon];
}

function developedOperands(a: WorldArea, b: WorldArea): Developed {
  const originals = [...pointsOf(a), ...pointsOf(b)];
  const along = pointsAlong(originals);
  const developed = (area: WorldArea): GeoMultiPolygon => withPointsOnEdges(operandArea(area, DEVELOPED.west, DEVELOPED.east), along);
  return { originals, along, operands: [developed(a), developed(b)] };
}

function* combineSteps(op: BooleanOp, a: WorldArea, b: WorldArea): Generator<void, WorldArea | undefined, void> {
  const developed = developedOperands(a, b);
  const [subject, clip] = developed.operands;
  yield;
  const direct = KERNEL[op](subject, clip);
  const calculated = isOk(direct) || op === BOOLEAN_OP.Union ? direct : SETTLED[op](subject, clip);
  if (!isOk(calculated)) return undefined;
  return yield* areaOfCalculated(op, calculated.result, a, b, developed);
}

/** 集合演算の結果 `calculated` から、1 周分の面を組む。 */
function* areaOfCalculated(
  op: BooleanOp,
  calculated: GeoMultiPolygon,
  a: WorldArea,
  b: WorldArea,
  { originals, along }: Developed,
): Generator<void, WorldArea | undefined, void> {
  if (calculated.length === 0) return [];
  yield;
  const edges = boundaryEdges(calculated, along, false);
  yield;
  // 引く側の外周は、残る土地の外周ではない。
  const prior = priorRingsOf(op === BOOLEAN_OP.Difference ? a : [...a, ...b]);
  if (edges.length > 0) {
    // 丸めた交点のために、元の頂点が辺からわずかにずれることがある。輪につながらないときだけ、
    // 1 目盛り以内の点も戻す。
    return areaFromEdges(edges, originals, prior) ??
      areaFromEdges(withoutOpposites(boundaryEdges(calculated, along, true)), originals, prior);
  }
  // 境が 1 本も無ければ、全部が土地か、全部が海。
  const probe = createCoordinate(WINDOW_WEST + LONGITUDE_PERIOD / 2, 0);
  if (locatePointInMultiPolygon(probe, calculated) === POINT_LOCATION.Outside) return [];
  return [{ outer: WHOLE_WORLD_RING, holes: [] }];
}

/**
 * 面 `a` を、面 `b` の内側と外側（この順）に分ける。2 つの片が同じ切り口を同じ座標で持つように、
 * 共通部分と差を同じ計算で求める。度のままの計算でどちらかが失敗したら、両方を格子の整数で組み
 * 直す。片方だけを組み直すと、ほぼ平行な辺の交点が 1〜2 目盛り食い違う。差は組み直して
 * 求めることがあるので、使う側は広さを確かめること。
 */
export function cutWorldArea(a: WorldArea, b: WorldArea): readonly [WorldAreaResult, WorldAreaResult] {
  const ops = [BOOLEAN_OP.Intersection, BOOLEAN_OP.Difference] as const;
  try {
    const developed = developedOperands(a, b);
    const [subject, clip] = developed.operands;
    const direct = [intersection(subject, clip), difference(subject, clip)] as const;
    const calculated = direct.every(isOk) ? direct : settledCut(subject, clip);
    const side = (i: 0 | 1): WorldAreaResult => attempt(() => {
      const result = calculated[i];
      return isOk(result) ? finishProcessSteps(areaOfCalculated(ops[i], result.result, a, b, developed)) : undefined;
    });
    return [side(0), side(1)];
  } catch (error) {
    const refusal = refusalOf(error);
    return [refusal, refusal];
  }
}

const written = (area: WorldArea | undefined): WorldAreaResult =>
  area === undefined ? failed(WORLD_AREA_FAILURE.Calculation) : { ok: true, area };

/** 計算の途中で発生した例外を、処理の拒否を示す結果に変換する。このモジュールの例外でなければ、そのまま投げ直す。 */
function refusalOf(error: unknown): WorldAreaResult {
  if (error instanceof Unwritable) return failed(error.reason);
  if (error instanceof UnreadableRingError) return failed(WORLD_AREA_FAILURE.Unreadable);
  throw error;
}

function attempt(build: () => WorldArea | undefined): WorldAreaResult {
  try {
    return written(build());
  } catch (error) {
    return refusalOf(error);
  }
}

/** 面を集合演算に 1 度通す。東西の端に同じ点を 2 つ持つふつうの輪は、一周の輪になる。 */
export const normalizedWorldArea = (area: WorldArea): WorldAreaResult =>
  finishProcessSteps(normalizedWorldAreaSteps(area));

/** {@link normalizedWorldArea} を、途中で止められるように区切って進める。 */
export const normalizedWorldAreaSteps = (area: WorldArea): Generator<void, WorldAreaResult, void> =>
  combineWorldAreasSteps(BOOLEAN_OP.Union, area, []);

/** 分ける線。世界を一周する線は {@link CirclingRing} で渡す（`poleSide` は使わない）。 */
export type DividingLine =
  | { readonly points: readonly WorldCoordinate[]; readonly closed: boolean }
  | CirclingRing;

/** 線を、連続の経度の辺に直す。極の点の読み方は輪と同じ（./pole-corner）。 */
function lineEdges(line: DividingLine): Edge[] {
  if (!('closed' in line)) {
    const course = circlingCourse(line);
    if (course === undefined) throw new Unwritable(WORLD_AREA_FAILURE.Unreadable);
    const cells = course.map(cellOf);
    return cells.slice(1).map((to, i) => ({ from: cells[i]!, to }));
  }
  const points = line.points.map(quantizeCoordinate);
  const count = line.closed ? points.length : points.length - 1;
  const out: Edge[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    if (isPoleLineEdge(a, b)) continue;
    const ends = alongMeridian(a, b);
    if (ends === undefined) throw new Unwritable(WORLD_AREA_FAILURE.Unreadable);
    const from = cellOf(ends[0]);
    const end = cellOf(ends[1]);
    const to = { lon: end.lon - TURN * Math.round((end.lon - from.lon) / TURN), lat: end.lat };
    if (Math.abs(to.lon - from.lon) === TURN / 2) throw new Unwritable(WORLD_AREA_FAILURE.Unreadable);
    if (nodeOf(from) !== nodeOf(to)) out.push({ from, to });
  }
  return out;
}

const shifted = ({ from, to }: Edge, cells: number): Edge =>
  cells === 0 ? { from, to } : { from: { ...from, lon: from.lon + cells }, to: { ...to, lon: to.lon + cells } };

/** 2 本の辺が共有する点（`a` の周での値）。交点は格子に丸める。 */
function sharedPoints(a: Edge, b: Edge): Cell[] {
  const { relation, point } = segmentRelation(a.from, a.to, b.from, b.to);
  if (relation === SEGMENT_RELATION.Disjoint) return [];
  if (relation === SEGMENT_RELATION.Proper) {
    const at = segmentsIntersect(degreesOf(a.from), degreesOf(a.to), degreesOf(b.from), degreesOf(b.to)).point;
    return at === undefined ? [] : [cellOf(at)];
  }
  if (relation === SEGMENT_RELATION.Endpoint) return point === undefined ? [] : [point];
  const within = (p: Cell, { from, to }: Edge): boolean =>
    p.lon >= Math.min(from.lon, to.lon) && p.lon <= Math.max(from.lon, to.lon) &&
    p.lat >= Math.min(from.lat, to.lat) && p.lat <= Math.max(from.lat, to.lat);
  return [a.from, a.to].filter((p) => within(p, b)).concat([b.from, b.to].filter((p) => within(p, a)));
}

/** 辺を、その上の点で分ける。端と同じ点は入れない。 */
function cutAt(edge: Edge, points: readonly Cell[]): Edge[] {
  const unique = new Map(points.map((p) => [nodeOf(p), p]));
  unique.delete(nodeOf(edge.from));
  unique.delete(nodeOf(edge.to));
  if (unique.size === 0) return [edge];
  const dLon = edge.to.lon - edge.from.lon;
  const dLat = edge.to.lat - edge.from.lat;
  const along = (p: Cell): number => (p.lon - edge.from.lon) * dLon + (p.lat - edge.from.lat) * dLat;
  const [from, ...rest] = insertBoundaryVertices([edge.from, edge.to], (_a, _b, i) =>
    i === 0 ? [...unique.values()].map((coordinate) => ({ coordinate, parameter: along(coordinate) })) : [],
  );
  let last = from!;
  return rest.map((to) => {
    const part = { from: last, to };
    last = to;
    return part;
  });
}

const reversed = ({ from, to }: Edge): Edge => ({ from: to, to: from });
/**
 * 向きを区別しない、辺の文字列。同じ両端を東回りと西回りで結ぶ 2 本は区別する。1 周する辺は、
 * どちら回りでも同じ。
 */
const undirected = ({ from, to }: Edge): string => {
  const [a, b, step] = [nodeOf(from), nodeOf(to), to.lon - from.lon];
  if (a === b) return `${a} ${String(Math.abs(step))}`;
  return a < b ? `${a} ${b} ${String(step)}` : `${b} ${a} ${String(-step)}`;
};

/** 片の輪を、土地を左に見て進む辺に直す。極の線に沿う辺は捨てる。 */
function ringEdges(ring: WorldRing, isHole: boolean): Edge[] {
  const cells = ring.kind === WORLD_RING_KIND.Circling
    ? circlingCourse(ring)!.map(cellOf)
    : developedRing(ring).map(cellOf);
  let forward: boolean;
  if (ring.kind === WORLD_RING_KIND.Circling) {
    const eastward = cells[cells.length - 1]!.lon > cells[0]!.lon;
    forward = eastward === (ring.poleSide === POLE_SIDE.North);
  } else {
    forward = signedArea(cells) > 0;
    cells.push(cells[0]!);
  }
  const edges = cells
    .slice(1)
    .map((to, i) => ({ from: cells[i]!, to }))
    .filter(({ from, to }) => !(Math.abs(from.lat) === POLE && from.lat === to.lat));
  return forward !== isHole ? edges : edges.map(reversed);
}

/** 分割で得た重ならない土地の境。1 周ずれた辺は同じ、極から極へ向かう経線は経度ごとに区別する。 */
function partitionEdgeKey({ from, to }: Edge): string {
  return `${modTurn(from.lon)},${from.lat}|${to.lon - from.lon},${to.lat}`;
}

function partitionEdges(area: WorldArea, along: PointsAlong): Edge[] {
  return area.flatMap(({ outer, holes }) => [
    ...ringEdges(outer, false),
    ...holes.flatMap(hole => ringEdges(hole, true)),
  ]).flatMap(edge => {
    const points = [edge.from, ...along(edge, false), edge.to];
    return points.slice(1).map((to, i) => ({ from: points[i]!, to }));
  });
}

/**
 * 分割で作られた互いに重ならない土地から、反対向きに 2 度現れる分断線の辺だけを削除する。集合演算で
 * 交点を丸め直さず、残った境を分割と同じ輪の組み立て処理へ渡す。
 */
export function joinPartitionedWorldArea(area: WorldArea): WorldAreaResult {
  return attempt(() => {
    const originals = pointsOf(area);
    const input = partitionEdges(area, pointsAlong(originals));
    const remaining = new Map<string, Edge>();
    for (const edge of input) {
      const key = partitionEdgeKey(edge);
      if (remaining.delete(partitionEdgeKey(reversed(edge)))) continue;
      if (remaining.has(key)) return undefined;
      remaining.set(key, edge);
    }
    if (remaining.size === input.length) return area;
    const joined = areaFromEdges([...remaining.values()], originals, priorRingsOf(area));
    if (joined === undefined || joined.length === 0 || exactCellAreaX2(joined) !== exactCellAreaX2(area)) return undefined;
    // 半周以上の辺を記録可能にするために点が追加された場合も、格子上の同じ辺の上にある場合のみ
    // 許可する。
    const along = pointsAlong([...originals, ...pointsOf(joined)]);
    const split = (edge: Edge): string[] => {
      const points = [edge.from, ...along(edge, false), edge.to];
      return points.slice(1).map((to, i) => partitionEdgeKey({ from: points[i]!, to }));
    };
    const expected = new Set([...remaining.values()].flatMap(split));
    const actual = partitionEdges(joined, along).map(partitionEdgeKey);
    return actual.length === expected.size && new Set(actual).size === expected.size &&
      actual.every(key => expected.has(key)) ? joined : undefined;
  });
}

/**
 * 面を線で分ける。切り口になるのは、線のうち面の中を通り、両側を別の土地に分ける所だけ。
 * 途中で終わる所や、穴と外周を 1 本でつなぐ所は使わない。切り口の点は、両側の面が同じ座標で
 * 持つ。
 */
export function divideWorldArea(
  area: WorldArea,
  line: DividingLine,
): WorldAreaResult {
  const land = normalizedWorldArea(area);
  if (!land.ok) return land;
  return attempt(() => {
    const coast = land.area.flatMap(({ outer, holes }) => [
      ...ringEdges(outer, false),
      ...holes.flatMap((hole) => ringEdges(hole, true)),
    ]);
    const strokes = lineEdges(line);
    const onCoast = coast.map((): Cell[] => []);
    const onStroke = strokes.map((): Cell[] => []);
    const meet = (i: number, other: Edge, record: (p: Cell) => void): void => {
      const stroke = strokes[i]!;
      const lo = Math.min(stroke.from.lon, stroke.to.lon) - Math.max(other.from.lon, other.to.lon);
      const hi = Math.max(stroke.from.lon, stroke.to.lon) - Math.min(other.from.lon, other.to.lon);
      for (let turn = Math.ceil(lo / TURN); turn <= Math.floor(hi / TURN); turn += 1) {
        for (const p of sharedPoints(stroke, shifted(other, turn * TURN))) {
          onStroke[i]!.push(p);
          record({ lon: p.lon - turn * TURN, lat: p.lat });
        }
      }
    };
    strokes.forEach((_, i) => {
      coast.forEach((edge, j) => meet(i, edge, (p) => onCoast[j]!.push(p)));
      for (let j = i + 1; j < strokes.length; j += 1) meet(i, strokes[j]!, (p) => onStroke[j]!.push(p));
    });
    const cutCoast = coast.flatMap((edge, j) => cutAt(edge, onCoast[j]!));
    const taken = new Set(cutCoast.map(undirected));
    const inside: Edge[] = [];
    for (const part of strokes.flatMap((edge, i) => cutAt(edge, onStroke[i]!))) {
      const middle = { lon: (part.from.lon + part.to.lon) / 2, lat: (part.from.lat + part.to.lat) / 2 };
      if (taken.has(undirected(part)) || locateCell(middle, land.area) !== POINT_LOCATION.Inside) continue;
      taken.add(undirected(part));
      inside.push(part);
    }
    // 両側が同じ土地になる線は、面を分けていないので除く。
    const pairs = inside.map((edge) => [edge, reversed(edge)] as const);
    const walks = walkEdges([...cutCoast, ...pairs.flat()]);
    if (walks === undefined) return undefined;
    const walkOf = new Map(walks.flatMap((walk, k) => walk.map((edge) => [edge, k] as const)));
    const dividing = pairs.filter(([edge, back]) => walkOf.get(edge) !== walkOf.get(back));
    if (dividing.length === 0) throw new Unwritable(WORLD_AREA_FAILURE.NotDivided);
    // 使わなかった線との交点は、海岸線にも入れない。
    const used = new Set(dividing.flatMap(([{ from, to }]) => [nodeOf(from), nodeOf(to)]));
    const finalCoast = coast.flatMap((edge, j) => cutAt(edge, onCoast[j]!.filter((p) => used.has(nodeOf(p)))));
    const originals = [...pointsOf(area), ...line.points];
    return areaFromEdges([...finalCoast, ...dividing.flat()], originals, priorRingsOf(area));
  });
}
