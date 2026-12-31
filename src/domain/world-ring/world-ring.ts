// 世界を一周する輪のある面の、内外・面積・収まり・重なり・塗る形を求める。
//
// 輪は 2 種類ある。「普通」は 3 点以上で閉じる輪、「一周」は経度を 360 度進んで元の点へ戻る輪で、
// どちらの極の側が内側かを持つ。世界の全部は、点が 0 個の一周の輪（{@link WHOLE_WORLD_RING}）を
// 外周にする。種類と極の側は記録した値を使い、頂点の並びからは決めない。極に触れる普通の輪は
// ./pole-corner を見る。
//
// 一周の輪は、経度 180 度では切らない。極にいちばん近い頂点から始めて連続した経度に並べ、
// その頂点の経線と極の線で閉じて、普通の多角形にする。その経線は海岸線と交わらず、
// 元の辺を切らないので、元の頂点と辺がそのまま残る。相手と比べるときは、何周分か続けた形を使う。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { ringAreaKm2 } from '../geo/geodesy';
import type { GeoParams } from '../geo/geo-params';
import { subdivideLongEdges } from '../geo/long-edge';
import { cellRingSignedAreaX2, planarRingSignedAreaX2 } from '../geo/planar-area';
import { anchorLonToRef, foldedCoordinate, LONGITUDE_PERIOD, ringLonExtentCenter, samePointKey, wholeTurnsOver } from '../geo/seam';
import { difference, isOk } from '../geometry/boolean-ops';
import { pointInCells, POINT_LOCATION, type PointLocation } from '../geometry/predicates';
import { quantizeCoordinate, QUANTIZE_SCALE, toCell, toCellCoordinates } from '../geometry/quantize';
import { landsOverlap, RING_CONTAINMENT, ringContainment, toCellRing, type CellRing, type RingContainment } from '../geometry/ring-relation';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from '../geometry/types';
import { POLE_SIDE, type PoleSide, type Ring } from '../ring';
import { developedCorners, isPole, isPoleLineEdge, POLE_LAT, shiftTurns } from './pole-corner';

export const WORLD_RING_KIND = { Ordinary: 'ordinary', Circling: 'circling' } as const;

export interface OrdinaryRing {
  readonly kind: typeof WORLD_RING_KIND.Ordinary;
  readonly points: readonly WorldCoordinate[];
}

/** 世界を一周する輪。1 点ならその緯度の円、0 点なら世界の全部（{@link WHOLE_WORLD_RING}）。 */
export interface CirclingRing {
  readonly kind: typeof WORLD_RING_KIND.Circling;
  readonly points: readonly WorldCoordinate[];
  /** 輪の内側（外周なら土地、穴なら穴）が広がる極の側。 */
  readonly poleSide: PoleSide;
}

export type WorldRing = OrdinaryRing | CirclingRing;

/** 外周 1 つと、その穴。穴の中の飛び地は別にする（{@link GeoMultiPolygon} と同じ）。 */
export interface WorldPiece {
  readonly outer: WorldRing;
  readonly holes: readonly WorldRing[];
}

/** 両端が 1 点だけで触れると、一周の外周と穴がその点を二度通る。普通の輪のまま残す。 */
export function hasRepeatedPoint({ outer, holes }: WorldPiece): boolean {
  const keys = [outer, ...holes].flatMap(({ points }) => points.map(samePointKey));
  return new Set(keys).size < keys.length;
}

export type WorldArea = readonly WorldPiece[];

/** 面の全部の輪の点。 */
export const pointsOf = (area: WorldArea): WorldCoordinate[] =>
  area.flatMap(({ outer, holes }) => [outer, ...holes].flatMap(({ points }) => points));

export const ordinaryRing = (points: readonly WorldCoordinate[]): OrdinaryRing => ({
  kind: WORLD_RING_KIND.Ordinary,
  points,
});

export const circlingRing = (points: readonly WorldCoordinate[], poleSide: PoleSide): CirclingRing => ({
  kind: WORLD_RING_KIND.Circling,
  points,
  poleSide,
});

/**
 * 世界の全部を囲む外周。極の側はどちらでも同じ土地なので、いつも北と書く。一周の線が 1 本でもあれば
 * 使わず、その線を外周にする（./world-area-ops の `assemble`）。
 */
export const WHOLE_WORLD_RING: CirclingRing = circlingRing([], POLE_SIDE.North);

