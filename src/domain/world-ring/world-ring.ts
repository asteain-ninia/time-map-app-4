// 世界を一周する輪郭（極を含む土地）の、面の計算の土台。内外・面積・収まり・重なり・塗りの形を求める。
//
// 輪郭は 2 種類ある。「普通」は 3 点以上で閉じる輪、「一周」は経度を 360 度進んで元の点へ戻る輪で、どちらの極の
// 側が内側かを持つ。極にも地図の左右の端にも、点や辺を持たない。世界の全部は、点が 0 個の一周の輪郭（{@link WHOLE_WORLD_RING}）を
// 外周にする。海が普通の穴だけの形は、この外周に穴をあけた形になる。
//
// 計算のやり方: 一周の輪郭を経度 180 度では切らない。極にいちばん近い頂点から始めて連続の経度へ展開し、その頂点の
// 経線と極の線（緯度 ±90 度）でふさいで、普通の多角形にする。その頂点より極の側は全部内側なので、ふさぐ経線は
// 海岸線と交わらない（途中で経度が戻る入り江があっても、展開した輪は自分と交わらない）。実在の辺を切らないので、
// 切り口を目盛りへ丸めた点ができず、元へ戻すときに元の頂点と辺がそのまま残る。
// 経度は 360 度で元へ戻るので、相手と比べるときは、続けて何周分も展開した形を使う。
//
// 種類と極の側は、輪ごとに記録された値を使い、頂点の並びからは推測しない。極に触れる普通の輪郭の読み方は
// ./pole-corner。
//
// 純粋（I/O・時計・乱数なし）。集合演算と分割は ./world-area-ops。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { ringAreaKm2 } from '../geo/geodesy';
import type { GeoParams } from '../geo/geo-params';
import { subdivideLongEdges } from '../geo/long-edge';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { anchorLonToRef, foldedCoordinate, LONGITUDE_PERIOD, ringLonExtentCenter, wholeTurnsOver } from '../geo/seam';
import { difference, isOk } from '../geometry/boolean-ops';
import { pointInCells, POINT_LOCATION, type PointLocation } from '../geometry/predicates';
import { quantizeCoordinate, QUANTIZE_SCALE, toCell } from '../geometry/quantize';
import { landsOverlap, RING_CONTAINMENT, ringContainment, toCellRing, type CellRing, type RingContainment } from '../geometry/ring-relation';
import type { GeoMultiPolygon, GeoPolygon, GeoRing } from '../geometry/types';
import { POLE_SIDE, type PoleSide, type Ring } from '../ring';
import { developedCorners, isPole, isPoleLineEdge, POLE_LAT, shiftTurns } from './pole-corner';

export const WORLD_RING_KIND = { Ordinary: 'ordinary', Circling: 'circling' } as const;

export interface OrdinaryRing {
  readonly kind: typeof WORLD_RING_KIND.Ordinary;
  readonly points: readonly WorldCoordinate[];
}

/** 世界を一周する輪郭。1 点なら、その緯度の円。0 点なら、線が 1 本も無い世界の全部（{@link WHOLE_WORLD_RING}）。 */
export interface CirclingRing {
  readonly kind: typeof WORLD_RING_KIND.Circling;
  readonly points: readonly WorldCoordinate[];
  /** 輪の内側（外周なら土地、穴なら穴）が広がる極の側。 */
  readonly poleSide: PoleSide;
}

export type WorldRing = OrdinaryRing | CirclingRing;

