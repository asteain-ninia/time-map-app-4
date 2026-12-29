// 閉じた線・一周する線に切られなかった島は、既定の側を保ちつつ個別に移せる（B69）。
import { describe, expect, it } from 'vitest';
import type { LeafFeature } from '../../domain/feature';
import { createCoordinate } from '../../domain/coordinate';
import { createVertex } from '../../domain/vertex';
import { asRingId, asVertexId } from '../../domain/ids';
import { createEditProposal, PROCESS_STATUS } from '../../domain/consistency';
import { serialize } from '../../domain/persistence';
import { createGeoParams } from '../../domain/geo/geo-params';
import { POINT_LOCATION } from '../../domain/geometry/index';
import { arrangeIslands, defaultInheritorIndex, executeSplit, ISLAND_ARRANGEMENT_PROBLEM, islandArrangementProblem, ISLAND_PLACE, largestPieceIndex, pieceAreasKm2 } from '../../domain/knife/index';
import { locateInWorldArea } from '../../domain/world-ring/world-ring';
import { sameWorldLand, worldAreaOfPlanar, worldOverlapDeg2 } from '../../domain/world-ring/world-land';
import { aggOf, existsIn, F, hist, issues, preSave, project, reopen, standingChildIdsAt, Y } from '../fixtures-vanish-shape';
import { box, circle, face, idAt, landAt, N, oneYear, type LonLat } from '../fixtures-world-circling';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { beginSplit, lineOf, split } from './fixtures-split';
import { createLiveShapeEditBinding } from '../consistency-binding';
import { UI_COMMAND_LABEL } from '../shell/command-result';

const resultOf = (f: ReturnType<typeof face>, line: readonly LonLat[]) => {
  const root = project([oneYear(f)]);
  return executeSplit(featureByIdAt(root, Y(1000), F('A'))!, verticesAt(root, Y(1000)), lineOf(line, true))!;
};
const owners = (result: ReturnType<typeof resultOf>, p: LonLat) =>
  result.pieces.flatMap((side, i) => locateInWorldArea(createCoordinate(...p), side.world ?? worldAreaOfPlanar(side.area)) === POINT_LOCATION.Inside ? [i] : []);
describe('B69 閉じた分断線の飛び地', () => {
  it('囲んだ島と外の島を、独立に動かせる', () => {
    const f = face('A', box(0, 0, 20, 20), [], [box(24, 2, 28, 6), box(30, 22, 33, 25)]);
    const result = resultOf(f, [[10, -5], [29, -5], [29, 10], [10, 10]]);
    expect(result.outlines?.islands).toHaveLength(2);
    expect(owners(result, [26, 4])).toEqual([0]);
    expect(owners(result, [31, 23])).toEqual([1]);
    const moved = arrangeIslands(result, 1, new Map([[0, ISLAND_PLACE.Keep], [1, ISLAND_PLACE.New]]));
    expect(owners(moved, [26, 4])).toEqual([1]);
    expect(owners(moved, [31, 23])).toEqual([0]);
  });
  it('北側と南側の、線を横切らない島を独立に動かせる', () => {
    const f = face('A', circle(20, N), [], [box(0, -30, 10, -20), box(30, -10, 35, -5)]);
    const result = resultOf(f, [[0, 50], [120, 50], [240, 50]]);
    expect(result.outlines?.islands).toHaveLength(2);
    expect(owners(result, [5, -25])).toEqual([1]);
    expect(owners(result, [33, -8])).toEqual([1]);
    const moved = arrangeIslands(result, 0, new Map([[0, ISLAND_PLACE.Keep]]));
    expect(owners(moved, [5, -25])).toEqual([0]);
    expect(owners(moved, [33, -8])).toEqual([1]);
  });
  it('切り口が無い分割でも、初めの地物を空にできる選択を検出できる', () => {
    const result = resultOf(face('A', box(0, 0, 20, 20), [], [box(24, 2, 28, 6)]), [[23, 1], [29, 1], [29, 7], [23, 7]]);
    expect(result.outlines?.islands).toHaveLength(2);
    const moved = arrangeIslands(result, 1, new Map([[0, ISLAND_PLACE.Keep], [1, ISLAND_PLACE.Keep]]));
    expect(moved.pieces[0]!.area).toEqual([]);
    expect(islandArrangementProblem(moved)).toBe(ISLAND_ARRANGEMENT_PROBLEM.Empty);
  });
});