export const isWholeWorldRing = (ring: WorldRing): boolean =>
  ring.kind === WORLD_RING_KIND.Circling && ring.points.length === 0;

/** 記録した輪 `ring` を、計算用の輪にする。種類は記録した値で決める。 */
export function worldRingOf(ring: Ring, points: readonly WorldCoordinate[]): WorldRing {
  return ring.circlingSide === undefined ? ordinaryRing(points) : circlingRing(points, ring.circlingSide);
}

/** 読めない輪を渡されたときの例外。先に {@link isReadableRing} で確かめられる。 */
export class UnreadableRingError extends Error {}

const TURN_CELLS = LONGITUDE_PERIOD * QUANTIZE_SCALE;
const HALF_TURN_CELLS = TURN_CELLS / 2;

const poleLat = (side: PoleSide): number => (side === POLE_SIDE.North ? POLE_LAT : -POLE_LAT);

/** 目盛りの整数の経度の差を、短いほうの差にする（ちょうど半周は正のまま）。 */
function shortStep(cells: number): number {
  const wrapped = ((cells % TURN_CELLS) + TURN_CELLS) % TURN_CELLS;
  return wrapped > HALF_TURN_CELLS ? wrapped - TURN_CELLS : wrapped;
}

/**
 * 一周の輪の、次の頂点までの経度の進み（目盛り）。
 *
 * 短いほうでつなぐ。3 点以上は、それで 360 度進む輪だけが一周になる。1 点は緯度の円。2 点は、
 * 短いほうの向きのまま元の点へ戻る。ちょうど 180 度離れた 2 点は、どちら回りでも同じなので
 * 東回りとする。0 点には辺が無い。
 *
 * 次の形は読めないので undefined: 経度が同じ 2 点、3 点以上でちょうど 180 度の辺がある形、進みが
 * 360 度でない形、極に頂点がある形。
 */
function circlingSteps(points: readonly WorldCoordinate[]): number[] | undefined {
  const n = points.length;
  if (n === 0) return [];
  if (points.some(isPole)) return undefined;
  const steps = points.map((p, i) => shortStep(toCell(points[(i + 1) % n]!.lon) - toCell(p.lon)));
  if (n === 1) steps[0] = TURN_CELLS;
  if (n === 2) {
    const first = steps[0]!;
    if (first === 0) return undefined;
    steps[1] = Math.sign(first) * TURN_CELLS - first;
  } else if (n > 2 && steps.includes(HALF_TURN_CELLS)) return undefined;
  return Math.abs(steps.reduce((sum, step) => sum + step, 0)) === TURN_CELLS ? steps : undefined;
}

/** 輪の、次の頂点までの経度の進み（目盛り。東が正）。読めない一周の輪は undefined。 */
export function edgeLonSteps(points: readonly WorldCoordinate[], circling: boolean): number[] | undefined {
  if (circling) return circlingSteps(points);
  return points.map((p, i) => shortStep(toCell(points[(i + 1) % points.length]!.lon) - toCell(p.lon)));
}

/**
 * 一周の輪の経路。極にいちばん近い頂点から、その 1 周先までを連続した経度で返す（頂点の数 +1 点）。
 * 始点は [-180, 180)。世界の全部なら、反対の極の線の 1 周分。読み方は {@link circlingSteps} を
 * 参照。
 */
export function circlingCourse(ring: CirclingRing, side: PoleSide = ring.poleSide): readonly WorldCoordinate[] | undefined {
  let bySide = courses.get(ring);
  if (bySide === undefined) courses.set(ring, (bySide = new Map()));
  if (!bySide.has(side)) {
    const course = computeCirclingCourse(ring, side);
    bySide.set(side, course === undefined ? undefined : Object.freeze(course));
  }
  return bySide.get(side);
}
/** {@link circlingCourse} を、輪と極の側ごとに覚えておく。 */
const courses = new WeakMap<CirclingRing, Map<PoleSide, readonly WorldCoordinate[] | undefined>>();

