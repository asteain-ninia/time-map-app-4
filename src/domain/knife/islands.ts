// 外周が 2 つ以上ある面を分断線で分けたときの、島ごとの行き先（B69）。
//
// 線を描いた所だけを切る。開いた線が通らない島は元の地物に残り、閉じた線・一周する線では元の幾何の側に入る。
// 引き継ぎ先を選ぶ画面で、島ごとに行き先を変えられる。片の形と切り口は、いつもここで組み直した結果（`SplitResult.pieces`・`edgeCuts`）を
// 読む。純粋。

import { wrapLonDeg } from '../geo/longitude';
import { samePointKey } from '../geo/seam';
import { cellRingSignedAreaX2 } from '../geo/planar-area';
import { QUANTIZE_SCALE, toCell, toCellCoordinates } from '../geometry/quantize';
import type { GeoRing } from '../geometry/types';
import { BOOLEAN_OP } from '../geometry/boolean-ops';
import { combineWorldAreas } from '../world-ring/world-area-ops';
import { developedRing, WORLD_RING_KIND, type WorldArea, type WorldPiece, type WorldRing } from '../world-ring/world-ring';
import { hasOneCellWidth, withoutPassingPoints, worldAreaOfPlanar } from '../world-ring/world-land';
import { ringHasOneCellWidth } from './closed-split-width';
import type { EdgeCutPoint, SplitResult, SplitSide } from './split-geometry';

/** 外周 1 つ分の土地。閉じた線・一周する線では、固定して切った複数の土地をまとめることもある。 */
export interface SplitOutline {
  /** 切る前の土地。 */
  readonly whole: SplitSide;
  /** 線が通った所の、線の左側と右側。線が通らなければ無い。 */
  readonly halves?: readonly [SplitSide, SplitSide];
  /** 閉じた線・一周する線で、切られなかった島が初めに属する側。 */
  readonly defaultSide?: 0 | 1;
  /** 切り口。`checkSplittable` では付けず、`executeSplit` が付ける。 */
  readonly edgeCuts?: readonly EdgeCutPoint[];
  /** 線を延ばした先でも切れているか。省略＝偽。 */
  readonly cutsBeyondLine?: boolean;
}

export interface SplitOutlines {
  /** いつも線で切る土地。開いた線では {@link largestFirst} の先頭が入る。閉じた線・一周する線では空の場合もある。 */
  readonly fixed: readonly SplitOutline[];
  /** 行き先を変えられる島。{@link largestFirst} の順。 */
  readonly islands: readonly SplitOutline[];
  /** 閉じた線・一周する線の、行き先を変える前の片。 */
  readonly originalPieces?: readonly [SplitSide, SplitSide];
}

const MAP_WEST_CELL = toCell(-180);

/** 土地の順を決める値。目盛りの整数で持つ。 */
interface LandRank {
  /** 穴の分を引いた面積の 2 倍。 */
  readonly area2: bigint;
  readonly west: number;
  readonly south: number;
  readonly outers: readonly GeoRing[];
}

/** 目盛りの整数で書いた輪の、面積の 2 倍。 */
function cellAreaX2(ring: GeoRing): bigint {
  const signed = cellRingSignedAreaX2(ring);
  return signed < 0n ? -signed : signed;
}

function rankOf({ area, world }: SplitSide): LandRank {
  const lands = (world?.map(({ outer, holes }) => [outer, ...holes].map((ring) => developedRing(ring))) ?? area)
    .map((rings) => rings.map(toCellCoordinates));
  const outers = lands.map(([outer]) => outer!);
  const area2 = lands.reduce((sum, [outer, ...holes]) =>
    holes.reduce((left, hole) => left - cellAreaX2(hole), sum + cellAreaX2(outer!)), 0n);
  let [west, south] = [Infinity, Infinity];
  for (const outer of outers) {
    for (const { lon, lat } of outer) [west, south] = [Math.min(west, lon), Math.min(south, lat)];
  }
  const circling = world?.some(({ outer }) => outer.kind === WORLD_RING_KIND.Circling) === true;
  return { area2, west: circling ? MAP_WEST_CELL : toCell(wrapLonDeg(west / QUANTIZE_SCALE)), south, outers };
}