describe('B69 確定後の穴・直轄領・後の年', () => {
  const line = [[10, -5], [29, -5], [29, 10], [10, 10]] as const;
  const make = (directDomain = false) => face('A', box(24, 2, 28, 6), [box(25, 3, 27, 5)],
    [box(0, 0, 20, 20), box(30, 22, 33, 25)], { parent: 'P', directDomain });
  const parent = hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]);
  const child = oneYear(face('C', box(-20, 0, -10, 10), [], [], { parent: 'P' }));
  const ownerAt = (root: ReturnType<typeof project>, p: LonLat, year = 1000) =>
    ['A', 'NEW1'].filter((id) => {
      const land = landAt(root, id, year);
      return land !== undefined && locateInWorldArea(createCoordinate(...p), land) === POINT_LOCATION.Inside;
    });
  it('穴を持つ島を丸ごと移し、穴は埋まらない。直轄領印と所属も正しい', () => {
    const f = make(true);
    const before = project([parent, child, oneYear(f)]);
    const after = split(before, 'A', line, {closed: true, inherit: 1, places: new Map([[0, ISLAND_PLACE.Keep], [1, ISLAND_PLACE.New]])});
    expect(sameWorldLand([...landAt(after, 'A')!, ...landAt(after, 'NEW1')!], landAt(before, 'A')!)).toBe(true);
    expect(worldOverlapDeg2(landAt(after, 'A')!, landAt(after, 'NEW1')!)).toBe(0);
    expect([issues(after), preSave(reopen(after))]).toEqual([[], []]);
    expect(ownerAt(after, [24.5, 3])).toEqual(['A']);
    expect(ownerAt(after, [26, 4])).toEqual([]);
    expect(ownerAt(after, [31, 23])).toEqual(['NEW1']);
    expect((featureByIdAt(after, Y(1000), F('A')) as LeafFeature).directDomain).toBe(true);
    expect((featureByIdAt(after, Y(1000), F('NEW1')) as LeafFeature).directDomain).toBeUndefined();
    expect(standingChildIdsAt(after, 'P', 1000)?.sort()).toEqual(['A', 'C', 'NEW1']);
  });
  it('同じ形の後の錨は、移した島も含めて元の国へ戻る', () => {
    const f = make();
    const before = project([parent, child, hist('A', [{year: 1000, end: 1400, features: [f.feature], vertices: f.vertices},
      {year: 1400, features: [{...f.feature, attributes:{...f.feature.attributes, name: '後の名前'}}], vertices: f.vertices}])]);
    const after = split(before, 'A', line, {closed: true, inherit: 1, places: new Map([[1, ISLAND_PLACE.New]])});
    expect(ownerAt(after, [31, 23])).toEqual(['NEW1']);
    expect(ownerAt(after, [31, 23], 1400)).toEqual(['A']);
    expect(existsIn(after, 'NEW1')).toEqual(['1000-1400']);
    expect(featureByIdAt(after, Y(1400), F('A'))?.attributes.name).toBe('後の名前');
    expect(featureByIdAt(reopen(after), Y(1400), F('A'))?.attributes.name).toBe('後の名前');
    expect(featureByIdAt(after, Y(1400), F('A'))?.parentId).toBe(F('P'));
    expect(featureByIdAt(reopen(after), Y(1400), F('A'))?.parentId).toBe(F('P'));
    expect(after.histories.find(({ featureId }) => featureId === F('C'))).toEqual(before.histories.find(({ featureId }) => featureId === F('C')));
    expect(sameWorldLand(landAt(after, 'A', 1400)!, landAt(before, 'A', 1400)!)).toBe(true);
    expect([issues(after), preSave(reopen(after))]).toEqual([[], []]);
  });
});