function computeCirclingCourse(ring: CirclingRing, side: PoleSide): WorldCoordinate[] | undefined {
  const points = ring.points.map(quantizeCoordinate);
  const steps = circlingSteps(points);
  if (steps === undefined) return undefined;
  const n = points.length;
  if (n === 0) return [-HALF_TURN_CELLS, HALF_TURN_CELLS].map((lon) => createCoordinate(lon / QUANTIZE_SCALE, -poleLat(side)));
  let start = 0;
  const poleward = side === POLE_SIDE.North ? 1 : -1;
  points.forEach((p, i) => {
    if (p.lat * poleward > points[start]!.lat * poleward) start = i;
  });
  let lon = shortStep(toCell(points[start]!.lon));
  if (lon === HALF_TURN_CELLS) lon = -HALF_TURN_CELLS;
  const out: WorldCoordinate[] = [];
  for (let k = 0; k <= n; k += 1) {
    const i = (start + k) % n;
    out.push(createCoordinate(lon / QUANTIZE_SCALE, points[i]!.lat));
    lon += steps[i]!;
  }
  return out;
}

/** 一周の輪の、辺ごとの中点。経度は [-180, 180)。読めなければ undefined。 */
export function circlingEdgeMidpoints(ring: CirclingRing): WorldCoordinate[] | undefined {
  const points = ring.points.map(quantizeCoordinate);
  const steps = circlingSteps(points);
  return steps?.map((step, i) => {
    const from = points[i]!;
    return foldedCoordinate(createCoordinate(
      (toCell(from.lon) + step / 2) / QUANTIZE_SCALE,
      (from.lat + points[(i + 1) % points.length]!.lat) / 2,
    ));
  });
}

/** 並べる周の範囲（両端を含む）。0 が {@link circlingCourse} の 1 周。 */
export interface TurnRange {
  readonly first: number;
  readonly last: number;
}

/** 1 周ちょうどの展開。面積と、相手の中を通る側の輪に使う。 */
const ONE_TURN: TurnRange = { first: 0, last: 0 };

/** {@link circlingCourse} を、西から東の向きにそろえたもの。始点は [-180, 180)。 */
function eastwardCourse(ring: CirclingRing, side: PoleSide): readonly WorldCoordinate[] {
  const course = circlingCourse(ring, side);
  if (course === undefined) throw new UnreadableRingError('unreadable circling ring');
  return course[course.length - 1]!.lon > course[0]!.lon ? course : shiftTurns([...course].reverse(), 1);
}

/**
 * 経度 `west`〜`east` で正しい形になる周の範囲。入り江が巻いていると 1 周分の海岸線が
 * 何周にもわたるので、掛かる周を全部入れる。
 */
function coveringTurns(ring: CirclingRing, west: number, east: number, side: PoleSide = ring.poleSide): TurnRange {
  const own = lonRange(eastwardCourse(ring, side));
  return {
    first: Math.ceil((west - own.east) / LONGITUDE_PERIOD),
    last: Math.floor((east - own.west) / LONGITUDE_PERIOD),
  };
}

/** 一周の輪郭の海岸線を、`range` の周だけ続けて並べる。西から東への向きに揃える。 */
export function circlingCoast(ring: CirclingRing, range: TurnRange, side: PoleSide = ring.poleSide): WorldCoordinate[] {
  const eastward = eastwardCourse(ring, side);
  const out: WorldCoordinate[] = [];
  for (let turn = range.first; turn <= range.last; turn += 1) {
    out.push(...shiftTurns(turn === range.last ? eastward : eastward.slice(0, -1), turn));
  }
  return out;
}

/** 一周の輪郭を、`side` の極の線までふさいだ普通の輪にする。 */
function closedToPole(ring: CirclingRing, range: TurnRange, side: PoleSide = ring.poleSide): GeoRing {
  const coast = circlingCoast(ring, range, side);
  const lat = poleLat(side);
  return [...coast, createCoordinate(coast[coast.length - 1]!.lon, lat), createCoordinate(coast[0]!.lon, lat)];
}

/** 読める輪か。読めない輪をほかの関数へ渡すと、{@link UnreadableRingError} になる。 */
export function isReadableRing(ring: WorldRing): boolean {
  return (ring.kind === WORLD_RING_KIND.Circling ? circlingCourse(ring) : developmentOf(ring).points) !== undefined;
}

/**
 * 普通の輪を連続した経度に直したもの。読めなければ `points` は undefined。`cells` は、
 * 比べるときに 1 度だけ作る。
 */
interface Development {
  readonly points: GeoRing | undefined;
  cells?: CellRing;
}

/** 輪ごとに覚えておく。輪の多い面では、穴の持ち主を探すだけでも、同じ輪を何度も直すことになる。 */
const developments = new WeakMap<OrdinaryRing, Development>();
function developmentOf(ring: OrdinaryRing): Development {
  let known = developments.get(ring);
  if (known === undefined) {
    const points = developedCorners(ring.points);
    known = { points: points === undefined ? undefined : Object.freeze(points) };
    developments.set(ring, known);
  }
  return known;
}