/** 外周 1 つと、その穴。穴の中の飛び地は別の 1 片にする（{@link GeoMultiPolygon} と同じ決まり）。 */
export interface WorldPiece {
  readonly outer: WorldRing;
  readonly holes: readonly WorldRing[];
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
 * 世界の全部を囲む外周。海岸線が 1 本も無いので、点を持たない。極の側はどちらと書いても同じ土地なので、いつも北と書く。
 * 一周の線が 1 本でもある土地の外周には使わず、その線を外周にする（./world-area-ops の `assemble`）。
 */
export const WHOLE_WORLD_RING: CirclingRing = circlingRing([], POLE_SIDE.North);

export const isWholeWorldRing = (ring: WorldRing): boolean =>
  ring.kind === WORLD_RING_KIND.Circling && ring.points.length === 0;

/** 記録の輪 `ring` を、その頂点の座標 `points` で計算の輪郭に直す。種類は記録した値で決める。 */
export function worldRingOf(ring: Ring, points: readonly WorldCoordinate[]): WorldRing {
  return ring.circlingSide === undefined ? ordinaryRing(points) : circlingRing(points, ring.circlingSide);
}

/** 読めない輪郭を渡されたときの例外。呼ぶ側は {@link isReadableRing} で先に確かめられる。 */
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
 * 一周の輪郭の、頂点ごとの次の頂点までの経度の進み（目盛りの整数）。
 *
 * 隣り合う頂点は短いほうでつなぐ。3 点以上は、それで 360 度進む輪だけが一周になる。1 点は緯度の円、2 点は、短いほうで
 * 進んだ向きのまま元の点へ戻る。ちょうど 180 度離れた 2 点は、どちら回りでも同じ 2 本の線分になるので、東回りとする。
 * 0 点（世界の全部）は辺が無い。
 * 次の形は、どちら回りか決まらないか一周しないので undefined を返す: 2 点の経度が同じ形、3 点以上でちょうど 180 度の辺を
 * 持つ形、進みが 360 度でない形、極に頂点を持つ形。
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

/** 輪の、頂点ごとの次の頂点までの経度の進み（目盛りの整数。東が正）。読めない一周の輪は undefined。 */
export function edgeLonSteps(points: readonly WorldCoordinate[], circling: boolean): number[] | undefined {
  if (circling) return circlingSteps(points);
  return points.map((p, i) => shortStep(toCell(points[(i + 1) % points.length]!.lon) - toCell(p.lon)));
}

/**
 * 一周の輪郭の道のり。極にいちばん近い頂点から始めて、その頂点の 1 周先まで（両端を含むので、頂点の数 + 1 点）を、
 * 連続の経度で返す。始点の経度は [-180, 180) にある。辺の進み方と読めない形は {@link circlingSteps} の決まりによる。
 * 世界の全部は、反対の極の線の 1 周分にする。`side` の極までふさぐと、世界の全部の四角になる。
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
/**
 * 輪と極の側ごとの {@link circlingCourse}。読めるかの確かめ・範囲・展開がそれぞれ同じ道のりを使う。輪は書き替えない値で、
 * 控えは輪が使われなくなれば一緒に捨てる。
 */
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

/** 一周の輪郭の、頂点ごとの次の頂点までの辺の中点。経度は [-180, 180) にある。読めない輪は undefined。 */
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

/** 展開する周の範囲（両端を含む）。0 が {@link circlingCourse} の 1 周。 */
export interface TurnRange {
  readonly first: number;
  readonly last: number;
}

/** 1 周ちょうどの展開。面積と、相手の中を通る側の輪に使う。 */
const ONE_TURN: TurnRange = { first: 0, last: 0 };

/** {@link circlingCourse} を、西から東への向きに揃えたもの。始点の経度は [-180, 180) にある。 */
function eastwardCourse(ring: CirclingRing, side: PoleSide): readonly WorldCoordinate[] {
  const course = circlingCourse(ring, side);
  if (course === undefined) throw new UnreadableRingError('unreadable circling ring');
  return course[course.length - 1]!.lon > course[0]!.lon ? course : shiftTurns([...course].reverse(), 1);
}

/**
 * 経度 `west`〜`east` の形が正しくなる周の範囲。1 周分の海岸線は、入り江が巻いていると何周分もの経度に渡るので、
 * その範囲に掛かる周を全部入れる。ふさぐ経線は `west`〜`east` の外に出る。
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

/** 輪郭を読めるか。読めない輪郭を、このモジュールのほかの関数へ渡すと {@link UnreadableRingError} を投げる。 */
export function isReadableRing(ring: WorldRing): boolean {
  return (ring.kind === WORLD_RING_KIND.Circling ? circlingCourse(ring) : developmentOf(ring).points) !== undefined;
}

/** 普通の輪を連続の経度へ直したもの。`points` は、読めない輪では undefined。`cells` は、比べるときに 1 度だけ作る。 */
interface Development {
  readonly points: GeoRing | undefined;
  cells?: CellRing;
}

/**
 * 輪ごとの展開。読めるかの確かめ・広さ・穴の持ち主探しが、同じ輪を何度も展開する。輪の多い面では、持ち主探しだけで
 * 組の数だけ展開し直すことになる。輪は書き替えない値で、控えは輪が使われなくなれば一緒に捨てる。
 */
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

/** 経度の範囲（度。両端を含む）。 */
export interface LonSpan {
  readonly west: number;
  readonly east: number;
}

function lonRange(points: readonly WorldCoordinate[]): LonSpan {
  let west = Infinity;
  let east = -Infinity;
  for (const { lon } of points) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  return { west, east };
}

/** 輪を 1 つの連続の輪に直す（一周の輪郭は `range` の周だけ続ける。既定は 1 周ちょうど）。 */
export function developedRing(ring: WorldRing, range: TurnRange = ONE_TURN): GeoRing {
  return ring.kind === WORLD_RING_KIND.Circling ? closedToPole(ring, range) : developedOrdinary(ring);
}

/**
 * 普通の外周 `outer` に、穴 `hole` を合わせる周の数。経度の範囲の真ん中が近い周に置く。外周が 1 周より長く巻いていて、
 * 穴の入りうる周が 2 つ以上あるときは、輪の形で収まる周を選ぶ。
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
 * 1 片を、経度 `west`〜`east` を覆う形にして、集合演算へそのまま渡せる輪の並びで返す。普通の片は、範囲に掛かる周の全部の
 * 写しを並べる。一周の片は続けて展開した 1 本の輪と、その穴の輪にする。一周の穴は外周と極の線を共有し、外周の左右へ
 * はみ出すので、そのまま塗れる多角形ではない（集合演算は、外周の内側で穴の外側の所を土地と読む）。範囲の外の形は
 * 正しくない。`ordinary` を渡すと、普通の輪の写しをその範囲に掛かる周だけにする（正しい範囲もそこまでになる）。
 */
function operandPiece(piece: WorldPiece, west: number, east: number, ordinary?: LonSpan): GeoMultiPolygon {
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
    return wholeTurnsOver(range.west, range.east, ordinary?.west ?? west, ordinary?.east ?? east).map((delta) =>
      polygon.map((ring) => shiftTurns(ring, delta / LONGITUDE_PERIOD)),
    );
  }
  const land = closedToPole(piece.outer, coveringTurns(piece.outer, west, east));
  const { west: from, east: to } = lonRange(land);
  const holes = piece.holes.flatMap((hole) =>
    hole.kind === WORLD_RING_KIND.Circling
      ? [closedToPole(hole, coveringTurns(hole, from, to))]
      : operandPiece({ outer: hole, holes: [] }, from, to, ordinary).map(([ring]) => ring!),
  );
  return [[land, ...holes]];
}