describe('B69 境界条件', () => {
  it('大きい内側を元の地物にし、囲まなかった島は外側のまま', () => {
    const result = resultOf(face('A', box(0, 0, 20, 20), [], [box(24, 2, 28, 6)]),
      [[-1, -1], [19, -1], [19, 21], [-1, 21]]);
    expect(defaultInheritorIndex(result, createGeoParams(40075, 0))).toBe(0);
    expect(largestPieceIndex(result, createGeoParams(40075, 0))).toBe(0);
    expect(owners(result, [10, 10])).toEqual([0]);
    expect(owners(result, [26, 4])).toEqual([1]);
  });
  it('世界を一周する線では、北側の穴の中の島と南側の島の初めの側を保つ', () => {
    const f = face('A', circle(20, N), [box(-20, 60, 20, 80)], [box(-10, 65, 10, 75), box(0, -30, 10, -20)]);
    const result = resultOf(f, [[0, 50], [120, 50], [240, 50]]);
    expect(result.outlines?.islands).toHaveLength(2);
    expect(owners(result, [0, 70])).toEqual([0]);
    expect(owners(result, [5, -25])).toEqual([1]);
    const moved = arrangeIslands(result, 1, new Map([[0, ISLAND_PLACE.Keep], [1, ISLAND_PLACE.New]]));
    expect(owners(moved, [0, 70])).toEqual([1]);
    expect(owners(moved, [5, -25])).toEqual([0]);
  });
  it('日付変更線をまたぐ島と、外の島を取り違えない', () => {
    const f = face('A', box(150, 0, 160, 15), [], [box(178, 2, 182, 6), box(165, 25, 169, 29)]);
    const result = resultOf(f, [[155, -5], [185, -5], [185, 10], [155, 10]]);
    expect(result.outlines?.islands).toHaveLength(2);
    expect(owners(result, [-179, 4])).toEqual([0]);
    expect(owners(result, [167, 27])).toEqual([1]);
    // 面積が同じなら、西端が 165 度の外の島が先。
    const moved = arrangeIslands(result, 1, new Map([[0, ISLAND_PLACE.New], [1, ISLAND_PLACE.Keep]]));
    expect(owners(moved, [-179, 4])).toEqual([1]);
    expect(owners(moved, [167, 27])).toEqual([0]);
  });
});

it('途中の一直線の頂点も含め、切られない島の輪と穴をそのまま移す', () => {
  const f = face('A', {
    at: [[24, 2], [26, 2], [28, 2], [28, 6], [24, 6]],
  }, [box(25, 3, 27, 5)], [box(0, 0, 20, 20), box(30, 22, 33, 25)]);
  const line = [[10, -5], [29, -5], [29, 10], [10, 10]] as const;
  const result = resultOf(f, line);
  expect(result.outlines?.islands).toHaveLength(2);
  const island = result.outlines!.islands[0]!.whole.area[0]!;
  expect(island).toHaveLength(2);
  expect(island[0]).toContainEqual(createCoordinate(26, 2));
  const moved = arrangeIslands(result, 1, new Map([[0, ISLAND_PLACE.Keep]]));
  expect(moved.pieces[1]!.area).toContain(island);
  // 選び直しを解除すると同じ外周から組んだ片に戻る（配列の参照ではなく記録する値を比べる）。
  expect(arrangeIslands(moved, 1, new Map()).pieces).toStrictEqual(result.pieces);
});