function developedOrdinary(ring: OrdinaryRing): GeoRing {
  const { points } = developmentOf(ring);
  if (points === undefined) throw new UnreadableRingError('unreadable ordinary ring');
  return points;
}

/** 普通の輪の展開を、目盛りの整数にしたもの。 */
function ordinaryCellsOf(ring: OrdinaryRing): CellRing {
  const development = developmentOf(ring);
  return (development.cells ??= toCellRing(developedOrdinary(ring)));
}

function lonRange(points: readonly WorldCoordinate[]): { readonly west: number; readonly east: number } {
  let west = Infinity;
  let east = -Infinity;
  for (const { lon } of points) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  return { west, east };
}

/** 輪を連続した 1 本にする。一周の輪は `range` の周だけ続ける（省けば 1 周）。 */
export function developedRing(ring: WorldRing, range: TurnRange = ONE_TURN): GeoRing {
  return ring.kind === WORLD_RING_KIND.Circling ? closedToPole(ring, range) : developedOrdinary(ring);
}

/**
 * 外周 `outer` に、穴 `hole` を合わせる周の数。範囲の中央が近い周にする。外周が 1 周より長く
 * 巻いていて、入りうる周が 2 つ以上あれば、形で収まる周を選ぶ。
 */
function holeTurns(outer: GeoRing, hole: GeoRing): number {
  const own = lonRange(outer);
  const { west, east } = lonRange(hole);
  const fitting = wholeTurnsOver(west, east, own.west, own.east)
    .filter((delta) => west + delta >= own.west && east + delta <= own.east)
    .map((delta) => delta / LONGITUDE_PERIOD);
  if (fitting.length > 1) {
    const cells = toCellRing(outer);
    const within = fitting.find(
      (turns) => ringContainment(cells, toCellRing(shiftTurns(hole, turns))) === RING_CONTAINMENT.Within,
    );
    if (within !== undefined) return within;
  }
  const at = ringLonExtentCenter(hole);
  return Math.round((anchorLonToRef(at, ringLonExtentCenter(outer)) - at) / LONGITUDE_PERIOD);
}

/**
 * 面 1 つを、経度 `west`〜`east` を覆う形に変換し、集合演算へ渡せる輪の配列として返す。通常の面は、
 * 範囲にかかる周回の複製を並べる。一周する面は、連続した 1 本の輪と穴にする。穴が外周の左右へはみ
 * 出すため、そのまま塗れる多角形ではない。
 */
function operandPiece(piece: WorldPiece, west: number, east: number): GeoMultiPolygon {
  if (piece.outer.kind === WORLD_RING_KIND.Ordinary) {
    const outer = developedOrdinary(piece.outer);
    const polygon: GeoPolygon = [
      outer,
      ...piece.holes.map((hole) => {
        const ring = developedRing(hole);
        return shiftTurns(ring, holeTurns(outer, ring));
      }),
    ];
    const range = lonRange(outer);
    return wholeTurnsOver(range.west, range.east, west, east).map((delta) =>
      polygon.map((ring) => shiftTurns(ring, delta / LONGITUDE_PERIOD)),
    );
  }
  const land = closedToPole(piece.outer, coveringTurns(piece.outer, west, east));
  const { west: from, east: to } = lonRange(land);
  const holes = piece.holes.flatMap((hole) =>
    hole.kind === WORLD_RING_KIND.Circling
      ? [closedToPole(hole, coveringTurns(hole, from, to))]
      : operandPiece({ outer: hole, holes: [] }, from, to).map(([ring]) => ring!),
  );
  return [[land, ...holes]];
}

/**
 * 面全体を、経度 `west`〜`east` を覆う形に変換し、集合演算へ渡せる輪の配列として返す。穴を先に差し
 * 引いてはいけない。端に丸めた点ができ、同じ海岸線を持つ相手とずれる。
 */
export function operandArea(area: WorldArea, west: number, east: number): GeoMultiPolygon {
  return area.flatMap((piece) => operandPiece(piece, west, east));
}