/** 西の端から測った頂点を、西から、同じ経度では南から並べたもの。 */
function sortedPoints({ outers }: LandRank): readonly number[] {
  const points = outers.flat();
  const west = points.reduce((min, { lon }) => Math.min(min, lon), Infinity);
  return points.map(({ lon, lat }) => [lon - west, lat] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).flat();
}

function comparePoints(a: LandRank, b: LandRank): number {
  const [p, q] = [sortedPoints(a), sortedPoints(b)];
  const i = p.findIndex((value, at) => value !== q[at]);
  return i < 0 ? p.length - q.length : p[i]! - (q[i] ?? -Infinity);
}

/**
 * 土地を大きい順に並べる。同じ大きさなら西の端が西にあるほう、それも同じなら南の端が南にあるほうを先にする。面の輪の並びにも、
 * 輪の始まりの頂点にもよらない。大きさは、穴の分を引いた面積を目盛りの整数で比べるので、計算の端数で順が変わらない。西の端は -180 度以上 180 度未満の
 * 経度で比べ、世界を一周する土地では -180 度とする。3 つとも同じ土地は、頂点の位置で順を決める。
 */
export function largestFirst<T>(lands: readonly T[], sideOf: (land: T) => SplitSide): T[] {
  return lands.map((land) => ({ land, rank: rankOf(sideOf(land)) })).sort(({ rank: a }, { rank: b }) =>
    a.area2 === b.area2 ? a.west - b.west || a.south - b.south || comparePoints(a, b) : a.area2 > b.area2 ? -1 : 1,
  ).map(({ land }) => land);
}

export const ISLAND_PLACE = {
  /** 線で切り、左側と右側に分ける。線が通った島だけが選べる。 */
  Cut: 'cut',
  /** 割らずに、元の地物に残す。 */
  Keep: 'keep',
  /** 割らずに、新しい地物に入れる。 */
  New: 'new',
} as const;
export type IslandPlace = (typeof ISLAND_PLACE)[keyof typeof ISLAND_PLACE];

/** 最初の行き先から変えた島の番号（{@link SplitOutlines.islands} の並び）と、行き先。 */
export type IslandPlaces = ReadonlyMap<number, IslandPlace>;
export const INITIAL_PLACES: IslandPlaces = new Map();

/** 島の最初の行き先。開いた線が通った島は切り、通らない島は元へ。閉じた線・一周する線では最初の幾何の側へ。 */
const initialPlace = ({ halves, defaultSide }: SplitOutline, inheritIndex: number): IslandPlace =>
  halves !== undefined ? ISLAND_PLACE.Cut : defaultSide === undefined || defaultSide === inheritIndex ? ISLAND_PLACE.Keep : ISLAND_PLACE.New;

/** 島が選べる行き先。線で割らない島には「分断線で分割する」を出さない。 */
export const placesFor = (island: SplitOutline): readonly IslandPlace[] =>
  island.halves === undefined ? [ISLAND_PLACE.Keep, ISLAND_PLACE.New] : [ISLAND_PLACE.Cut, ISLAND_PLACE.Keep, ISLAND_PLACE.New];

export const placeOf = (island: SplitOutline, index: number, places: IslandPlaces, inheritIndex = 0): IslandPlace =>
  places.get(index) ?? initialPlace(island, inheritIndex);

/** 島の行き先を変える。最初の行き先へ戻した島は `places` に残さない。 */
export function withIslandPlace(outlines: SplitOutlines, places: IslandPlaces, index: number, place: IslandPlace, inheritIndex = 0): IslandPlaces {
  const island = outlines.islands[index];
  if (island === undefined || !placesFor(island).includes(place) || placeOf(island, index, places, inheritIndex) === place) return places;
  const next = new Map(places);
  if (place === initialPlace(island, inheritIndex)) next.delete(index);
  else next.set(index, place);
  return next;
}

/** 土地をまとめて 1 つの片にする。 */
function joined(sides: readonly SplitSide[]): SplitSide {
  const area = sides.flatMap((side) => side.area);
  const world = sides.flatMap((side) => side.world ?? []);
  return world.length === 0 ? { area } : { area, world };
}

/** 切る島を全部元の地物に残し、いつも切る土地だけを切ったときの行き先。 */
export const fixedCutsOnly = ({ islands }: SplitOutlines): IslandPlaces =>
  new Map(islands.flatMap(({ halves }, i) => (halves === undefined ? [] : [[i, ISLAND_PLACE.Keep] as const])));