it('辺を共有する2つの飛び地を別々に選び、確定しても土地を保存する', () => {
  const f = face('A', box(0, 0, 20, 20), [], [box(24, 2, 28, 6), box(28, 2, 32, 6)]);
  const line = [[10, -5], [40, -5], [40, 10], [10, 10]] as const;
  const result = resultOf(f, line);
  expect(result.outlines?.islands).toHaveLength(2);
  expect(owners(result, [26, 4])).toEqual([0]);
  expect(owners(result, [30, 4])).toEqual([0]);
  const moved = arrangeIslands(result, 1, new Map([[0, ISLAND_PLACE.Keep]]));
  expect(owners(moved, [26, 4])).toEqual([1]);
  expect(owners(moved, [30, 4])).toEqual([0]);
  const before = project([oneYear(f)]);
  const after = split(before, 'A', line, {closed: true, inherit: 1, places: new Map([[0, ISLAND_PLACE.Keep]])});
  const a = landAt(after, 'A')!, b = landAt(after, 'NEW1')!;
  expect(sameWorldLand([...a, ...b], landAt(before, 'A')!)).toBe(true);
  expect(worldOverlapDeg2(a, b)).toBe(0);
  expect(locateInWorldArea(createCoordinate(26, 4), a)).toBe(POINT_LOCATION.Inside);
  expect(locateInWorldArea(createCoordinate(30, 4), a)).toBe(POINT_LOCATION.Outside);
  expect(locateInWorldArea(createCoordinate(30, 4), b)).toBe(POINT_LOCATION.Inside);
  expect([issues(after), preSave(reopen(after))]).toEqual([[], []]);
});

it('幅のある島だけを移した薄い片は拒否される', () => {
  const f = face('A', box(0, 0, 20, 20), [], [box(24, 2, 28, 6), {at: [[30, 2], [31, 3], [32, 4.0000001]]}]);
  const result = resultOf(f, [[23, 1], [33, 1], [33, 7], [23, 7]]);
  expect(result.outlines?.islands).toHaveLength(3);
  const widthIsland = result.outlines!.islands.findIndex(({defaultSide, whole}) => defaultSide === 0 && whole.area[0]![0]!.length === 4);
  expect(widthIsland).toBeGreaterThanOrEqual(0);
  const moved = arrangeIslands(result, 1, new Map([[widthIsland, ISLAND_PLACE.Keep]]));
  expect(moved.pieces[0]!.area).toHaveLength(1);
  expect(islandArrangementProblem(moved)).toBe(ISLAND_ARRANGEMENT_PROBLEM.Thin);
});

it.each([0, 150, -160])('接辺する島・切られる島・穴を区別する（経度移動 %i 度）', (shift) => {
  const rect = (w: number, s: number, e: number, n: number) => box(w + shift, s, e + shift, n);
  // 一方の島は本土ではなく、隣の島との共有辺を通る。3番目の島には切り口があるので一覧に入れない。
  const f = face('A', rect(0, 0, 20, 20), [rect(2, 2, 4, 4)],
    [rect(24, 2, 28, 6), rect(28, 2, 32, 6), rect(35, 8, 38, 12)]);
  const line = [[10 + shift, -5], [40 + shift, -5], [40 + shift, 10], [10 + shift, 10]] as const;
  const root = project([oneYear(f)]);
  const result = resultOf(f, line);
  expect(result.outlines?.islands).toHaveLength(2);
  expect(defaultInheritorIndex(result, createGeoParams(40075, 0))).toBe(1);
  for (const i of [0, 1]) {
    const after = split(root, 'A', line, {closed: true, inherit: 1, places: new Map([[i, ISLAND_PLACE.Keep]])});
    const a = landAt(after, 'A')!, b = landAt(after, 'NEW1')!;
    expect(sameWorldLand([...a, ...b], landAt(root, 'A')!)).toBe(true);
    expect(worldOverlapDeg2(a, b)).toBe(0);
    expect([issues(after), preSave(reopen(after))]).toEqual([[], []]);
    const at = (p: LonLat) => locateInWorldArea(createCoordinate(...p), a);
    // 番号と場所を対応させる。日付変更線をまたぐと大きさが同じ島の並びは入れ替わりうる。
    const chosen = result.outlines!.islands[i]!.whole;
    const chosenLand = chosen.world ?? worldAreaOfPlanar(chosen.area);
    for (const p of [[26 + shift, 4], [30 + shift, 4]] as const) {
      const selected = locateInWorldArea(createCoordinate(...p), chosenLand) === POINT_LOCATION.Inside;
      expect(at(p)).toBe(selected ? POINT_LOCATION.Inside : POINT_LOCATION.Outside);
      expect(locateInWorldArea(createCoordinate(...p), b)).toBe(selected ? POINT_LOCATION.Outside : POINT_LOCATION.Inside);
    }
    expect(at([3 + shift, 3])).not.toBe(POINT_LOCATION.Inside);
    expect(at([36 + shift, 11])).toBe(POINT_LOCATION.Inside);
    expect(at([36 + shift, 9])).not.toBe(POINT_LOCATION.Inside);
  }
});