/**
 * 面を、経度 `west`〜`east` を覆う形にして、集合演算へそのまま渡せる輪の並びで返す。穴を先に引くと、展開の端で切れた
 * 所に丸めた点ができ、同じ海岸線を持つ相手とほとんど重なる別の線になる。引くのは集合演算の 1 回に任せる。
 */
export function operandArea(area: WorldArea, west: number, east: number, ordinary?: LonSpan): GeoMultiPolygon {
  return area.flatMap((piece) => operandPiece(piece, west, east, ordinary));
}

/** 面の辺のうち、いちばん長いものの経度の幅（度）。 */
export function longestEdgeLon(area: WorldArea): number {
  let longest = 0;
  for (const { outer, holes } of area) {
    for (const ring of [outer, ...holes]) {
      const line = ring.kind === WORLD_RING_KIND.Circling ? eastwardCourse(ring, ring.poleSide) : developedOrdinary(ring);
      let last = ring.kind === WORLD_RING_KIND.Circling ? line[0]! : line[line.length - 1]!;
      for (const p of line) {
        longest = Math.max(longest, Math.abs(p.lon - last.lon));
        last = p;
      }
    }
  }
  return longest;
}

/** 1 片を、経度 `west`〜`east` を覆う普通の多角形の集まりにする。範囲の外の形は正しくない。 */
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

// --- 1. 内外 ----------------------------------------------------------------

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

/** 面の緯度の範囲（度）。一周の外周は土地の側の極まで、世界の全部は両方の極まで届く。読めない輪があれば undefined。 */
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

// --- 2. 面積 ----------------------------------------------------------------

function sumRings(area: WorldArea, measure: (ring: GeoRing) => number): number {
  let total = 0;
  for (const { outer, holes } of area) {
    total += measure(developedRing(outer));
    for (const hole of holes) total -= measure(developedRing(hole));
  }
  return total;
}

/** 地図の平面の上の面積（度の 2 乗）。一周の輪は、地図の上下の端までを内側に数える。 */
export function worldAreaDeg2(area: WorldArea): number {
  return sumRings(area, (ring) => Math.abs(planarRingSignedAreaX2(ring)) / 2);
}

