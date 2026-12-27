// 世界を一周する輪郭を含む面の、和・差・積と、線での分割。
//
// 集合演算は、2 つの面を何周分も展開した普通の多角形（./world-ring）で既存の関数に計算させる。戻すときは、結果の
// 境界の辺のうち 1 周分だけを取り、経度を 360 度で畳んだ同じ点どうしをつないで輪をたどり直す。どの輪も、展開の
// 端や周の境目と関係なく 1 度だけ現れ、たどって経度が 360 度進む輪が一周の輪郭、進まない輪が普通の輪郭になる。
// 極の線の上の点は全部同じ 1 点（極）として扱い、極の線に沿う辺は捨てる。切るための点は結果に残らない。
//
// 結果の点は、元の頂点（座標の実体のまま）と、本当の交点と、半周以上の海岸線の辺を割る点だけ（{@link fillLongEdges}）。
// 頂点の番号は持たない。呼ぶ側が、座標の鍵で元の番号と新しい番号を引く（`piece-vertices.ts` の `pieceVertexIds`）。
//
// 分割は同じたどり方を使う。面の境界に、面の中を通る線を両向きの辺として足してたどると、線の両側が別の輪になる。
//
// 純粋（I/O・時計・乱数なし）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { finishProcessSteps } from '../finish-steps';
import { gridInteriorParameter } from '../geo/grid-edge';
import { longEdgeSplitPoints, longEdgeStartIndexes } from '../geo/long-edge';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { LONGITUDE_PERIOD, samePointKey, storedCoordinate } from '../geo/seam';
import { BOOLEAN_OP, difference, intersection, isOk, settledDifference, settledIntersection, union, type BooleanOp } from '../geometry/boolean-ops';
import { insertBoundaryVertices } from '../geometry/insert-boundary-vertices';
import { locatePointInMultiPolygon, POINT_LOCATION, segmentRelation, SEGMENT_RELATION, segmentsIntersect } from '../geometry/predicates';
import { quantizeCoordinate, QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import { RING_CONTAINMENT } from '../geometry/ring-relation';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { parentsByContainment } from '../promotion/direct-domain';
import { POLE_SIDE } from '../ring';
import { alongMeridian, isPole, isPoleLineEdge } from './pole-corner';
import {
  circlingCourse,
  circlingRing,
  developedRing,
  longestEdgeLon,
  locateCell,
  operandArea,
  ordinaryRing,
  pointsOf,
  UnreadableRingError,
  WORLD_RING_KIND,
  worldRingContainment,
  WHOLE_WORLD_RING,
  type CirclingRing,
  type LonSpan,
  type WorldArea,
  type WorldPiece,
  type WorldRing,
} from './world-ring';

export const WORLD_AREA_FAILURE = {
  /** 集合演算が断ったか、結果の境界を輪につなげなかった。 */
  Calculation: 'calculation',
  /** 渡された輪か線が読めない（一周の輪が一周しない、ちょうど 180 度の辺でどちら回りか決まらない、など）。 */
  Unreadable: 'unreadable',
  /** 線が面を 2 つ以上に分けない（分割だけ）。 */
  NotDivided: 'not-divided',
} as const;
export type WorldAreaFailure = (typeof WORLD_AREA_FAILURE)[keyof typeof WORLD_AREA_FAILURE];

export type WorldAreaResult =
  | { readonly ok: true; readonly area: WorldArea }
  | { readonly ok: false; readonly reason: WorldAreaFailure };

const failed = (reason: WorldAreaFailure): WorldAreaResult => ({ ok: false, reason });

/** 計算の途中で、結果を書けないと分かったときの抜け道。この中だけで投げて受ける。 */
class Unwritable extends Error {
  constructor(readonly reason: WorldAreaFailure) {
    super(reason);
  }
}

const TURN = LONGITUDE_PERIOD * QUANTIZE_SCALE;
const POLE = 90 * QUANTIZE_SCALE;
const modTurn = (cells: number): number => ((cells % TURN) + TURN) % TURN;

/** 目盛りの整数の点と辺。辺は土地を左に見て進み、`to` の経度は `from` から続く連続の値。 */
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
/** 同じ点なら同じ文字列。経度は 1 周の違いを同じと読み、極は経度によらず 1 点。 */
const nodeOf = ({ lon, lat }: Cell): string =>
  Math.abs(lat) === POLE ? (lat > 0 ? 'N' : 'S') : `${String(modTurn(lon))},${String(lat)}`;
const isPoleNode = (node: string): boolean => node === 'N' || node === 'S';
/** 平面の符号つきの広さの 2 倍（目盛りの単位。反時計回りが正）。桁落ちを避けて、最初の点からの差で測る。 */
const signedArea = (cells: readonly Cell[]): number =>
  planarRingSignedAreaX2(cells.map((c) => ({ lon: c.lon - cells[0]!.lon, lat: c.lat - cells[0]!.lat })));
const pointKey = (p: WorldCoordinate): string => (isPole(p) ? (p.lat > 0 ? 'N' : 'S') : samePointKey(p));

// --- 辺をたどって輪にする ----------------------------------------------------

type Vector = readonly [bigint, bigint];
const vector = (from: Cell, to: Cell): Vector => [BigInt(to.lon - from.lon), BigInt(to.lat - from.lat)];
const cross = (a: Vector, b: Vector): bigint => a[0] * b[1] - a[1] * b[0];

/** `base` から時計回りに回して `v` に当たるまでの角の区分。0: 半回転未満、1: ちょうど半回転、2: 半回転超、3: 1 回転。 */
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
 * 辺 `arriving` の終点から出る辺のうち、土地の中を回って最初に当たるもの。土地は進む向きの左にあるので、来た向きから
 * 時計回りに探す。極では、土地の側の極の線に沿って（北極なら西へ、南極なら東へ）進み、最初に極を出る辺を選ぶ。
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

/** 全部の辺を、面の縁を 1 回りする列に分ける。どこかの点で入る辺と出る辺の数が合わなければ undefined。 */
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

/** 同じ点を 2 度通る列を、その点で分ける。1 つの輪が同じ頂点を 2 度参照しないようにする（FR-32）。 */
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

// --- 輪を輪郭に直す ----------------------------------------------------------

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

/** 半周以上の辺を割る点を足す（数と位置は {@link longEdgeSplitPoints}）。 */
function fillLongEdges(points: GeoRing, closed: boolean): GeoRing {
  const long = new Set(longEdgeStartIndexes(points, closed));
  if (long.size === 0) return points;
  return insertBoundaryVertices(points, (a, b, i) =>
    long.has(i)
      ? longEdgeSplitPoints(a, b).map((coordinate) => ({ coordinate, parameter: Math.abs(coordinate.lon - a.lon) }))
      : [],
  );
}

/** 列を連続の経度に直したもの。`turns` は 1 回りで経度が進む周の数（東が正）で、0 なら普通の輪郭。 */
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
    // 極に着いた。次に出る経度まで、土地の側の極の線に沿って進む。最初の極へ戻る分は輪を閉じる辺が受け持つ。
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
  // 書いた点の並びを読み直して、同じ辺（向きは問わない）になるか。1〜2 点の輪郭は半周以上の辺を持てるので、長さでは見ない。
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
  // 極に触れる角は、両隣の経線の上の極の点に開いたまま書く（./pole-corner のそろった並び）。
  const written = fillLongEdges(points, true).map((p) => (isPole(p) ? storedCoordinate(p) : stored(p)));
  // 1 目盛りしか離れていない 2 本の長い辺は、割る点が同じ目盛りへ丸まる。同じ頂点を 2 度参照する輪は書けない。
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
 * 計算の前の一周の輪。{@link southIsOuter} が、外周を引き継ぐ輪を選ぶのに使う。普通の輪は数えない。一周の輪が普通の穴や
 * 閉じた分断線の点を持っていても、元の外周や一周の穴を引き継いだことにはならない。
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
 * 土地が 2 つの一周の輪（南側の `south`、北側の `north`）に挟まれるとき、`south` を外周にするか。元の外周の頂点を多く
 * 引き継いだほうを外周にする（輪の番号の残し方 `promotion/ring-identity.ts` と同じ考え方）。同じ数なら、元の穴の頂点を
 * 多く引き継いだほうを穴にする。それでも決まらないときは、近い極の側を土地とする輪（赤道に近いほう）を外周にする。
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
 * 輪を片に組む。一周の輪は並ぶ順から外周と穴を決め、普通の穴の持ち主は共通の入れ子の決め方で選ぶ。
 *
 * 一周の線が 1 本も無いのに持ち主の無い普通の穴があれば、その穴の外側は北極から南極まで土地で、外周は世界の全部になる。
 * このとき、ほかの片はどれも、持ち主の無い穴のどれかの中にある。そうならなければ計算の誤りなので、書けないと答える。
 */
function assemble(loops: readonly Loop[], prior: PriorRings): WorldArea {
  const pieces: { readonly outer: WorldRing; readonly holes: WorldRing[] }[] = [];
  // 一周の輪は互いに交わらないので、北側の広さの大きい順が南から北への順になる。土地が北にある輪と南にある輪は
  // 交互に並ぶ。同じ線の両側に土地があるとき（分割）は、南の土地を閉じるほうが先に来る。同じ線の 2 つの輪は、点の並びの
  // 始点と向きが違うと広さの計算の誤差も違うので、先に測ったほうの広さを両方に使う。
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
      // 普通の穴の持ち主だけを探す。同じ線を引く外周（閉じた線で切り抜いた片）は、その穴の持ち主ではない。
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

// --- 3. 和・差・積 -----------------------------------------------------------

/** 1 周分の辺を取る範囲の西の端（度）。 */
const WINDOW_WEST = -180;
/** 集合演算へ渡す展開の経度の範囲。始点が [-180, 180) にある辺は、東へも西へも 1 周近くまで続きうる。 */
const DEVELOPED = { west: WINDOW_WEST - LONGITUDE_PERIOD, east: WINDOW_WEST + 2 * LONGITUDE_PERIOD } as const;

/**
 * 普通の輪（島・湖・国）の写しを並べる経度の範囲。結果から取るのは始点が [-180, 180) にある辺だけなので、いちばん長い辺の
 * 幅だけ外まであれば足りる。3 周分を全部並べると、島や国の多い面では、使わない周が計算のほとんどを占める。端の辺が目盛りへの
 * 丸めで動く分の余裕を 1 度取る。
 *
 * 土地は変わらないが、3 周分を並べた計算と、交点が 1 目盛り違うことや、外周に接する穴が外周の切り込みになることがある。
 * どれか 1 つの写しで集合演算が断ると全部の写しを整数で組み直すので、丸めが写しの数で変わるためである。東の写しだけを
 * 省いても同じ差が出る。
 */
function ordinaryRange(areas: readonly WorldArea[]): LonSpan {
  const reach = Math.max(...areas.map(longestEdgeLon)) + 1;
  return { west: WINDOW_WEST - reach, east: WINDOW_WEST + LONGITUDE_PERIOD + reach };
}

/** 辺の途中に乗る点を、辺に沿った順で返す。`near` なら、辺から 1 目盛り以内の点も乗ると読む。 */
type PointsAlong = (edge: Edge, near: boolean) => Cell[];

/** 点が辺から 1 目盛り以内にあり、両端からは 1 目盛りより離れていれば、始点からの道のり。 */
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
 * 結果の境界から、始点が 1 周の範囲にある辺を、土地を左に見る向きで取り出す。
 *
 * 集合演算は一直線の上の点を消す。どれを消すかは周の写しごとに違うので、1 周分を取る前に、消えた元の頂点を全部の写しへ
 * 戻してそろえる。緯度の円の海岸線も、ここで 1 周以下の辺に分かれる（その緯度には必ず元の頂点がある）。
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
 * 辺の途中に、目盛りの上でちょうど乗る相手の頂点を挿す。斜めの辺に相手の辺か角が接する所は、挿さないと集合演算が
 * 倍精度の誤差で接していないと読む。普通の面の穴あけ（B367）と同じそろえ方で、許容幅は無い。`restoreDroppedPoints` は、
 * 1 つの輪に同じ点を 1 周分しか戻さないので、何周分も展開した輪には使えない。
 */
function withPointsOnEdges(area: GeoMultiPolygon, along: PointsAlong): GeoMultiPolygon {
  return area.map((polygon) => polygon.map((ring) => ring.flatMap((p, i) =>
    [p, ...along({ from: cellOf(p), to: cellOf(ring[(i + 1) % ring.length]!) }, false).map(degreesOf)])));
}

/** 周の写しごとに交点の丸めが 1 目盛り違うと、辺の終点と次の辺の始点がずれる。隣の目盛りにある始点へ合わせる。 */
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

/** 同じ所を逆向きに通る辺の組を除く。1 目盛りしか離れていない 2 本の辺へ同じ点を戻すと、間の土地が無くなる。 */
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
 * 2 つの面の和・差・積。結果の輪は、一周するかどうかで種類が決まる。元の頂点は、座標の実体のまま結果に残る。
 * 集合演算が消した一直線上の元の頂点も戻す。
 *
 * 差と積は、集合演算が断ったら目盛りの整数で組み直す（`settledDifference`・`settledIntersection`）。角が斜めの海岸線に接し、
 * 目盛りへの丸めで 1 目盛り未満だけ内か外へずれると、接点に 1 目盛り未満の隙間や細い片ができて断られるためである。
 * 差を使う側は広さを検算する。
 */
export const combineWorldAreas = (op: BooleanOp, a: WorldArea, b: WorldArea): WorldAreaResult =>
  finishProcessSteps(combineWorldAreasSteps(op, a, b));

/** {@link combineWorldAreas} を、展開・集合演算・縁の取り出し・組み立てに区切って進める。 */
export function* combineWorldAreasSteps(op: BooleanOp, a: WorldArea, b: WorldArea): Generator<void, WorldAreaResult, void> {
  try {
    return written(yield* combineSteps(op, a, b));
  } catch (error) {
    return refusalOf(error);
  }
}

function* combineSteps(op: BooleanOp, a: WorldArea, b: WorldArea): Generator<void, WorldArea | undefined, void> {
  const originals = [...pointsOf(a), ...pointsOf(b)];
  const along = pointsAlong(originals);
  const ordinary = ordinaryRange([a, b]);
  const operands = [a, b].map((area) => withPointsOnEdges(operandArea(area, DEVELOPED.west, DEVELOPED.east, ordinary), along));
  yield;
  const direct = KERNEL[op](operands[0]!, operands[1]!);
  const calculated = isOk(direct) || op === BOOLEAN_OP.Union ? direct : SETTLED[op](operands[0]!, operands[1]!);
  if (!isOk(calculated)) return undefined;
  if (calculated.result.length === 0) return [];
  yield;
  const edges = boundaryEdges(calculated.result, along, false);
  yield;
  // 引く側の外周は、残る土地の外周ではない。
  const prior = priorRingsOf(op === BOOLEAN_OP.Difference ? a : [...a, ...b]);
  if (edges.length > 0) {
    // 交点を目盛りへ丸めると、その交点と一直線の上の元の頂点が 1 目盛り未満ずれ、ちょうど乗る点だけでは周の写しが
    // そろわないことがある。輪につながらないときだけ、1 目盛り以内の点も戻す。
    return areaFromEdges(edges, originals, prior) ??
      areaFromEdges(withoutOpposites(boundaryEdges(calculated.result, along, true)), originals, prior);
  }
  // 境界が 1 本も無い 1 周は、全部が土地か、全部が海（展開の端に余りだけが残った空の結果）。
  const probe = createCoordinate(WINDOW_WEST + LONGITUDE_PERIOD / 2, 0);
  if (locatePointInMultiPolygon(probe, calculated.result) === POINT_LOCATION.Outside) return [];
  return [{ outer: WHOLE_WORLD_RING, holes: [] }];
}

const written = (area: WorldArea | undefined): WorldAreaResult =>
  area === undefined ? failed(WORLD_AREA_FAILURE.Calculation) : { ok: true, area };

/** 計算の途中で投げた例外を断りに直す。このモジュールの例外でなければ、そのまま投げる。 */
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

/** 面を集合演算に 1 度通して揃える。東西の端に同じ点を 2 つ持つ普通の輪（B665）は、一周の輪郭になる。 */
export const normalizedWorldArea = (area: WorldArea): WorldAreaResult =>
  finishProcessSteps(normalizedWorldAreaSteps(area));

/** {@link normalizedWorldArea} を、{@link combineWorldAreasSteps} と同じ所で区切って進める。 */
export const normalizedWorldAreaSteps = (area: WorldArea): Generator<void, WorldAreaResult, void> =>
  combineWorldAreasSteps(BOOLEAN_OP.Union, area, []);

// --- 4. 分割 -----------------------------------------------------------------

/** 分割に使う線。一周する線は {@link CirclingRing} で渡す（`poleSide` は使わない）。 */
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

/** 2 本の辺が共有する点（`a` の周での値）。交差は目盛りへ丸めた交点、触れる点と重なりの端はその点。 */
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
/** 向きを問わない辺の鍵。同じ両端を東回りと西回りで結ぶ 2 本は区別する。1 周する辺は、どちら回りでも同じ辺である。 */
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

/**
 * 面を線で分ける。線のうち面の中を通り、両側を別の土地に分ける所だけが切り口になる（途中で終わる所や、1 本だけで
 * 穴と外を結ぶ所は使わない）。結果は全部の片で、切り口の点は両側の片が同じ座標で持つ。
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
    // 両側が同じ土地の線は、面を分けていない。線を両向きの辺にしてたどり、両向きが同じ列に入るものを除く。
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

export type { WorldPiece };