it('飛び地の面積で、切った部分の大小を逆転させない', () => {
  const f = face('A', box(0, 0, 20, 20), [], [box(24, 0, 64, 20)]);
  const result = resultOf(f, [[15, -1], [65, -1], [65, 21], [15, 21]]);
  expect(result.outlines?.islands).toHaveLength(1);
  expect(defaultInheritorIndex(result, createGeoParams(40075, 0))).toBe(1);
  expect(owners(result, [40, 10])).toEqual([0]);
});

it('一周線の外周に接する2つの島をそれぞれ扱える', () => {
  const f = face('A', circle(20, N), [], [box(0, -30, 10, -20), box(10, -30, 20, -20)]);
  const line = [[0, 50], [120, 50], [240, 50]] as const;
  const result = resultOf(f, line);
  expect(result.outlines?.islands).toHaveLength(2);
  const moved = arrangeIslands(result, 0, new Map([[0, ISLAND_PLACE.Keep]]));
  expect(owners(moved, [5, -25])).toEqual([0]);
  expect(owners(moved, [15, -25])).toEqual([1]);
});

it.each([0, 160, 170])('切られた本土と接する島だけを選べる（経度移動 %i 度）', (shift) => {
  const rect = (w: number, s: number, e: number, n: number) => box(w + shift, s, e + shift, n);
  const f = face('A', rect(0, 0, 20, 20), [rect(14, 2, 16, 4)], [rect(20, 2, 24, 6)]);
  const line = [[10 + shift, -5], [29 + shift, -5], [29 + shift, 10], [10 + shift, 10]] as const;
  const result = resultOf(f, line);
  expect(result.outlines?.islands).toHaveLength(1);
  expect(owners(result, [22 + shift, 4])).toEqual([0]);
  expect(defaultInheritorIndex(result, createGeoParams(40075, 0))).toBe(1);
  const root = project([oneYear(f)]);
  const after = split(root, 'A', line, {closed: true, inherit: 1, places: new Map([[0, ISLAND_PLACE.Keep]])});
  const a = landAt(after, 'A')!, b = landAt(after, 'NEW1')!;
  expect(sameWorldLand([...a, ...b], landAt(root, 'A')!)).toBe(true);
  expect(worldOverlapDeg2(a, b)).toBe(0);
  expect(locateInWorldArea(createCoordinate(22 + shift, 4), a)).toBe(POINT_LOCATION.Inside);
  expect(locateInWorldArea(createCoordinate(19 + shift, 4), b)).toBe(POINT_LOCATION.Inside);
  expect(locateInWorldArea(createCoordinate(15 + shift, 3), b)).toBe(POINT_LOCATION.Outside);
  expect([issues(after), preSave(reopen(after))]).toEqual([[], []]);
});

it('幅1目盛りの切り残しも、切られなかった島と取り違えない', () => {
  const f = face('A', box(0, 0, 20, 20), [], [box(24, 2, 28, 6)]);
  const result = resultOf(f, [[10, -5], [27.9999999, -5], [27.9999999, 10], [10, 10]]);
  expect(result.outlines?.islands ?? []).toHaveLength(0);
  expect(result.pieces[1]!.area).toHaveLength(2);
  expect(result.pieces[1]!.area.flat(2)).toContainEqual(createCoordinate(27.9999999, 2));
  expect(owners(result, [26, 4])).toEqual([0]);
});


