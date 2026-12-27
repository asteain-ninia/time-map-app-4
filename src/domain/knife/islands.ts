// 外周が 2 つ以上ある面を開いた分断線で分けたときの、島ごとの行き先（B69）。
//
// 線を描いた所だけを切る。線が通った島は線の左側と右側に分かれ、通らない島は割れずに元の地物に残る。引き継ぎ先を選ぶ
// 画面で、島ごとに行き先を変えられる。片の形と切り口は、いつもここで組み直した結果（`SplitResult.pieces`・`edgeCuts`）を
// 読む。純粋。

import { wrapLonDeg } from '../geo/longitude';
import { cellRingSignedAreaX2 } from '../geo/planar-area';
import { QUANTIZE_SCALE, toCell, toCellCoordinates } from '../geometry/quantize';
import type { GeoRing } from '../geometry/types';
import { developedRing, WORLD_RING_KIND } from '../world-ring/world-ring';
import type { EdgeCutPoint, SplitResult, SplitSide } from './split-geometry';

/** 外周 1 つ分の土地。 */
export interface SplitOutline {
  /** 切る前の土地。 */
  readonly whole: SplitSide;
  /** 線が通った所の、線の左側と右側。線が通らなければ無い。 */
  readonly halves?: readonly [SplitSide, SplitSide];
  /** 切り口。`checkSplittable` では付けず、`executeSplit` が付ける。 */
  readonly edgeCuts?: readonly EdgeCutPoint[];
  /** 線を延ばした先でも切れているか。省略＝偽。 */
  readonly cutsBeyondLine?: boolean;
}

export interface SplitOutlines {
  /** いつも線で切る土地。切った外周のうち {@link largestFirst} の先頭が入るので、どちらの片も空にならない。 */
  readonly fixed: readonly SplitOutline[];
  /** 行き先を変えられる島。{@link largestFirst} の順。 */
  readonly islands: readonly SplitOutline[];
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

/** 島の最初の行き先。線が通った島は切り、通らない島は元の地物に残す。 */
const initialPlace = ({ halves }: SplitOutline): IslandPlace => (halves === undefined ? ISLAND_PLACE.Keep : ISLAND_PLACE.Cut);

/** 島が選べる行き先。最初の行き先を先頭に置く。 */
export const placesFor = (island: SplitOutline): readonly IslandPlace[] =>
  island.halves === undefined ? [ISLAND_PLACE.Keep, ISLAND_PLACE.New] : [ISLAND_PLACE.Cut, ISLAND_PLACE.Keep, ISLAND_PLACE.New];

export const placeOf = (island: SplitOutline, index: number, places: IslandPlaces): IslandPlace =>
  places.get(index) ?? initialPlace(island);

/** 島の行き先を変える。最初の行き先へ戻した島は `places` に残さない。 */
export function withIslandPlace(outlines: SplitOutlines, places: IslandPlaces, index: number, place: IslandPlace): IslandPlaces {
  const island = outlines.islands[index];
  if (island === undefined || !placesFor(island).includes(place) || placeOf(island, index, places) === place) return places;
  const next = new Map(places);
  if (place === initialPlace(island)) next.delete(index);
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

/** 線が切った所だけの、線の左側と右側。既定の引き継ぎ先は、島の行き先によらず、この 2 つの大きさで決める。 */
export function cutSides({ fixed, islands }: SplitOutlines): readonly [SplitSide, SplitSide] {
  const halves = [...fixed, ...islands].flatMap((outline) => (outline.halves === undefined ? [] : [outline.halves]));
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
  { fixed, islands }: SplitOutlines,
  inheritIndex: number,
  places: IslandPlaces,
): ArrangedPieces {
  const placed = [
    ...fixed.map((outline) => ({ outline, place: ISLAND_PLACE.Cut as IslandPlace })),
    ...islands.map((outline, i) => ({ outline, place: placeOf(outline, i, places) })),
  ];
  const sideAt = (index: 0 | 1): SplitSide =>
    joined(placed.flatMap(({ outline: { whole, halves }, place }) => {
      if (place === ISLAND_PLACE.Cut) return [halves![index]];
      return (place === ISLAND_PLACE.Keep) === (index === inheritIndex) ? [whole] : [];
    }));
  const cut = placed.flatMap(({ outline, place }) => (place === ISLAND_PLACE.Cut ? [outline] : []));
  return {
    pieces: [sideAt(0), sideAt(1)],
    edgeCuts: cut.flatMap(({ edgeCuts }) => edgeCuts ?? []),
    cutsBeyondLine: cut.some((outline) => outline.cutsBeyondLine === true),
  };
}

export function splitResultOf(outlines: SplitOutlines, inheritIndex: number, places: IslandPlaces): SplitResult {
  const { pieces, edgeCuts, cutsBeyondLine } = arrangedPieces(outlines, inheritIndex, places);
  return { pieces, sideA: pieces[0], sideB: pieces[1], ...(cutsBeyondLine ? { cutsBeyondLine } : {}), edgeCuts, outlines, islandPlaces: places };
}

/**
 * 島を行き先へ入れて、片と切り口を組み直す。`places` を省くと、いまの行き先のまま、引き継ぎ先だけを替える。外周が 1 つの
 * 面の分割は、そのまま返す。
 */
export const arrangeIslands = (result: SplitResult, inheritIndex: number, places = result.islandPlaces ?? INITIAL_PLACES): SplitResult =>
  result.outlines === undefined ? result : splitResultOf(result.outlines, inheritIndex, places);