/** 面 1 つを、経度 `west`〜`east` を覆う普通の多角形にする。範囲の外は正しくない。 */
export function developedPiece(piece: WorldPiece, west: number, east: number): GeoMultiPolygon {
  const operand = operandPiece(piece, west, east);
  if (piece.outer.kind === WORLD_RING_KIND.Ordinary || piece.holes.length === 0) return operand;
  const [land, ...holes] = operand[0]!;
  const rest = difference([[land!]], holes.map((ring) => [ring]));
  if (!isOk(rest)) throw new UnreadableRingError('holes cannot be subtracted');
  return rest.result;
}

export function developedArea(area: WorldArea, west: number, east: number): GeoMultiPolygon {
  return area.flatMap((piece) => developedPiece(piece, west, east));
}

/** 点（経度・緯度の目盛りの整数か、その半分）が輪の内側にあるか。 */
function locateCellInRing(point: WorldCoordinate, ring: WorldRing): PointLocation {
  const side = Math.abs(point.lat) !== POLE_LAT * QUANTIZE_SCALE
    ? undefined
    : point.lat > 0 ? POLE_SIDE.North : POLE_SIDE.South;
  if (isWholeWorldRing(ring)) return Math.abs(point.lat) > POLE_LAT * QUANTIZE_SCALE ? POINT_LOCATION.Outside : POINT_LOCATION.Inside;
  if (ring.kind === WORLD_RING_KIND.Circling) {
    if (side !== undefined) return side === ring.poleSide ? POINT_LOCATION.Inside : POINT_LOCATION.Outside;
    const lon = ((((point.lon + HALF_TURN_CELLS) % TURN_CELLS) + TURN_CELLS) % TURN_CELLS) - HALF_TURN_CELLS;
    return pointInCells({ lon, lat: point.lat }, [wideCellsOf(ring, -180, 180).cells]);
  }
  if (side !== undefined) {
    return ring.points.some((p) => toCell(p.lat) === point.lat) ? POINT_LOCATION.Boundary : POINT_LOCATION.Outside;
  }
  const cells = ordinaryCellsOf(ring);
  if (cells.box === undefined) return POINT_LOCATION.Outside;
  let found: PointLocation = POINT_LOCATION.Outside;
  const first = Math.ceil((cells.box.west - point.lon) / TURN_CELLS);
  const last = Math.floor((cells.box.east - point.lon) / TURN_CELLS);
  for (let turn = first; turn <= last; turn += 1) {
    const at = pointInCells({ lon: point.lon + turn * TURN_CELLS, lat: point.lat }, [cells.cells]);
    if (at === POINT_LOCATION.Inside) return at;
    if (at === POINT_LOCATION.Boundary) found = at;
  }
  return found;
}

/** 点（目盛りの整数か、その半分）が土地の中にあるか。 */
export function locateCell(point: WorldCoordinate, area: WorldArea): PointLocation {
  let found: PointLocation = POINT_LOCATION.Outside;
  for (const piece of area) {
    let at = locateCellInRing(point, piece.outer);
    for (const hole of at === POINT_LOCATION.Inside ? piece.holes : []) {
      const inHole = locateCellInRing(point, hole);
      if (inHole === POINT_LOCATION.Inside) at = POINT_LOCATION.Outside;
      if (inHole === POINT_LOCATION.Boundary) at = POINT_LOCATION.Boundary;
      if (at !== POINT_LOCATION.Inside) break;
    }
    if (at === POINT_LOCATION.Inside) return at;
    if (at === POINT_LOCATION.Boundary) found = at;
  }
  return found;
}

/** 点が土地の中にあるか。経度はどの周の値でもよい。 */
export function locateInWorldArea(point: WorldCoordinate, area: WorldArea): PointLocation {
  return locateCell({ lon: toCell(point.lon), lat: toCell(point.lat) }, area);
}

/**
 * 面の緯度の範囲（度）。一周する外周は土地の側の極まで、世界全体は両方の極まで含める。読めない
 * 輪があれば undefined を返す。
 */
export function worldAreaLatRange(area: WorldArea): { readonly south: number; readonly north: number } | undefined {
  let south = Infinity;
  let north = -Infinity;
  for (const { outer, holes } of area) {
    if (![outer, ...holes].every(isReadableRing)) return undefined;
    if (isWholeWorldRing(outer)) return { south: -POLE_LAT, north: POLE_LAT };
    for (const { lat } of outer.points) {
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    }
    if (outer.kind === WORLD_RING_KIND.Ordinary) continue;
    if (outer.poleSide === POLE_SIDE.North) north = POLE_LAT;
    else south = -POLE_LAT;
  }
  return { south, north };
}