describe('B69 接辺する外周を元のまま分ける', () => {
  it('東西に広い本土は、接する島を数えず切った土地の広さで引き継ぎ先を決める', () => {
    const f = face('A', { at: [[90, 0], [110, 0], [170, 0], [-110, 0], [-70, 0], [-70, 20], [-170, 20], [90, 20]] },
      [], [box(90, -10, 110, 0)]);
    const line = [[85, -15], [-175, -15], [-65, -15], [-65, 9.5], [-175, 9.5], [85, 9.5]] as const;
    const result = resultOf(f, line);
    expect(result.outlines?.islands).toHaveLength(1);
    const geo = createGeoParams(40075, 0);
    const [inside, outside] = pieceAreasKm2(result, geo);
    expect(inside).toBeGreaterThan(outside!); // 飛び地を含めた表示では内側が広い。
    expect(defaultInheritorIndex(result, geo)).toBe(1); // 切った土地だけでは外側が広い。
    expect(owners(result, [100, -5])).toEqual([0]);
    const before = project([oneYear(f)]);
    const after = split(before, 'A', line, { closed: true, inherit: 1, places: new Map([[0, ISLAND_PLACE.Keep]]) });
    const a = landAt(after, 'A')!, b = landAt(after, 'NEW1')!;
    expect(locateInWorldArea(createCoordinate(100, -5), a)).toBe(POINT_LOCATION.Inside);
    expect(locateInWorldArea(createCoordinate(100, -5), b)).toBe(POINT_LOCATION.Outside);
    expect(sameWorldLand([...a, ...b], landAt(before, 'A')!)).toBe(true);
  });

  it.each([0, 160, 170])('共有辺の切り口が島にも入り、開き直して動かしても隙間ができない（経度移動 %i 度）', (shift) => {
    const f = face('A', { at: [[0, 0], [20, 0], [20, 2], [20, 6], [20, 20], [0, 20]].map(([x, y]) => [x! + shift, y!] as const) },
      [], [box(20 + shift, 2, 24 + shift, 6)]);
    const line = [[10 + shift, -1], [20 + shift, -1], [20 + shift, 4], [10 + shift, 4]] as const;
    const before = project([oneYear(f)]);
    const first = beginSplit(before, 'A', line, { closed: true, inherit: 1, places: new Map([[0, ISLAND_PLACE.New]]) }).first;
    expect(first.status).toBe(PROCESS_STATUS.Committed);
    if (first.status !== PROCESS_STATUS.Committed) throw Error(first.status);
    const undone = first.command.undo(first.state).state;
    expect(serialize(undone)).toEqual(serialize(before));
    expect(serialize(first.command.redo(undone).state)).toEqual(serialize(first.state));
    const root = reopen(first.state);
    const lon = (x: number): number => ((x + shift + 180) % 360) - 180;
    const id = idAt(root, 'A', [lon(20), 4]);
    expect(id).toBeDefined();
    expect(idAt(root, 'NEW1', [lon(20), 4])).toBe(id);
    const original = featureByIdAt(root, Y(1000), F('A'))!;
    const vertex = createVertex(asVertexId('cut-moved'), createCoordinate(lon(19), 4));
    let n = 0;
    const binding = createLiveShapeEditBinding({ getRoot: () => root,
      nextVertexId: () => asVertexId(`cv${++n}`), nextRingId: () => asRingId(`cr${++n}`) }, UI_COMMAND_LABEL.Edit);
    const moved = binding.startProcess(createEditProposal(original.id, Y(1000), {
      feature: original, vertices: [vertex], movedVertexRenames: new Map([[asVertexId(id!), vertex.id]]),
    }));
    expect(moved.status).toBe(PROCESS_STATUS.Committed);
    if (moved.status !== PROCESS_STATUS.Committed) throw Error(moved.status);
    const after = reopen(moved.state);
    const lands = ['A', 'NEW1'].map((owner) => landAt(after, owner)!);
    expect(lands.filter((land) => locateInWorldArea(createCoordinate(lon(19.8), 5), land) === POINT_LOCATION.Inside)).toHaveLength(1);
    expect(idAt(after, 'A', [lon(19), 4])).toBe(idAt(after, 'NEW1', [lon(19), 4]));
    expect(worldOverlapDeg2(lands[0]!, lands[1]!)).toBe(0);
    expect([issues(after), preSave(after)]).toEqual([[], []]);
  });
});

