// 島の行き先を変えたときの、2 つの片・切り口・既定の引き継ぎ先（B69）。
import { describe, expect, it } from 'vitest';

import { createGeoParams } from '../geo/geo-params';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { pointInPolygon, POINT_LOCATION } from '../geometry/index';
import { asFeatureId } from '../ids';
import { coord, drawn, hole, leaf, store, territory } from '../ring-edit/fixtures';
import { arrangeIslands, ISLAND_PLACE, placeOf, placesFor, type IslandPlace } from './islands';
import { createOpenKnifeLine } from './knife-line';
import { backToDrawing, confirmCut, confirmInheritor, KNIFE_PHASE, placeCutPoint, placeIsland, selectInheritor, selectTarget, showIsland, startKnife, type KnifeState } from './session';
import { executeSplit, largestPieceIndex, type SplitResult } from './split-geometry';

type Point = readonly [number, number];
const box = (west: number, east: number, south: number, north: number): readonly Point[] =>
  [[west, south], [east, south], [east, north], [west, north]];
const split = (rings: readonly (readonly Point[])[], line: readonly Point[], lake?: readonly Point[]): SplitResult => {
  const ids = (i: number, points: readonly Point[]) => points.map((_, j) => `${i}-${j}`);
  const all = lake === undefined ? rings : [...rings, lake];
  const face = leaf('F', all.map((points, i) => (i < rings.length ? territory(`r${i}`, ids(i, points)) : hole(`r${i}`, ids(i, points), 'r0'))));
  const vertices = store(...all.flatMap((points, i) => points.map(([lon, lat], j): [string, number, number] => [`${i}-${j}`, lon, lat])));
  return executeSplit(face, vertices, createOpenKnifeLine(drawn(line)))!;
};
/** 点を含む片の番号。 */
const at = (result: SplitResult, [lon, lat]: Point): number =>
  result.pieces!.findIndex(({ area }) => area.some((poly) => pointInPolygon(coord(lon, lat), poly) === POINT_LOCATION.Inside));
const total = (result: SplitResult): number =>
  result.pieces!.flatMap(({ area }) => area).reduce((sum, [outer]) => sum + Math.abs(planarRingSignedAreaX2(outer!)) / 2, 0);
const cutsOf = (result: SplitResult): string[] => result.edgeCuts.map(({ coordinate: { lon, lat } }) => `${lon},${lat}`).sort();
const places = (...entries: readonly (readonly [number, IslandPlace])[]) => new Map(entries);

// 本土 [0,10]²。西の線が通る島 [12,16]×[4,8] と、通らない大小の島。
const MAIN = box(0, 10, 0, 10);
const CROSSED = box(12, 16, 4, 8);
const NORTH = box(0, 6, 20, 26);
const SMALL = box(30, 32, 0, 2);
const LINE: readonly Point[] = [[-1, 7], [17, 7]];
const RINGS = [SMALL, MAIN, CROSSED, NORTH];
const GEO = createGeoParams(40075, 0);