/** 展開した外周を足し、直後にその穴を引く。同じ順を、度の面積と格子の厳密面積の両方で使う。 */
function sumRings<T>(
  area: WorldArea,
  measure: (ring: GeoRing) => T,
  zero: T,
  accumulate: (total: T, value: T, hole: boolean) => T,
): T {
  let total = zero;
  for (const { outer, holes } of area) {
    total = accumulate(total, measure(developedRing(outer)), false);
    for (const hole of holes) total = accumulate(total, measure(developedRing(hole)), true);
  }
  return total;
}

const accumulateNumber = (total: number, value: number, hole: boolean): number =>
  hole ? total - value : total + value;
const accumulateBigInt = (total: bigint, value: bigint, hole: boolean): bigint =>
  hole ? total - value : total + value;

/** 地図の平面の上の面積（度の 2 乗）。一周の輪は、地図の上下の端までを内側に数える。 */
export function worldAreaDeg2(area: WorldArea): number {
  return sumRings(area, (ring) => Math.abs(planarRingSignedAreaX2(ring)) / 2, 0, accumulateNumber);
}

/**
 * 地図の格子の整数で数えた面積の 2 倍。座標を丸めた後の面積を、倍精度の端数なしで比べる。
 * 普通の面と一周の面を同じように展開し、領土を足して穴を引く。
 */
export function exactCellAreaX2(area: WorldArea): bigint {
  return sumRings(area, (ring) => {
    const signed = cellRingSignedAreaX2(toCellCoordinates(ring));
    return signed < 0n ? -signed : signed;
  }, 0n, accumulateBigInt);
}

/** 惑星の上の面積（km²）。極の線の長い辺は、短いほうと間違えられないように分けてから渡す。 */
export function worldAreaKm2(area: WorldArea, geoParams: GeoParams): number {
  return sumRings(area, (ring) => ringAreaKm2(subdivideLongEdges([[ring]])[0]![0]!, geoParams), 0, accumulateNumber);
}

interface WideCells {
  readonly west: number;
  readonly east: number;
  readonly cells: CellRing;
}

/** 展開した一周の輪。1 つの外周を多くの輪と比べるので、輪ごとに覚える。 */
const wideCells = new WeakMap<CirclingRing, WideCells>();

/**
 * 経度 `west`〜`east` で正しい、一周の輪。最初は [-360, 360] で作り、それより広い範囲が
 * 要るときだけ作り直す。
 */
function wideCellsOf(ring: CirclingRing, west: number, east: number): CellRing {
  const known = wideCells.get(ring);
  if (known !== undefined && known.west <= west && known.east >= east) return known.cells;
  const range = {
    west: Math.min(known?.west ?? -LONGITUDE_PERIOD, west),
    east: Math.max(known?.east ?? LONGITUDE_PERIOD, east),
  };
  const cells = toCellRing(closedToPole(ring, coveringTurns(ring, range.west, range.east)));
  wideCells.set(ring, { ...range, cells });
  return cells;
}