describe('B69 一周する本土と普通の島の共有辺', () => {
  it.each(['closed', 'round'] as const)('%s の切り口を島と両側の共有頂点にする', (kind) => {
    const f = face('A', { at: [[0, 20], [20, 20], [30, 20], [120, 20], [-120, 20]], side: N },
      [], [box(20, 10, 30, 20), box(40, -30, 45, -25)]);
    const line = kind === 'closed' ? [[15, 20], [25, 20], [25, 30], [15, 30]] as const :
      [[0, 30], [25, 20], [120, 30], [240, 30]] as const;
    const before = project([oneYear(f)]);
    const result = resultOf(f, line);
    const index = result.outlines!.islands.findIndex(({ whole }) =>
      locateInWorldArea(createCoordinate(25, 15), whole.world!) === POINT_LOCATION.Inside);
    expect(index).toBeGreaterThanOrEqual(0);
    const root = reopen(split(before, 'A', line, { closed: true, inherit: 1, places: new Map([[index, ISLAND_PLACE.New]]) }));
    const id = idAt(root, 'A', [25, 20]);
    expect(id).toBeDefined();
    expect(idAt(root, 'NEW1', [25, 20])).toBe(id);
    const { byId } = verticesAt(root, Y(1000));
    const island = (featureByIdAt(root, Y(1000), F('NEW1')) as LeafFeature).shape.rings.find(({ vertexIds }) =>
      vertexIds.some((v) => byId.get(v)?.coordinate.lat === 10));
    expect(island?.vertexIds).toContain(asVertexId(id!));
    const selected = featureByIdAt(root, Y(1000), F('A'))!;
    const vertex = createVertex(asVertexId('move-circle-cut'), createCoordinate(25, 21));
    let n = 0;
    const binding = createLiveShapeEditBinding({ getRoot: () => root,
      nextVertexId: () => asVertexId(`wv${++n}`), nextRingId: () => asRingId(`wr${++n}`) }, UI_COMMAND_LABEL.Edit);
    const moved = binding.startProcess(createEditProposal(selected.id, Y(1000), {
      feature: selected, vertices: [vertex], movedVertexRenames: new Map([[asVertexId(id!), vertex.id]]),
    }));
    expect(moved.status).toBe(PROCESS_STATUS.Committed);
    if (moved.status !== PROCESS_STATUS.Committed) throw Error(moved.status);
    const after = reopen(moved.state);
    const lands = ['A', 'NEW1'].map((owner) => landAt(after, owner)!);
    expect(lands.filter((land) => locateInWorldArea(createCoordinate(24.5, 20.25), land) === POINT_LOCATION.Inside)).toHaveLength(1);
    expect(idAt(after, 'A', [25, 21])).toBe(idAt(after, 'NEW1', [25, 21]));
    expect(worldOverlapDeg2(lands[0]!, lands[1]!)).toBe(0);
    expect([issues(after), preSave(after)]).toEqual([[], []]);
  });
});