/** 面積の大小は線で切った土地だけで決める。切り口がなければ元の幾何の片を比べる。 */
export function cutSides({ fixed, islands, originalPieces }: SplitOutlines): readonly [SplitSide, SplitSide] {
  const halves = [...fixed, ...islands].flatMap((outline) => (outline.halves === undefined ? [] : [outline.halves]));
  if (originalPieces !== undefined && halves.every((pair) => pair.every(({ area, world }) => (world ?? area).length === 0))) return originalPieces;
  return [joined(halves.map(([left]) => left)), joined(halves.map(([, right]) => right))];
}

/** 島を行き先へ入れた 2 つの片。 */
export interface ArrangedPieces {
  readonly pieces: readonly [SplitSide, SplitSide];
  readonly edgeCuts: readonly EdgeCutPoint[];
  readonly cutsBeyondLine: boolean;
}

/** 島を行き先へ入れて片を組む。`inheritIndex` は、元の地物として残す片。 */
export function arrangedPieces(
  { fixed, islands, originalPieces }: SplitOutlines,
  inheritIndex: number,
  places: IslandPlaces,
): ArrangedPieces {
  const placed = [
    ...fixed.map((outline) => ({ outline, place: ISLAND_PLACE.Cut as IslandPlace })),
    ...islands.map((outline, i) => ({ outline, place: placeOf(outline, i, places, inheritIndex) })),
  ];
  const sideAt = (index: 0 | 1): SplitSide =>
    joined(placed.flatMap(({ outline: { whole, halves }, place }) => {
      if (place === ISLAND_PLACE.Cut) return [halves![index]];
      return (place === ISLAND_PLACE.Keep) === (index === inheritIndex) ? [whole] : [];
    }));
  const cut = placed.flatMap(({ outline, place }) => (place === ISLAND_PLACE.Cut ? [outline] : []));
  return {
    pieces: originalPieces !== undefined && places.size === 0 ? originalPieces : [sideAt(0), sideAt(1)],
    edgeCuts: cut.flatMap(({ edgeCuts }) => edgeCuts ?? []),
    cutsBeyondLine: cut.some((outline) => outline.cutsBeyondLine === true),
  };
}

export function splitResultOf(outlines: SplitOutlines, inheritIndex: number, places: IslandPlaces): SplitResult {
  const { pieces, edgeCuts, cutsBeyondLine } = arrangedPieces(outlines, inheritIndex, places);
  return { pieces, ...(cutsBeyondLine ? { cutsBeyondLine } : {}), edgeCuts, outlines, islandPlaces: places };
}

/**
 * 島を行き先へ入れて、片と切り口を組み直す。`places` を省くと、いまの行き先のまま、引き継ぎ先だけを替える。外周が 1 つの
 * 面の分割は、そのまま返す。
 */
export const arrangeIslands = (result: SplitResult, inheritIndex: number, places = result.islandPlaces ?? INITIAL_PLACES): SplitResult =>
  result.outlines === undefined ? result : splitResultOf(result.outlines, inheritIndex, places);

/** 同じ輪の巡回順を、始点・向きによらず比べる。極側と穴の所属を落とさない。 */
function ringKey(ring: WorldRing): string {
  const keys = ring.points.map(samePointKey);
  const start = keys.reduce((min, key) => key < min ? key : min, keys[0] ?? '');
  const cycles = keys.flatMap((key, i) => key !== start ? [] : [
    JSON.stringify(keys.map((_, j) => keys[(i + j) % keys.length])),
    JSON.stringify(keys.map((_, j) => keys[(i + keys.length - j) % keys.length])),
  ]).sort();
  return JSON.stringify([ring.kind, ring.kind === WORLD_RING_KIND.Circling ? ring.poleSide : null, cycles[0] ?? '']);
}

const pieceKey = (piece: WorldPiece): string => {
  const { outer, holes } = withoutPassingPoints([piece], [])[0]!;
  return JSON.stringify([ringKey(outer), holes.map(ringKey).sort()]);
};

/** 同じ片の集まりを輪と穴の対応で比較する。 */
const landKey = (area: WorldArea): string => JSON.stringify(area.map(pieceKey).sort());
const landArea2 = (world: WorldArea): bigint => world.reduce((sum, { outer, holes }) =>
  sum + cellAreaX2(toCellCoordinates(developedRing(outer))) -
  holes.reduce((holeSum, hole) => holeSum + cellAreaX2(toCellCoordinates(developedRing(hole))), 0n), 0n);