/** 輪 `inner` が輪 `outer` の中に収まるか。経度の周は違っていてもよい。 */
export function worldRingContainment(outer: WorldRing, inner: WorldRing): RingContainment {
  if (isWholeWorldRing(outer)) return RING_CONTAINMENT.Within;
  if (outer.kind === WORLD_RING_KIND.Circling) {
    if (inner.kind === WORLD_RING_KIND.Circling) {
      // 同じ極の側へ閉じて比べる。閉じる経線が相手の海岸線を横切ることがあるので、両方の向きで
      // 収まらないときだけ、交わるとする。反対の極へ広がる輪は、交わらなくても収まらない。
      const side = outer.poleSide;
      const one = closedToPole(inner, ONE_TURN, side);
      const at = lonRange(one);
      if (ringContainment(wideCellsOf(outer, at.west, at.east), toCellRing(one)) === RING_CONTAINMENT.Within) {
        return inner.poleSide === side ? RING_CONTAINMENT.Within : RING_CONTAINMENT.Outside;
      }
      const own = closedToPole(outer, ONE_TURN);
      const { west, east } = lonRange(own);
      const reverse = ringContainment(
        toCellRing(closedToPole(inner, coveringTurns(inner, west, east, side), side)),
        toCellRing(own),
      );
      return reverse === RING_CONTAINMENT.Within ? RING_CONTAINMENT.Outside : RING_CONTAINMENT.Crosses;
    }
    const ring = developedOrdinary(inner);
    const center = ringLonExtentCenter(ring);
    const turns = Math.round((anchorLonToRef(center, 0) - center) / LONGITUDE_PERIOD);
    const placed = shiftTurns(ring, turns);
    const { west, east } = lonRange(placed);
    return ringContainment(wideCellsOf(outer, west, east), toCellRing(placed));
  }
  if (inner.kind === WORLD_RING_KIND.Circling) {
    // 普通の輪は一周の輪を収められない。海岸線が交わるかだけを、逆向きに比べて答える。
    return worldRingContainment(inner, outer) === RING_CONTAINMENT.Crosses
      ? RING_CONTAINMENT.Crosses
      : RING_CONTAINMENT.Outside;
  }
  const outerRing = developedOrdinary(outer);
  const innerRing = developedOrdinary(inner);
  const cells = ordinaryCellsOf(outer);
  const a = lonRange(outerRing);
  const b = lonRange(innerRing);
  let found: RingContainment = RING_CONTAINMENT.Outside;
  for (const delta of wholeTurnsOver(b.west, b.east, a.west, a.east)) {
    const turns = delta / LONGITUDE_PERIOD;
    const relation = ringContainment(cells, turns === 0 ? ordinaryCellsOf(inner) : toCellRing(shiftTurns(innerRing, turns)));
    if (relation === RING_CONTAINMENT.Within) return relation;
    if (relation === RING_CONTAINMENT.Crosses) found = relation;
  }
  return found;
}

/** 2 つの輪の内側どうしが重なるか（穴は見ない）。辺や角で接するだけなら重ならない。 */
export function worldRingsOverlap(a: WorldRing, b: WorldRing): boolean {
  if (a.kind !== WORLD_RING_KIND.Circling && b.kind === WORLD_RING_KIND.Circling) return worldRingsOverlap(b, a);
  const ringB = toCellRing(developedRing(b));
  const [west, east] = [ringB.box!.west / QUANTIZE_SCALE, ringB.box!.east / QUANTIZE_SCALE];
  // 一周の輪は、覚えてある形を使う。島と比べるたびに海岸線の全部を並べ直さない。
  if (a.kind === WORLD_RING_KIND.Circling) return landsOverlap([wideCellsOf(a, west, east)], [ringB]);
  return developedPiece({ outer: a, holes: [] }, west, east).some((copy) => landsOverlap(copy.map(toCellRing), [ringB]));
}

export interface CoastLine {
  readonly points: readonly WorldCoordinate[];
  readonly closed: boolean;
}

/**
 * 一周する輪の塗り 1 つ。`coast` から `to` までの帯で、`to` は極の緯度か、もう 1 本の海岸線
 * （一周する穴）である。海岸線はどちらも西から東への 1 周分なので、何周でも続けて並べられる。
 */
export interface CoastBand {
  readonly coast: GeoRing;
  readonly to: GeoRing | number;
  /** `coast` が海岸線でなく地図の端の線（世界の全部）なら真。塗るだけで、線は引かない。 */
  readonly unlined?: true;
}

/**
 * 面 1 つを描画するときの形。帯と輪を 1 つのパスにまとめ、偶奇の規則で塗る。輪郭線は、一周する
 * 輪では海岸線に、通常の輪では `lines` に引く。極の線と、閉じるための経線には引かない。世界全体を
 * 囲む外周の帯（`unlined`）にも引かない。
 */
export interface WorldPieceOutline {
  readonly bands: readonly CoastBand[];
  readonly rings: readonly { readonly points: GeoRing; readonly lines: readonly CoastLine[] }[];
}

/** 普通の輪の、極の線に沿う辺を除いた輪郭線。 */
function ordinaryCoast(ring: GeoRing): CoastLine[] {
  const n = ring.length;
  const alongPole = (i: number): boolean => isPoleLineEdge(ring[i]!, ring[(i + 1) % n]!);
  const first = ring.findIndex((_, i) => alongPole(i));
  if (first < 0) return [{ points: ring, closed: true }];
  const lines: WorldCoordinate[][] = [[]];
  for (let k = 1; k <= n; k += 1) {
    const i = (first + k) % n;
    lines[lines.length - 1]!.push(ring[i]!);
    if (alongPole(i)) lines.push([]);
  }
  return lines.filter((points) => points.length > 1).map((points) => ({ points, closed: false }));
}

