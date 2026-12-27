// 外周が 2 つ以上ある面を開いた分断線で分けたときの、島ごとの行き先（B69）。
//
// 線を描いた所だけを切る。線が通った島は線の左側と右側に分かれ、通らない島は割れずに元の地物に残る。引き継ぎ先を選ぶ
// 画面で、島ごとに行き先を変えられる。片の形と切り口は、いつもここで組み直した結果（`SplitResult.pieces`・`edgeCuts`）を
// 読む。純粋。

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
  /** いつも線で切る土地。切った外周のうちいちばん大きいものが入るので、どちらの片も空にならない。 */
  readonly fixed: readonly SplitOutline[];
  /** 行き先を変えられる島。大きい順。 */
  readonly islands: readonly SplitOutline[];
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
