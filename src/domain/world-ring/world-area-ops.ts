// 世界を一周する輪郭を含む面の、和・差・積と、線での分割。
//
// 集合演算は、2 つの面を何周分も展開した普通の多角形（./world-ring）で既存の関数に計算させる。戻すときは、結果の
// 境界の辺のうち 1 周分だけを取り、経度を 360 度で畳んだ同じ点どうしをつないで輪をたどり直す。どの輪も、展開の
// 端や周の境目と関係なく 1 度だけ現れ、たどって経度が 360 度進む輪が一周の輪郭、進まない輪が普通の輪郭になる。
// 極の線の上の点は全部同じ 1 点（極）として扱い、極の線に沿う辺は捨てる。切るための点が無いので、結果には、元の頂点と
// 本当の交点（と、半周以上の辺を割る点）だけが残る。
//
// 分割は同じたどり方を使う。面の境界に、面の中を通る線を両向きの辺として足してたどると、線の両側が別の輪になる。
//
// 純粋（I/O・時計・乱数なし）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { restoreDroppedPoints, subdivideLongEdges } from '../geo/long-edge';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { LONGITUDE_PERIOD, samePointKey, storedCoordinate } from '../geo/seam';
import { BOOLEAN_OP, difference, intersection, isOk, union, type BooleanOp } from '../geometry/boolean-ops';
import { insertBoundaryVertices } from '../geometry/insert-boundary-vertices';
import { locatePointInMultiPolygon, POINT_LOCATION, segmentRelation, SEGMENT_RELATION, segmentsIntersect } from '../geometry/predicates';
import { quantizeCoordinate, QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import { RING_CONTAINMENT } from '../geometry/ring-relation';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import {
  circlingCourse,
  circlingRing,
  developedArea,
  developedRing,
  isPole,
  locateCell,
  ordinaryRing,
  POLE_SIDE,
  WORLD_RING_KIND,
  worldRingContainment,
  type CirclingRing,
  type PoleSide,
  type WorldArea,
  type WorldPiece,
  type WorldRing,
} from './world-ring';

export const WORLD_AREA_FAILURE = {
  /** 集合演算が断ったか、結果の境界を輪につなげなかった。 */
  Calculation: 'calculation',
  /** 結果に、土地を外から囲む輪郭が無い（世界の全部が土地か、海が普通の穴だけの形）。 */
  NoOuterRing: 'no-outer-ring',
  /** 極へ入る辺が経線に沿わず同じ経度で折り返す形か、両方の極に角を持つ半周以上の形。点の並びだけでは書けない。 */
  PoleCorner: 'pole-corner',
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

function circlingLoop(edges: readonly Edge[], keep: readonly WorldCoordinate[], stored: Stored): Loop {
  const eastward = edges.reduce((sum, { from, to }) => sum + to.lon - from.lon, 0) > 0;
  let lon = edges[0]!.from.lon;
  const chain: Cell[] = edges.map(({ from, to }) => {
    const cell = { lon, lat: from.lat };
    lon += to.lon - from.lon;
    return cell;
  });
  chain.push({ lon, lat: chain[0]!.lat });
  // 1 周ちょうどの列を輪として渡し、終わりの点より後ろ（始点へ戻る辺に入った点）を捨てる。
  const trimmed = (ring: GeoRing): GeoRing =>
    ring.slice(0, ring.findIndex((p, i) => i > 0 && toCell(p.lon) === lon && toCell(p.lat) === chain[0]!.lat) + 1);
  const course = trimmed(restoreDroppedPoints([[chain.map(degreesOf)]], keep)[0]![0]!);
  const side = eastward ? POLE_SIDE.North : POLE_SIDE.South;
  const written = (points: GeoRing): CirclingRing => circlingRing(points.slice(0, -1).map(stored), side);
  // 書いた点の並びを読み直して、同じ辺（向きは問わない）になるか。1〜2 点の輪郭は半周以上の辺を持てるので、長さでは見ない。
  const edgeSet = (points: GeoRing): string =>
    points.slice(1).map((to, i) => {
      const from = points[i]!;
      return `${undirected({ from: cellOf(from), to: cellOf(to) })} ${String(Math.abs(toCell(to.lon) - toCell(from.lon)))}`;
    }).sort().join('|');
  const reads = (points: GeoRing): boolean => {
    const again = circlingCourse(written(points));
    return again !== undefined && edgeSet(again) === edgeSet(points);
  };
  const ring = reads(course) ? course : trimmed(subdivideLongEdges([[course]])[0]![0]!);
  if (!reads(ring)) throw new Unwritable(WORLD_AREA_FAILURE.Calculation);
  return { ring: written(ring), bounds: eastward };
}

function ordinaryLoop(edges: readonly Edge[], keep: readonly WorldCoordinate[], stored: Stored): Loop | undefined {
  const poleAt = edges.findIndex(({ from }) => isPoleNode(nodeOf(from)));
  const ordered = poleAt <= 0 ? edges : [...edges.slice(poleAt), ...edges.slice(0, poleAt)];
  let lon = ordered[0]!.from.lon;
  const cells: Cell[] = [];
  ordered.forEach(({ from, to }, i) => {
    cells.push({ lon, lat: from.lat });
    lon += to.lon - from.lon;
    if (Math.abs(to.lat) !== POLE) return;
    // 極に着いた。次に出る経度まで、土地の側の極の線に沿って進む。最初の極へ戻る分は輪を閉じる辺が受け持つ。
    cells.push({ lon, lat: to.lat });
    const next = ordered[i + 1]?.from.lon;
    if (next === undefined) return;
    const step = to.lat > 0 ? -modTurn(lon - next) : modTurn(next - lon);
    if (Math.abs(step) >= TURN / 2) throw new Unwritable(WORLD_AREA_FAILURE.PoleCorner);
    lon += step;
  });
  const developed = cells.map(degreesOf);
  const area = planarRingSignedAreaX2(developed.map((p) => ({ lon: p.lon - developed[0]!.lon, lat: p.lat - developed[0]!.lat })));
  if (area === 0) return undefined;
  const restored = restoreDroppedPoints([[developed]], keep.filter((p) => !isPole(p)))[0]![0]!;
  const full = subdivideLongEdges([[restored]])[0]![0]!;
  const points: WorldCoordinate[] = [];
  const n = full.length;
  const polar = (i: number): boolean => isPole(full[(i + n) % n]!);
  // 極の線に沿う並びは、入る辺と出る辺が経線なら、極の角 1 点にまとめる。極の線の途中から始めない順に見る。
  const start = full.findIndex((_, i) => polar(i) && !polar(i - 1));
  for (let k = 0; k < n; k += 1) {
    const i = (Math.max(start, 0) + k) % n;
    if (!polar(i)) {
      points.push(stored(full[i]!));
      continue;
    }
    let end = k;
    while (polar(Math.max(start, 0) + end + 1)) end += 1;
    const last = (Math.max(start, 0) + end) % n;
    const upright = full[(i + n - 1) % n]!.lon === full[i]!.lon && full[last]!.lon === full[(last + 1) % n]!.lon;
    if (upright) points.push(stored(full[i]!));
    else if (full[i]!.lon === full[last]!.lon) throw new Unwritable(WORLD_AREA_FAILURE.PoleCorner);
    else for (let m = k; m <= end; m += 1) points.push(storedCoordinate(full[(Math.max(start, 0) + m) % n]!));
    k = end;
  }
  return { ring: ordinaryRing(points), bounds: area > 0 };
}

function loopOf(edges: readonly Edge[], keep: readonly WorldCoordinate[], stored: Stored): Loop | undefined {
  const touchesPole = edges.some(({ from }) => isPoleNode(nodeOf(from)));
  const advance = edges.reduce((sum, { from, to }) => sum + to.lon - from.lon, 0);
  if (touchesPole || advance === 0) return ordinaryLoop(edges, keep, stored);
  if (Math.abs(advance) !== TURN) throw new Unwritable(WORLD_AREA_FAILURE.Calculation);
  return circlingLoop(edges, keep, stored);
}

/** 輪の、地図の平面での内側の広さ（度の 2 乗）。一周の輪は `side` の側を測る。 */
function innerDeg2(ring: WorldRing, side?: PoleSide): number {
  const measured = ring.kind === WORLD_RING_KIND.Circling && side !== undefined ? { ...ring, poleSide: side } : ring;
  return Math.abs(planarRingSignedAreaX2(developedRing(measured))) / 2;
}

const flipped = (ring: CirclingRing): CirclingRing => ({
  ...ring,
  poleSide: ring.poleSide === POLE_SIDE.North ? POLE_SIDE.South : POLE_SIDE.North,
});

const holds = (outer: WorldRing, inner: WorldRing): boolean =>
  worldRingContainment(outer, inner) === RING_CONTAINMENT.Within;

/** 土地が 2 つの一周の輪に挟まれるとき、どちらを外周にするか。返す側へ土地が広がる輪が外周になる。 */
export type OuterSideChoice = (landToNorth: CirclingRing, landToSouth: CirclingRing) => PoleSide;

/** 赤道に近いほうの輪を外周にする（既定の「近い極の側が土地」に合う組み方）。同じ近さなら北側を土地にする輪。 */
const nearerEquatorIsOuter: OuterSideChoice = (landToNorth, landToSouth) => {
  const reach = (ring: WorldRing): number =>
    ring.points.reduce((sum, p) => sum + Math.abs(p.lat), 0) / ring.points.length;
  return reach(landToNorth) <= reach(landToSouth) ? POLE_SIDE.North : POLE_SIDE.South;
};

/** 輪を片に組む。穴は、それを収める外周のうちいちばん小さいものに付ける。 */
function assemble(loops: readonly Loop[], chooseOuter: OuterSideChoice): WorldArea {
  interface Open { readonly outer: WorldRing; readonly holes: WorldRing[]; readonly size: number; readonly circled: boolean }
  const pieces: Open[] = [];
  // 一周の輪は互いに交わらないので、北側の広さの大きい順が南から北への順になる。土地が北にある輪と南にある輪は
  // 交互に並ぶ。同じ線の両側に土地があるとき（分割）は、南の土地を閉じるほうが先に来る。
  const circles = loops
    .flatMap(({ ring, bounds }) =>
      ring.kind === WORLD_RING_KIND.Circling ? [{ ring, bounds, north: innerDeg2(ring, POLE_SIDE.North) }] : [])
    .sort((a, b) => b.north - a.north || Number(a.bounds) - Number(b.bounds));
  const open = (outer: WorldRing, holes: WorldRing[]): void => {
    pieces.push({ outer, holes, size: innerDeg2(outer), circled: outer.kind === WORLD_RING_KIND.Circling });
  };
  let south: CirclingRing | undefined;
  circles.forEach(({ ring, bounds }, i) => {
    if (bounds ? south !== undefined : south === undefined && i > 0) {
      throw new Unwritable(WORLD_AREA_FAILURE.Calculation);
    }
    if (bounds) south = ring;
    else if (south === undefined) open(ring, []);
    else {
      if (chooseOuter(south, ring) === POLE_SIDE.North) open(south, [flipped(ring)]);
      else open(ring, [flipped(south)]);
      south = undefined;
    }
  });
  if (south !== undefined) open(south, []);
  for (const { ring, bounds } of loops) if (bounds && ring.kind === WORLD_RING_KIND.Ordinary) open(ring, []);
  for (const { ring, bounds } of loops) {
    if (bounds || ring.kind === WORLD_RING_KIND.Circling) continue;
    let best: Open | undefined;
    for (const piece of pieces) {
      // 同じ線を引く外周（閉じた線で切り抜いた片）は、この穴を収める外周ではない。
      if (!holds(piece.outer, ring) || holds(ring, piece.outer)) continue;
      if (piece.holes.some((hole) => hole.kind === WORLD_RING_KIND.Circling && holds(hole, ring))) continue;
      if (best === undefined || piece.size < best.size) best = piece;
    }
    if (best === undefined) throw new Unwritable(WORLD_AREA_FAILURE.NoOuterRing);
    best.holes.push(ring);
  }
  return pieces.map(({ outer, holes }) => ({ outer, holes }));
}

function areaFromEdges(
  edges: readonly Edge[],
  keep: readonly WorldCoordinate[],
  originals: readonly WorldCoordinate[],
  chooseOuter: OuterSideChoice,
): WorldArea | undefined {
  const walks = walkEdges(edges);
  if (walks === undefined) return undefined;
  const stored = storedFrom(originals);
  const loops = walks.flatMap(splitAtRepeats).flatMap((loop) => loopOf(loop, keep, stored) ?? []);
  return assemble(loops, chooseOuter);
}

// --- 3. 和・差・積 -----------------------------------------------------------

/** 1 周分を取る範囲の西の端（度）。交点の丸めが周の写しで食い違ったときは、次の値で取り直す。 */
const WINDOW_STARTS = [-180, -137.2345677, -61.7654321] as const;
/**
 * 集合演算へ渡す展開の経度の範囲。どの {@link WINDOW_STARTS} から取っても、1 周分の辺の両端が中に入る。始点は
 * [-180, 299) にあり、辺は東へも西へも 1 周近くまで続きうる。
 */
const DEVELOPED = { west: -540, east: 660 } as const;

/** 結果の境界から、始点が [`west`, `west` + 1 周) にある辺を、土地を左に見る向きで取り出す。 */
function boundaryEdges(area: GeoMultiPolygon, west: number, originals: readonly WorldCoordinate[]): Edge[] {
  const from0 = toCell(west);
  const edges: Edge[] = [];
  const circles = new Map<string, Edge>();
  for (const polygon of area) {
    polygon.forEach((ring, index) => {
      const cells = ring.map(cellOf);
      const local = cells.map((c) => ({ lon: c.lon - cells[0]!.lon, lat: c.lat - cells[0]!.lat }));
      if ((planarRingSignedAreaX2(local) > 0) !== (index === 0)) cells.reverse();
      cells.forEach((from, i) => {
        const to = cells[(i + 1) % cells.length]!;
        if (Math.abs(from.lat) === POLE && from.lat === to.lat) return;
        const length = to.lon - from.lon;
        if (from.lat === to.lat && Math.abs(length) >= TURN) {
          // 取る範囲を丸ごと渡る辺は緯度の円、渡らない辺は展開の端に出た余り。集合演算は一直線の上の点を全部
          // 消すので、円は、その緯度にある元の頂点から 1 周の辺を作る。
          if (Math.min(from.lon, to.lon) > from0 || Math.max(from.lon, to.lon) < from0 + TURN) return;
          const on = originals.find((p) => toCell(p.lat) === from.lat);
          if (on === undefined) return;
          const start = cellOf(on);
          const turn = Math.sign(length) * TURN;
          circles.set(`${String(from.lat)},${String(turn)}`, { from: start, to: { lon: start.lon + turn, lat: start.lat } });
          return;
        }
        if (from.lon >= from0 && from.lon < from0 + TURN) edges.push({ from, to });
      });
    });
  }
  return [...matchedEnds(edges), ...circles.values()];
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

const pointsOf = (area: WorldArea): WorldCoordinate[] =>
  area.flatMap(({ outer, holes }) => [outer, ...holes].flatMap(({ points }) => points));

const KERNEL = {
  [BOOLEAN_OP.Union]: union,
  [BOOLEAN_OP.Difference]: difference,
  [BOOLEAN_OP.Intersection]: intersection,
} as const;

/**
 * 2 つの面の和・差・積。結果の輪は、一周するかどうかで種類が決まる。元の頂点は、座標の実体のまま結果に残る。
 * 集合演算が消した一直線上の元の頂点も戻す。
 */
export function combineWorldAreas(
  op: BooleanOp,
  a: WorldArea,
  b: WorldArea,
  chooseOuter: OuterSideChoice = nearerEquatorIsOuter,
): WorldAreaResult {
  const calculated = KERNEL[op](
    developedArea(a, DEVELOPED.west, DEVELOPED.east),
    developedArea(b, DEVELOPED.west, DEVELOPED.east),
  );
  if (!isOk(calculated)) return failed(WORLD_AREA_FAILURE.Calculation);
  if (calculated.result.length === 0) return { ok: true, area: [] };
  const originals = [...pointsOf(a), ...pointsOf(b)];
  const keep = originals.map(quantizeCoordinate);
  return attempt(() => {
    for (const west of WINDOW_STARTS) {
      const edges = boundaryEdges(calculated.result, west, keep);
      if (edges.length === 0) {
        // 境界が 1 本も無い 1 周は、全部が土地か、全部が海（展開の端に余りだけが残った空の結果）。
        const probe = createCoordinate(west + LONGITUDE_PERIOD / 2, 0);
        if (locatePointInMultiPolygon(probe, calculated.result) === POINT_LOCATION.Outside) return [];
        throw new Unwritable(WORLD_AREA_FAILURE.NoOuterRing);
      }
      const area = areaFromEdges(edges, keep, originals, chooseOuter);
      if (area !== undefined) return area;
    }
    return undefined;
  });
}

function attempt(build: () => WorldArea | undefined): WorldAreaResult {
  try {
    const area = build();
    return area === undefined ? failed(WORLD_AREA_FAILURE.Calculation) : { ok: true, area };
  } catch (error) {
    if (error instanceof Unwritable) return failed(error.reason);
    throw error;
  }
}

/** 面を集合演算に 1 度通して揃える。東西の端に同じ点を 2 つ持つ普通の輪（B665）は、一周の輪郭になる。 */
export function normalizedWorldArea(area: WorldArea, chooseOuter?: OuterSideChoice): WorldAreaResult {
  return combineWorldAreas(BOOLEAN_OP.Union, area, [], chooseOuter);
}

// --- 4. 分割 -----------------------------------------------------------------

/** 分割に使う線。一周する線は {@link CirclingRing} で渡す（`poleSide` は使わない）。 */
export type DividingLine =
  | { readonly points: readonly WorldCoordinate[]; readonly closed: boolean }
  | CirclingRing;

/** 線を、連続の経度の辺に直す。極の点へ入る辺と出る辺は、隣の点の経線に沿う。 */
function lineEdges(line: DividingLine): Edge[] {
  if (!('closed' in line)) {
    const course = circlingCourse(line);
    if (course === undefined) throw new Unwritable(WORLD_AREA_FAILURE.Calculation);
    const cells = course.map(cellOf);
    return cells.slice(1).map((to, i) => ({ from: cells[i]!, to }));
  }
  const points = line.points.map(quantizeCoordinate);
  const count = line.closed ? points.length : points.length - 1;
  const out: Edge[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    if (isPole(a) && isPole(b)) continue;
    const from = cellOf(isPole(a) ? createCoordinate(b.lon, a.lat) : a);
    const end = cellOf(isPole(b) ? createCoordinate(a.lon, b.lat) : b);
    const to = { lon: end.lon - TURN * Math.round((end.lon - from.lon) / TURN), lat: end.lat };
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
const undirected = ({ from, to }: Edge): string => [nodeOf(from), nodeOf(to)].sort().join(' ');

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
    forward = planarRingSignedAreaX2(cells.map((c) => ({ lon: c.lon - cells[0]!.lon, lat: c.lat - cells[0]!.lat }))) > 0;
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
  chooseOuter: OuterSideChoice = nearerEquatorIsOuter,
): WorldAreaResult {
  const land = normalizedWorldArea(area, chooseOuter);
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
    return areaFromEdges([...finalCoast, ...dividing.flat()], [], originals, chooseOuter);
  });
}

export type { WorldPiece };