it.each([1, 2])('共有していない %i 目盛りの隙間を、切り口の点で埋めない', (ticks) => {
  const west = 20 + ticks / 1e7;
  const f = face('A', box(0, 0, 20, 20), [], [box(west, -5, 24, 10)]);
  const line = [[10, -1], [20, -1], [20, 4], [10, 4]] as const;
  const result = resultOf(f, line);
  expect(result.outlines?.islands).toHaveLength(1);
  const island = result.outlines!.islands[0]!.whole;
  const expected = worldAreaOfPlanar([[box(west, -5, 24, 10).at.map(([lon, lat]) => createCoordinate(lon, lat))]]);
  expect(sameWorldLand(worldAreaOfPlanar(island.area), expected)).toBe(true);
  const root = reopen(split(project([oneYear(f)]), 'A', line, { closed: true, inherit: 1, places: new Map([[0, ISLAND_PLACE.New]]) }));
  expect(idAt(root, 'A', [20, 4])).toBeDefined();
  // 元から接していない島の輪には、本土の切り口の点は入らない。
  const other = featureByIdAt(root, Y(1000), F('NEW1')) as LeafFeature;
  const { byId } = verticesAt(root, Y(1000));
  const ring = other.shape.rings.find(({ vertexIds }) => vertexIds.some((v) => byId.get(v)?.coordinate.lon === 24));
  expect(ring?.vertexIds).toHaveLength(4);
  expect(ring?.vertexIds.some((v) => byId.get(v)?.coordinate.lon === 20)).toBe(false);
});

it('共有辺から1目盛り離れた島の穴には、切り口の点を挿さない', () => {
  const f = face('A', box(20, -5, 24, 10), [box(20.0000001, -3, 22, 8)], [box(0, 0, 20, 20)]);
  const line = [[10, -1], [20, -1], [20, 4], [10, 4]] as const;
  const result = resultOf(f, line);
  expect(result.outlines?.islands).toHaveLength(1);
  const island = result.outlines!.islands[0]!.whole.area[0]!;
  expect(island[0]).toContainEqual(createCoordinate(20, 4));
  const lake = box(20.0000001, -3, 22, 8).at.map(([lon, lat]) => createCoordinate(lon, lat));
  expect(island[1]).toEqual(lake);
});


it.each([[-2, -2], [-2, -1], [-1, -1], [1, 0], [2, 0]])(
  '共有辺のすぐ横を通る刃でも土地を失わない（経度 %i、緯度 %i 目盛り）', (dx, dy) => {
    const f = face('A', { at: [[0, 0], [20, 0], [20, 2], [20, 6], [20, 20], [0, 20]] }, [], [box(20, 2, 24, 6)]);
    const x = 20 + dx / 1e7;
    const line = [[10, -2], [x, -1], [x, 6 + dy / 1e7], [10, 4]] as const;
    const result = resultOf(f, line);
    if (dx < 0) {
      // 刃は共有辺に届いていない。元の接辺に刃の角を挿さない。
      expect(result.outlines?.islands).toHaveLength(1);
      expect(result.outlines!.islands[0]!.whole.area[0]![0]).toEqual(box(20, 2, 24, 6).at.map(([lon, lat]) => createCoordinate(lon, lat)));
    } else {
      // 島の幅1〜2目盛りの正の面積を持つ切片も、広い本土の切片と同じ側に残る。
      expect(result.pieces[0]!.area.flat(2)).toContainEqual(createCoordinate(x, 2));
      expect(result.pieces[0]!.area.flat(2)).toContainEqual(createCoordinate(x, 6));
    }
    const before = project([oneYear(f)]);
    const first = beginSplit(before, 'A', line, { closed: true, inherit: 1 }).first;
    expect(first.status).toBe(PROCESS_STATUS.Committed);
    if (first.status !== PROCESS_STATUS.Committed) throw Error(first.status);
    const after = reopen(first.state);
    const a = landAt(after, 'A')!, b = landAt(after, 'NEW1')!;
    expect(sameWorldLand([...a, ...b], landAt(before, 'A')!)).toBe(true);
    expect(worldOverlapDeg2(a, b)).toBe(0);
    expect([issues(after), preSave(after)]).toEqual([[], []]);
  });