describe('島の行き先', () => {
  const result = split(RINGS, LINE);
  const inherit = largestPieceIndex(result, GEO);

  it('線がいつも切る土地は、切った外周のうちいちばん大きいもので、ほかは大きい順の島になる', () => {
    expect(result.outlines!.fixed.map(({ whole }) => whole.area[0]![0]!.length)).toEqual([4]);
    expect(result.outlines!.islands.map(({ whole }) => whole.area[0]![0]![0])).toEqual([coord(0, 20), coord(12, 4), coord(30, 0)]);
    expect(result.outlines!.islands.map(placesFor)).toEqual([
      [ISLAND_PLACE.Keep, ISLAND_PLACE.New],
      [ISLAND_PLACE.Cut, ISLAND_PLACE.Keep, ISLAND_PLACE.New],
      [ISLAND_PLACE.Keep, ISLAND_PLACE.New],
    ]);
    expect(result.outlines!.islands.map((it, i) => placeOf(it, i, new Map()))).toEqual([ISLAND_PLACE.Keep, ISLAND_PLACE.Cut, ISLAND_PLACE.Keep]);
  });

  it('土地の大きさは、穴の分を引いて比べる', () => {
    // 外周は本土のほうが大きいが、大きな湖があるので、土地は島のほうが広い。
    const lakes = split([MAIN, box(12, 20, 2, 10)], LINE.map(([lon, lat]) => [lon === 17 ? 21 : lon, lat] as const), box(1, 9, 1, 9));
    expect(lakes.outlines!.fixed.map(({ whole }) => whole.area[0]![0]![0])).toEqual([coord(12, 2)]);
    expect(lakes.outlines!.islands.map(({ whole }) => whole.area[0]![0]![0])).toEqual([coord(0, 0)]);
  });

  it('線が通らない島を新しい地物に入れても、切り口と土地の合計は変わらない', () => {
    const moved = arrangeIslands(result, inherit, places([0, ISLAND_PLACE.New]));
    expect([at(result, [3, 23]), at(moved, [3, 23])]).toEqual([inherit, 1 - inherit]);
    expect(at(moved, [31, 1])).toBe(inherit);
    expect(cutsOf(moved)).toEqual(cutsOf(result));
    expect(total(moved)).toBe(total(result));
  });

  it.each([[ISLAND_PLACE.Keep, 0], [ISLAND_PLACE.New, 1]] as const)('線が通る島を割らずに %s にすると、その島の切り口は残らない', (place, side) => {
    const moved = arrangeIslands(result, inherit, places([1, place]));
    const expected = side === 0 ? inherit : 1 - inherit;
    expect([at(moved, [14, 7.5]), at(moved, [14, 5])]).toEqual([expected, expected]);
    expect(at(result, [14, 7.5])).not.toBe(at(result, [14, 5]));
    expect(cutsOf(result)).toEqual(['0,7', '10,7', '12,7', '16,7']);
    expect(cutsOf(moved)).toEqual(['0,7', '10,7']);
    expect(total(moved)).toBe(total(result));
    // 切る前の頂点だけの形に戻る。
    expect(moved.pieces![expected]!.area.some(([outer]) => outer!.length === 4 && outer![0]!.lon === 12)).toBe(true);
  });

  it('切片で切る島と、湖の中から延ばして切る本土でも、線の同じ側どうしが同じ片になる', () => {
    // 本土の湖の中から西へ出て、北を回って東の島を西から東へ、または逆にたどる線。
    const line: readonly Point[] = [[5, 5], [-1, 5], [-1, 12], [13, 12], [13, 5], [19, 5]];
    const rings = [MAIN, box(14, 18, 2, 8)];
    for (const drawnLine of [line, [...line].reverse()]) {
      const both = split(rings, drawnLine, box(4, 6, 4, 6));
      expect(both.outlines!.islands).toHaveLength(1);
      // 本土は西へ向かって切るので、線の左は南。島は東へ向かって切るので、線の左は北。
      expect([at(both, [1, 1]), at(both, [1, 9])]).toEqual([at(both, [16, 7]), at(both, [16, 3])]);
      expect(at(both, [1, 1])).not.toBe(at(both, [1, 9]));
    }
  });

  it('引き継ぎ先を替えると、割れない島も一緒に移る。既定の引き継ぎ先は島の行き先で変わらない', () => {
    const swapped = arrangeIslands(result, 1 - inherit, new Map());
    expect(at(swapped, [3, 23])).toBe(1 - inherit);
    expect(largestPieceIndex(swapped, GEO)).toBe(inherit);
    expect(largestPieceIndex(arrangeIslands(result, inherit, places([0, ISLAND_PLACE.New])), GEO)).toBe(inherit);
  });

  it('延ばした先で切れた島を割らないことにすると、延ばした先で切れた印も消える', () => {
    // 湖の中から西の島へ抜ける線。湖のある本土だけが、延ばした先で切れる。
    const beyond = split([box(20, 26, 0, 6), box(0, 12, -4, 10)], [[23, 3], [-1, 3]], box(22, 24, 2, 4));
    expect(beyond.cutsBeyondLine).toBe(true);
    const lakeIsland = beyond.outlines!.islands.findIndex(({ halves }) => halves !== undefined);
    expect(arrangeIslands(beyond, 0, places([lakeIsland, ISLAND_PLACE.Keep])).cutsBeyondLine).toBeUndefined();
  });

  it('外周が 1 つの面の分割は、行き先を変えられず、そのまま返る', () => {
    const plain = split([MAIN], [[-1, 7], [11, 7]]);
    expect(plain.outlines).toBeUndefined();
    expect(arrangeIslands(plain, 1, new Map())).toBe(plain);
  });

  it('本土と辺を共有する島を割らないことにしても、その辺の上の本土の切り口の点は島の頂点になる', () => {
    const touching = split([MAIN, box(10, 14, 5, 9)], [[-1, 7], [15, 7]]);
    const kept = arrangeIslands(touching, largestPieceIndex(touching, GEO), places([0, ISLAND_PLACE.Keep]));
    const island = kept.pieces!.flatMap(({ area }) => area).find(([outer]) => outer!.some(({ lon }) => lon === 14))!;
    expect(island[0]).toHaveLength(5);
    expect(island[0]).toContainEqual(coord(10, 7));
  });
});