/**
 * 既存の分割結果から、そのまま残った元の外周を見つける。集合演算が接辺を消したときだけ別途引き算を試し、
 * 目盛りの整数の面積が加算でき、元の輪と穴を復元できることを確かめる。選び直さない片は既存の演算結果を使う。
 */
export function geometricOutlines(
  original: WorldArea,
  pieces: readonly [SplitSide, SplitSide],
  sideOf: (world: WorldArea) => SplitSide,
): SplitOutlines | undefined {
  if (original.length < 2) return undefined;
  const keys = new Map<string, number>();
  for (const piece of original) {
    const key = pieceKey(piece);
    keys.set(key, (keys.get(key) ?? 0) + 1);
  }
  const worldOf = (side: SplitSide): WorldArea => side.world ?? worldAreaOfPlanar(side.area);
  const worlds: readonly [WorldArea, WorldArea] = [worldOf(pieces[0]), worldOf(pieces[1])];
  const islands: SplitOutline[] = [];
  const withoutMatched = (side: 0 | 1): WorldArea => worlds[side].filter((piece) => {
    const key = pieceKey(piece);
    if (keys.get(key) !== 1) return true;
    keys.delete(key);
    islands.push({ whole: sideOf([piece]), defaultSide: side });
    return false;
  });
  const remaining: [WorldArea, WorldArea] = [withoutMatched(0), withoutMatched(1)];
  // 辺を共有する元の外周は集合演算で 1 本にまとまることがある。元の輪ごとに片の中に
  // 完全に含まれる事実を差・積で調べ、残りから引く。丸め幅による面積の近さでは認定しない。
  const empty = (op: typeof BOOLEAN_OP.Difference | typeof BOOLEAN_OP.Intersection, a: WorldArea, b: WorldArea): boolean => {
    const result = combineWorldAreas(op, a, b);
    return result.ok && result.area.length === 0;
  };
  for (const piece of original) {
    const key = pieceKey(piece);
    if (keys.get(key) !== 1) continue;
    const whole = [piece];
    for (const side of [0, 1] as const) {
      if (remaining[side].length === 0 || !empty(BOOLEAN_OP.Difference, whole, remaining[side]) ||
          !empty(BOOLEAN_OP.Intersection, whole, worlds[side === 0 ? 1 : 0])) continue;
      const rest = combineWorldAreas(BOOLEAN_OP.Difference, remaining[side], whole);
      if (!rest.ok || landArea2(rest.area) + landArea2(whole) !== landArea2(remaining[side])) continue;
      // 引き直して元の輪と穴を完全に復元できるときに限る。輪郭を変更してしまう演算は採用しない。
      const restored = combineWorldAreas(BOOLEAN_OP.Union, rest.area, whole);
      if (!restored.ok || landKey(restored.area) !== landKey(remaining[side])) continue;
      remaining[side] = rest.area;
      keys.delete(key);
      islands.push({ whole: sideOf(whole), defaultSide: side });
      break;
    }
  }
  const fixedSides: [SplitSide, SplitSide] = [sideOf(remaining[0]), sideOf(remaining[1])];
  if (islands.length === 0) return undefined;
  return {
    fixed: [{ whole: joined(fixedSides), halves: fixedSides }],
    islands: largestFirst(islands, ({ whole }) => whole),
    originalPieces: pieces,
  };
}

/** 行き先を変えた結果の確定可否。B724 の幅の検査も、閉じた線・一周する線では選び直した片にかける。 */
export const ISLAND_ARRANGEMENT_PROBLEM = { Empty: 'empty', Thin: 'thin' } as const;
export type IslandArrangementProblem = (typeof ISLAND_ARRANGEMENT_PROBLEM)[keyof typeof ISLAND_ARRANGEMENT_PROBLEM];
export function islandArrangementProblem(result: SplitResult): IslandArrangementProblem | null {
  if (result.pieces.some((side) => (side.world ?? side.area).length === 0)) return ISLAND_ARRANGEMENT_PROBLEM.Empty;
  if (result.outlines?.originalPieces !== undefined && result.pieces.some((side) =>
    side.world !== undefined ? !hasOneCellWidth(side.world) : !side.area.some(([outer]) => ringHasOneCellWidth(outer ?? [])),
  )) return ISLAND_ARRANGEMENT_PROBLEM.Thin;
  return null;
}