/** 面 1 つの描く形（{@link WorldPieceOutline}）。画面の位置によらない。 */
export function worldPieceOutline({ outer, holes }: WorldPiece): WorldPieceOutline {
  const circles: CirclingRing[] = [];
  const rings: WorldPieceOutline['rings'][number][] = [];
  for (const ring of [outer, ...holes]) {
    if (ring.kind === WORLD_RING_KIND.Circling) circles.push(ring);
    else {
      const points = developedOrdinary(ring);
      rings.push({ points, lines: ordinaryCoast(points) });
    }
  }
  const bands: CoastBand[] = [];
  for (let i = 0; i < circles.length; i += 1) {
    const circle = circles[i]!;
    const next = circles[i + 1];
    // 外周と一周の穴が同じ極の側なら、間の帯だけを塗る。重ねて打ち消すと、地図の端に細い線が
    // 残ることがある。
    const paired = next?.poleSide === circle.poleSide;
    bands.push({
      coast: circlingCoast(circle, ONE_TURN),
      to: paired ? circlingCoast(next!, ONE_TURN) : poleLat(circle.poleSide),
      ...(isWholeWorldRing(circle) ? { unlined: true as const } : {}),
    });
    if (paired) i += 1;
  }
  return { bands, rings };
}

/** 面の輪を 1 周分だけ並べたもの。範囲を測るのに使う。穴の周は外周とそろわない。 */
export function oneTurnRings(area: WorldArea): GeoMultiPolygon {
  return area.map(({ outer, holes }) => [outer, ...holes].map((ring) => developedRing(ring)));
}

/** 名前を置く経度の候補の間隔（度）。 */
const LABEL_LON_STEP = 10;

/**
 * 一周する面の、名前を置く点。土地の幅（経線に沿って測る）がいちばん広い所の中央。同じ幅なら経度
 * 0 度に近いほう。頂点の平均では、土地の外に出ることがある。境の上に来る点は選ばない。
 */
export function circlingLabelPoint(piece: WorldPiece): WorldCoordinate {
  const { bands, rings } = worldPieceOutline(piece);
  const lines: { readonly points: GeoRing; readonly closed: boolean; readonly west: number; readonly east: number }[] = [];
  const poles: number[] = [];
  const add = (points: GeoRing, closed: boolean): void => {
    lines.push({ points, closed, ...lonRange(points) });
  };
  for (const { coast, to } of bands) {
    add(coast, false);
    if (typeof to === 'number') poles.push(to);
    else add(to, false);
  }
  for (const { points } of rings) add(points, true);
  const crossings = (lon: number): number[] => {
    const lats = [...poles];
    for (const { points, closed, west, east } of lines) {
      for (const delta of wholeTurnsOver(west, east, lon, lon)) {
        const at = lon - delta;
        for (let i = 0; i < points.length - (closed ? 0 : 1); i += 1) {
          const a = points[i]!;
          const b = points[(i + 1) % points.length]!;
          if (a.lon > at !== b.lon > at) lats.push(a.lat + ((b.lat - a.lat) * (at - a.lon)) / (b.lon - a.lon));
        }
      }
    }
    return lats.sort((a, b) => a - b);
  };
  const onLand = (point: WorldCoordinate): boolean => locateInWorldArea(point, [piece]) === POINT_LOCATION.Inside;
  // 土地が細く、中央が全部境の上になるときだけ `edge` を使う。
  let best = { width: 0, lon: 0, lat: bands[0]?.coast[0]?.lat ?? 0 };
  let edge = best;
  for (let k = 0; k < LONGITUDE_PERIOD / LABEL_LON_STEP; k += 1) {
    const lon = (k % 2 === 0 ? -k / 2 : (k + 1) / 2) * LABEL_LON_STEP;
    const lats = crossings(lon);
    for (let i = 0; i + 1 < lats.length; i += 2) {
      const width = lats[i + 1]! - lats[i]!;
      const lat = (lats[i]! + lats[i + 1]!) / 2;
      if (width <= best.width + 1 / QUANTIZE_SCALE) continue;
      if (onLand({ lon, lat })) best = { width, lon, lat };
      else if (width > edge.width + 1 / QUANTIZE_SCALE) edge = { width, lon, lat };
    }
  }
  const { lon, lat } = best.width > 0 ? best : edge;
  return createCoordinate(lon, lat);
}