describe('島の行き先を選ぶ局面', () => {
  const result = split(RINGS, LINE);
  const inherit = largestPieceIndex(result, GEO);
  const choosing = (): KnifeState => {
    const line = LINE.reduce((s, [lon, lat]) => placeCutPoint(s, coord(lon, lat)), selectTarget(startKnife(), asFeatureId('F')));
    return confirmCut(line, result, inherit);
  };
  const resultOf = (s: KnifeState): SplitResult => {
    if (s.phase !== KNIFE_PHASE.ChoosingInheritor && s.phase !== KNIFE_PHASE.EnteringProperties) throw new Error(s.phase);
    return s.result;
  };

  it('変えた行き先は、引き継ぎ先を選び直しても残り、名前を入れる段へ渡る', () => {
    const moved = selectInheritor(placeIsland(choosing(), 0, ISLAND_PLACE.New), 1 - inherit);
    expect(at(resultOf(moved), [3, 23])).toBe(inherit);
    expect(at(resultOf(moved), [31, 1])).toBe(1 - inherit);
    expect(resultOf(confirmInheritor(moved))).toBe(resultOf(moved));
  });

  it('選べない行き先・無い島・今と同じ行き先では、何も変わらない', () => {
    const s = choosing();
    expect(placeIsland(s, 0, ISLAND_PLACE.Cut)).toBe(s);
    expect(placeIsland(s, 9, ISLAND_PLACE.New)).toBe(s);
    expect(placeIsland(s, 0, ISLAND_PLACE.Keep)).toBe(s);
  });

  it('最初の行き先へ戻すと、変えた印が消える。分断線へ戻ると、切った形ごと捨てる', () => {
    const back = placeIsland(placeIsland(choosing(), 1, ISLAND_PLACE.New), 1, ISLAND_PLACE.Cut);
    expect(resultOf(back).islandPlaces).toEqual(new Map());
    expect(cutsOf(resultOf(back))).toEqual(cutsOf(result));
    expect(Object.keys(backToDrawing(placeIsland(choosing(), 0, ISLAND_PLACE.New))).sort()).toEqual(['line', 'phase', 'targetId']);
  });

  it('示す島だけを変えても、片は変わらない', () => {
    const s = choosing();
    const shown = showIsland(s, 2);
    expect(shown).toMatchObject({ shownIsland: 2 });
    expect(resultOf(shown)).toBe(resultOf(s));
    expect(showIsland(shown, 2)).toBe(shown);
  });
});
