// 外周が 2 つ以上ある面を分断線で分けたときの、島ごとの行き先（B69）。
//
// 線を描いた所だけを切る。開いた線が通らない島は元の地物に残り、閉じた線・一周する線では元の幾何の側に入る。
// 引き継ぎ先を選ぶ画面で、島ごとに行き先を変えられる。片の形と切り口は、いつもここで組み直した結果（`SplitResult.pieces`・`edgeCuts`）を
// 読む。純粋。

import { wrapLonDeg } from '../geo/longitude';
import { cellRingSignedAreaX2 } from '../geo/planar-area';
import { QUANTIZE_SCALE, toCell, toCellCoordinates } from '../geometry/quantize';
import type { GeoRing } from '../geometry/types';
import { developedRing, oneTurnRings, WORLD_RING_KIND } from '../world-ring/world-ring';
import { hasOneCellWidth } from '../world-ring/world-land';
import { ringHasOneCellWidth } from './closed-split-width';
import { flatOneTurn } from './split-world';
import type { EdgeCutPoint, SplitResult, SplitSide } from './split-geometry';

/** 外周 1 つ分の土地。 */
export interface SplitOutline {
  /** 切る前の土地。 */
  readonly whole: SplitSide;
  /** 線が通った所の、線の左側と右側。線が通らなければ無い。 */
  readonly halves?: readonly [SplitSide, SplitSide];
  /** 閉じた線・一周する線で、切られなかった島が初めに属する側。 */
  readonly defaultSide?: 0 | 1;
  /** 幾何の結果の中の、元の構成要素の順番。 */
  readonly outputIndex?: number;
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
  /** 閉じた線・一周する線。 */
  readonly geometric?: true;
  /** 既定では演算結果そのものを返す。島の行き先を変えるときも切り口は変えない。 */
  readonly original?: ArrangedPieces;
  /** 世界の輪の片を選び直したときだけ、従来と同じ周に下見を描くための経度。 */
  readonly worldPreviewCenter?: number;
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
export function cutSides({ fixed, islands, original }: SplitOutlines): readonly [SplitSide, SplitSide] {
  if (original !== undefined) return original.pieces;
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
  { fixed, islands, original, worldPreviewCenter }: SplitOutlines,
  inheritIndex: number,
  places: IslandPlaces,
): ArrangedPieces {
  if (original !== undefined) {
    // 元の片の順と参照を保ち、行き先を明示して変えた構成要素だけを取り出す。
    const moves = islands.flatMap((island,i) => {
      const place=placeOf(island,i,places,inheritIndex);
      const to=place===ISLAND_PLACE.Keep?inheritIndex:1-inheritIndex;
      return island.defaultSide===undefined||island.outputIndex===undefined||to===island.defaultSide
        ? [] : [{from:island.defaultSide,to,index:island.outputIndex}];
    });
    if (moves.length===0) return original;
    const moveSide=(sideIndex:0|1):SplitSide=>{
      const side=original.pieces[sideIndex];
      const leaving=new Set(moves.filter(m=>m.from===sideIndex).map(m=>m.index));
      const incoming=moves.filter(m=>m.to===sideIndex);
      if(side.world!==undefined) {
        const world=[...side.world.filter((_,i)=>!leaving.has(i)),...incoming.map(m=>original.pieces[m.from].world![m.index]!)];
        // 保存に使う世界の輪は元の構成要素そのもの。平面の area は下見だけなので、既存の周の描き方を使う。
        return {world,area:worldPreviewCenter===undefined?oneTurnRings(world):flatOneTurn(world,worldPreviewCenter)};
      }
      return {area:[...side.area.filter((_,i)=>!leaving.has(i)),...incoming.map(m=>original.pieces[m.from].area[m.index]!)]};
    };
    return {...original,pieces:[moveSide(0),moveSide(1)]};
  }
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
    pieces: [sideAt(0), sideAt(1)],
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

/** 行き先を変えた結果の確定可否。B724 の幅の検査も、閉じた線・一周する線では選び直した片にかける。 */
export const ISLAND_ARRANGEMENT_PROBLEM = { Empty: 'empty', Thin: 'thin' } as const;
export type IslandArrangementProblem = (typeof ISLAND_ARRANGEMENT_PROBLEM)[keyof typeof ISLAND_ARRANGEMENT_PROBLEM];
export function islandArrangementProblem(result: SplitResult): IslandArrangementProblem | null {
  if (result.pieces.some((side) => (side.world ?? side.area).length === 0)) return ISLAND_ARRANGEMENT_PROBLEM.Empty;
  if (result.outlines?.geometric === true && result.pieces.some((side) =>
    side.world !== undefined ? !hasOneCellWidth(side.world) : !side.area.some(([outer]) => ringHasOneCellWidth(outer ?? [])),
  )) return ISLAND_ARRANGEMENT_PROBLEM.Thin;
  return null;
}