/** 惑星の上の面積（km²）。極の線の長い辺は、測る関数が短いほうへ読み替えないように割ってから渡す。 */
export function worldAreaKm2(area: WorldArea, geoParams: GeoParams): number {
  return sumRings(area, (ring) => ringAreaKm2(subdivideLongEdges([[ring]])[0]![0]!, geoParams));
}

// --- 5. 収まりと重なり ------------------------------------------------------

interface WideCells {
  readonly west: number;
  readonly east: number;
  readonly cells: CellRing;
}

/** 展開した一周の輪。1 つの外周を多くの輪と比べるので、輪ごとに覚える。 */
const wideCells = new WeakMap<CirclingRing, WideCells>();

/**
 * 経度 `west`〜`east` で正しい、展開した一周の輪。真ん中を [-180, 180) に置いた 1 周以下の輪が入る [-360, 360] を
 * 最初に作り、それより広い範囲が要るときだけ作り直す。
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

/** `inner` の輪が `outer` の輪の中に収まるか。経度の周はどう違っていてもよい。 */
export function worldRingContainment(outer: WorldRing, inner: WorldRing): RingContainment {
  if (isWholeWorldRing(outer)) return RING_CONTAINMENT.Within;
  if (outer.kind === WORLD_RING_KIND.Circling) {
    if (inner.kind === WORLD_RING_KIND.Circling) {
      // 同じ極の側へふさいで海岸線どうしを比べる。1 周の形をふさぐ経線は、`inner` のほうが広いと `outer` の海岸線を
      // 横切るので、両方の向きで収まらないときだけ交わると答える。内側が反対の極へ広がる輪は、交わらなくても収まらない。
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
  // 海岸線の展開は輪ごとに覚えたものを使う。多くの島と比べるとき、島ごとに海岸線の全部を展開し直さない。
  if (a.kind === WORLD_RING_KIND.Circling) return landsOverlap([wideCellsOf(a, west, east)], [ringB]);
  return developedPiece({ outer: a, holes: [] }, west, east).some((copy) => landsOverlap(copy.map(toCellRing), [ringB]));
}

// --- 6. 塗りの形 ------------------------------------------------------------

export interface CoastLine {
  readonly points: readonly WorldCoordinate[];
  readonly closed: boolean;
}

/**
 * 一周の輪の塗り 1 つ。`coast` から `to` までの帯で、`to` は極の線の緯度か、もう 1 本の海岸線（一周の穴）。
 * どちらの海岸線も西から東への 1 周分で、終わりの点は始まりの点の 360 度東にある。何周分でも続けて並べられる。
 */
export interface CoastBand {
  readonly coast: GeoRing;
  readonly to: GeoRing | number;
  /** `coast` が海岸線でなく地図の端の線（世界の全部）なら真。塗るだけで、線は引かない。 */
  readonly unlined?: true;
}

/**
 * 1 片の描く形。帯と輪を 1 つの道にまとめて偶奇で塗ると、片の土地になる。線は、一周の輪では海岸線（帯の 2 本）、
 * 普通の輪では `lines` に引く。極の線と、ふさいだ経線は線に入らない。世界の全部を囲む外周の帯（`unlined`）にも引かない。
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

/** 1 片の描く形（{@link WorldPieceOutline}）。画面の位置によらない。 */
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
    // 外周と一周の穴は同じ極の側へ広がるので、間の帯だけを塗る。極の線で重ねて打ち消すと、地図の端に細い線が残りうる。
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

/** 面の輪を 1 周分だけ展開したもの。範囲（外接の矩形）を測るために使う。穴の周は外周と揃わない。 */
export function oneTurnRings(area: WorldArea): GeoMultiPolygon {
  return area.map(({ outer, holes }) => [outer, ...holes].map((ring) => developedRing(ring)));
}

/** 名前を置く経度の候補の間隔（度）。 */
const LABEL_LON_STEP = 10;

/**
 * 一周の片の名前を置く点。経線に沿って測った土地の幅がいちばん広い所の真ん中で、同じ幅なら経度 0 度に近い所。
 * 頂点の平均は、極を囲む土地では土地の外へ出る。経線が輪郭の縦の辺にちょうど重なると、片側の幅しか測れず、真ん中が
 * 境の上に来ることがある。その点は選ばない。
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
  // 土地が細くて、測った真ん中が全部境の上になるときだけ、`edge`（境の上でいちばん広い所）を使う。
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
