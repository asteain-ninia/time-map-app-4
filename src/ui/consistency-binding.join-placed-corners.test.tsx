// 吸着せずに、隣の角とちょうど同じ位置に置いた頂点を共有頂点にする（原則 9）ことと、動かしてできた境の途中に隣が前から持つ
// 頂点を、自分の境にも入れる（B973）こと。
//
//   npx vitest run src/ui/consistency-binding.join-placed-corners.test.tsx

import { describe, expect, it, vi } from 'vitest';

import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { joinPlacedCorners } from '../domain/editing/join-placed-corners';
import { withLeafShape, type LeafFeature } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';

import { createLiveAddBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createEditRig, shapesAt, type EditRig } from './fixtures-edit-rig';
import { F, Y, aggOf, calendar, hist, issues, leafOf, project, reopen, starts, verts, type EntrySpec } from './fixtures-vanish-shape';
import { featuresAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { TOOL_ID } from './shell/tools';
import { startAtOnce } from '../test-support/start-at-once';
import { createRingEditBootstrap } from './tool-bootstraps';

type Pt = readonly [string, number, number];
const rec = (id: string, year: number, ring: readonly Pt[], opts: Parameters<typeof leafOf>[2] = {}): EntrySpec =>
  ({ year, features: [leafOf(id, ring.map(([v]) => v), opts)], vertices: verts(ring) });
const box = (id: string, w: number, s: number, e: number, n: number): readonly Pt[] =>
  [[`${id}0`, w, s], [`${id}1`, e, s], [`${id}2`, e, n], [`${id}3`, w, n]];
const mintsOf = (root: DomainRoot) => {
  let n = 0;
  return { getRoot: () => root, nextVertexId: () => asVertexId(`w-${String((n += 1))}`), nextRingId: () => asRingId(`w-${String((n += 1))}`) };
};
function add(root: DomainRoot, id: string, year: number, ring: readonly Pt[]): DomainRoot {
  const result = createLiveAddBinding(mintsOf(root)).startProcess(createEditProposal(F(id), Y(year), {
    feature: leafOf(id, ring.map(([v]) => v)), vertices: verts(ring), sharedCandidateIds: new Map(),
  }));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
  expect(result.command.undo(result.state).state).toBe(root);
  return result.state;
}
/** 頂点 `moved` を、書いた座標へちょうど動かす（吸着なし）。 */
function move(root: DomainRoot, id: string, year: number, moved: readonly Pt[]): DomainRoot {
  const feature = featuresAt(root, Y(year)).find((f) => f.id === F(id))!;
  const result = createLiveShapeEditBinding(mintsOf(root), UI_COMMAND_LABEL.Edit).startProcess(
    createEditProposal(F(id), Y(year), buildSnapshot({ feature, vertices: verts(moved) })),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
  expect(result.command.undo(result.state).state).toBe(root);
  return result.state;
}
const at = (root: DomainRoot, id: string, year: number): string[] =>
  shapesAt(root, Y(year)).get(id)![0]!.map((v) => `${v.id}@${String(v.lon)},${String(v.lat)}`);
const idAt = (root: DomainRoot, id: string, year: number, lon: number, lat: number): string | undefined =>
  shapesAt(root, Y(year)).get(id)![0]!.find((v) => v.lon === lon && v.lat === lat)?.id;
const sound = (root: DomainRoot): void => {
  expect(issues(root)).toEqual([]);
  expect(checkConsistency(root, calendar).notices ?? []).toEqual([]);
  expect(reopen(root).histories).toEqual(root.histories);
};
const rigOf = (root: DomainRoot): EditRig => createEditRig(root.histories, { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 0 });

describe('世界を一周する輪に角を 2 つ付ける', () => {
  function place(north: readonly Pt[], west: number, east: number, westFirst: boolean, leavesFirst?: 'east' | 'west'): DomainRoot {
    const ring = createTerritoryRing(asRingId('r-B'), north.map(([v]) => asVertexId(v)), undefined, 'north');
    const face = withLeafShape(leafOf('B', ['b0', 'b1', 'b2']), createShape([ring]));
    const b = hist('B', [{ year: 0, features: [face], vertices: verts(north) }]);
    const south = (year: number, left: number, right: number): EntrySpec => {
      const pts: Pt[] = [['a0', west, 10], ['a1', east, 10], ['a2', east, right], ['a3', west, left]];
      return rec('A', year, westFirst ? [pts[3]!, ...pts.slice(0, 3)] : pts);
    };
    const middle = leavesFirst === undefined ? [] : [leavesFirst === 'east' ? south(1300, 40, 32) : south(1300, 32, 40)];
    const a = hist('A', [south(1000, 30, 30), ...middle, south(1500, 32, 32)]);
    return reopen(move(project([a, b]), 'A', 1100, [['a2', east, 40], ['a3', west, 40]]));
  }

  it.each([false, true])('1 頂点の輪では、それぞれが離れる年まで共有する（西から %s）', (westFirst) => {
    const root = place([['b0', -90, 40]], -60, -30, westFirst, 'east');
    expect(starts(root, 'B')).toEqual(['0', '1100', '1300', '1500']);
    expect([1100, 1300, 1500].map((y) => [-60, -30].map((x) => idAt(root, 'B', y, x, 40))))
      .toEqual([['a3', 'a2'], ['a3', undefined], [undefined, undefined]]);
    sound(root);
  });

  it.each([false, true])('2 頂点の輪では、半周の辺を割る点も置いた角と共有する（西から %s）', (westFirst) => {
    const root = place([['b0', -90, 40], ['b1', 90, 40]], 0, 120, westFirst);
    expect(starts(root, 'B')).toEqual(['0', '1100', '1500']);
    expect([1100, 1500].map((y) => [0, 120].map((x) => idAt(root, 'B', y, x, 40))))
      .toEqual([['a3', 'a2'], [undefined, undefined]]);
    sound(root);
  });

  it.each([false, true])('日付変更線をまたぐ西回りの輪で、西の角が先に離れる（西から %s）', (westFirst) => {
    const root = place([['b0', 90, 40], ['b1', 0, 40]], 160, -150, westFirst, 'west');
    expect([1100, 1300, 1500].map((y) => [160, -150].map((x) => idAt(root, 'B', y, x, 40))))
      .toEqual([['a3', 'a2'], [undefined, 'a2'], [undefined, undefined]]);
    sound(root);
  });
});

describe('隣の角とちょうど同じ位置に置いた頂点', () => {
  const N = box('n', 0, 0, 10, 10);

  it.each(['描く', '動かす'])('角を重ねて面を%s。元の番号に戻る年から新しい隣の辺へ入れる', (operation) => {
    const tip = (x: number): readonly Pt[] => [['l', 7, 1], ['n', x, 2], ['u', 7, 3]];
    const a = (x: number): readonly Pt[] => [['p', x, 2], ['r', 11, 6], ['s', 10, 6]];
    const n = hist('N', [rec('N', 0, tip(12)), rec('N', 1500, tip(9.5))]);
    const b = hist('B', [rec('B', 1500, box('b', 12, 0, 20, 5))]);
    const root = operation === '描く' ? add(project([n, b]), 'A', 1000, a(12))
      : move(project([n, b, hist('A', [rec('A', 0, a(13))])]), 'A', 1000, [['p', 12, 2]]);
    const after = reopen(root);
    expect([1000, 1499, 1500].map((y) => idAt(after, 'A', y, 12, 2))).toEqual(['n', 'n', 'p']);
    expect(idAt(after, 'B', 1500, 12, 2)).toBe('p');
    sound(after);
  });

  it('隣の角の番号だけが替わってから動いても、元の角をその年の境へ入れる', () => {
    const tip = (id: string, x: number): readonly Pt[] => [['l', 7, 1], [id, x, 2], ['u', 7, 3]];
    const n = hist('N', [rec('N', 0, tip('n', 12)), rec('N', 1250, tip('q', 12)), rec('N', 1500, tip('q', 9.5))]);
    const b = hist('B', [rec('B', 1500, box('b', 12, 0, 20, 5))]);
    const snapMarks = [{ at: Y(1250), from: asVertexId('n'), to: asVertexId('q'), trackedBefore: null }];
    const after = reopen(add({ ...project([n, b]), snapMarks }, 'A', 1000, [['p', 12, 2], ['r', 11, 6], ['s', 10, 6]]));
    expect([1000, 1250, 1500].map((y) => idAt(after, 'A', y, 12, 2))).toEqual(['n', 'q', 'p']);
    expect(idAt(after, 'B', 1500, 12, 2)).toBe('p');
    sound(after);
  });

  it('共有が切れた面と、共有しなかった面には隣が動く年の錨を作らない', () => {
    const a = (x: number): readonly Pt[] => [['a0', 0, 0], ['a1', x, 0], ['a2', 5, 10], ['a3', 0, 10]];
    const b = box('b', 10, 0, 20, 10);
    const c = (x: number): readonly Pt[] => [['a1', x, 0], ['c1', 12, -10], ['c2', 19, -10]];
    const original = hist('C', [rec('C', 175, c(7)), rec('C', 185, c(10))]);
    const root = project([
      hist('A', [rec('A', 100, a(5)), rec('A', 175, a(7)), rec('A', 185, a(10))]),
      hist('B', [{ ...rec('B', 100, b), end: 160 }, rec('B', 200, [['b0', 10, 5], ...b.slice(1)])]),
      original,
    ]);
    const after = reopen(move(root, 'A', 150, [['a1', 10, 0]]));
    expect([starts(after, 'A'), starts(after, 'C')]).toEqual([['100', '150', '175', '185'], ['175', '185']]);
    expect(after.histories.find((h) => h.featureId === F('C'))).toEqual(original);
    sound(after);
  });

  it('置いた角が離れて戻る場合も、最初に離れた年に書き置きの共有を終える', () => {
    const a = (x: number): readonly Pt[] => [['a0', 0, 0], ['a1', x, 0], ['a2', 5, 10], ['a3', 0, 10]];
    const b = box('b', 10, 0, 20, 10);
    const root = project([
      hist('A', [rec('A', 100, a(5)), rec('A', 175, a(7)), rec('A', 185, a(10))]),
      hist('B', [{ ...rec('B', 100, b), end: 160 }, rec('B', 200, [['b0', 10, 5], ...b.slice(1)])]),
    ]);
    const after = reopen(move(root, 'A', 150, [['a1', 10, 0]]));
    expect(after.snapMarks?.filter((m) => m.undoesSnap).map((m) => m.at.year)).toEqual([175]);
    const drawn = add(after, 'C', 100, [['a1', 5, 0], ['c1', 12, -10], ['c2', 19, -10]]);
    expect([150, 175, 185, 200].map((y) => at(drawn, 'C', y)[0]))
      .toEqual(['b0@10,0', 'a1@7,0', 'a1@10,0', 'a1@10,0']);
    sound(drawn);
  });

  it('置いた角が隣より古い年に動いても、描く順によらずその年で共有を終える', () => {
    const b = box('b', 10, 0, 20, 10);
    const root = project([
      hist('A', [rec('A', 100, box('a', 0, 0, 5, 10)), rec('A', 175, [['a0', 0, 0], ['a1', 7, 0], ['a2', 5, 10], ['a3', 0, 10]])]),
      hist('B', [rec('B', 100, b), rec('B', 200, [['b0', 10, 5], ...b.slice(1)])]),
    ]);
    const draw = (r: DomainRoot) => add(r, 'C', 100, [['a1', 5, 0], ['c1', 12, -10], ['c2', 19, -10]]);
    const place = (r: DomainRoot) => move(r, 'A', 150, [['a1', 10, 0]]);
    const after = draw(reopen(place(root)));
    expect([100, 150, 174, 175, 199, 200].map((y) => at(after, 'C', y)[0]))
      .toEqual(['a1@5,0', 'b0@10,0', 'b0@10,0', 'a1@7,0', 'a1@7,0', 'a1@7,0']);
    expect(after.histories).toEqual(place(draw(root)).histories);
    sound(after);
  });

  it('描いた面の角は、隣の角と同じ頂点になる。隣の歴史の錨は増えず、動かすと両方の境が動く', () => {
    const root = project([hist('N', [rec('N', 0, N)])]);
    const after = add(root, 'T', 1000, box('t', 10, 0, 20, 10));
    expect([idAt(after, 'T', 1000, 10, 0), idAt(after, 'T', 1000, 10, 10)]).toEqual(['n1', 'n2']);
    expect(after.histories[0]).toBe(root.histories[0]);
    sound(after);
    const moved = move(after, 'T', 1200, [['n1', 11, 1]]);
    expect(idAt(moved, 'N', 1200, 11, 1)).toBeDefined();
    sound(moved);
  });

  it('隣の角が動く年まで共有し、描いた面の形は変わらない（B974）', () => {
    const root = project([hist('N', [rec('N', 0, N), rec('N', 1500, [N[0]!, ['n1', 9, 0], N[2]!, N[3]!])])]);
    const after = add(root, 'T', 1000, box('t', 10, 0, 20, 10));
    expect(starts(after, 'T')).toEqual(['1000', '1500']);
    expect(idAt(after, 'T', 1000, 10, 0)).toBe('n1');
    expect(idAt(after, 'T', 1000, 10, 10)).toBe('n2');
    expect(idAt(after, 'T', 1500, 10, 0)).toBe('t0');
    expect(idAt(after, 'T', 1500, 10, 10)).toBe('n2');
    expect(after.histories[0]).toBe(root.histories[0]);
    sound(after);
  });

  it('隣の角が離れて戻ると、面を動かして合わせた角も、描いた角と同じ期間だけ共有する', () => {
    const away = (x: number): readonly Pt[] => [N[0]!, ['n1', x, 0], N[2]!, N[3]!];
    const neighbour = hist('N', [rec('N', 0, N), rec('N', 1200, away(9)), rec('N', 1400, N), rec('N', 1600, away(8))]);
    const t = box('t', 10, 0, 20, 10);
    const drawn = add(project([neighbour]), 'T', 1000, t);
    const moved = move(project([neighbour, hist('T', [rec('T', 0, box('t', 12, 0, 20, 10))])]), 'T', 1000, [t[0]!, t[3]!]);
    for (const after of [drawn, moved]) {
      expect([1000, 1200, 1400, 1600].map((y) => idAt(after, 'T', y, 10, 0))).toEqual(['n1', 't0', 'n1', 't0']);
      sound(after);
    }
  });

  it.each([false, true])('古い年に吸着して描いた面も元の角に戻る。描く順によらない（隣の番号変更 %s）', (renamed) => {
    const b = box('b', 10, 0, 20, 10);
    let root = project([
      hist('A', [rec('A', 100, box('a', 0, 0, 5, 10))]),
      hist('B', renamed ? [rec('B', 100, b)] : [rec('B', 100, b), rec('B', 200, [['b0', 10, 5], ...b.slice(1)])]),
    ]);
    if (renamed) {
      const rig = rigOf(root);
      rig.use(Y(200), TOOL_ID.EditVertex, 'B');
      expect(rig.drag([10, 0], [10, 5])).toBe('committed');
      root = rig.root;
    }
    const draw = (r: DomainRoot) => add(r, 'C', 100, [['a1', 5, 0], ['c1', 12, -10], ['c2', 19, -10]]);
    const place = (r: DomainRoot) => move(r, 'A', 150, [['a1', 10, 0]]);
    const after = draw(reopen(place(root)));
    expect([100, 150, 199, 200, 250].map((y) => at(after, 'C', y)[0]))
      .toEqual(['a1@5,0', 'b0@10,0', 'b0@10,0', 'a1@10,0', 'a1@10,0']);
    expect(after.histories).toEqual(place(draw(root)).histories);
    sound(after);
  });

  it.each(['描く', '動かす'])('角を合わせて面を%s。共有を終えた年に、離れた隣どうしの境はつながない', (operation) => {
    const b = hist('B', [
      rec('B', 100, box('b', 10, 0, 20, 10)),
      rec('B', 200, [['b0', 10, 15], ['b1', 20, 0], ['b2', 20, 10], ['b3', 12, 16]]),
    ]);
    const c = hist('C', [rec('C', 100, box('c', 0, 12, 10, 20))]);
    const root = operation === '描く'
      ? add(project([b, c]), 'A', 100, box('a', 0, -10, 10, 0))
      : move(project([b, c, hist('A', [rec('A', 50, box('a', 0, -10, 8, 0))])]), 'A', 100, [['a2', 10, 0]]);
    const after = reopen(root);
    expect([100, 199, 200].map((y) => idAt(after, 'A', y, 10, 0))).toEqual(['b0', 'b0', 'a2']);
    expect(starts(after, 'C')).toEqual(['100']);
    expect(after.histories.find((h) => h.featureId === F('C'))).toEqual(c);
  });

  it('隣の角が動く年より前に、自分がその位置を離れるなら、つなぐ', () => {
    const root = project([
      hist('N', [rec('N', 0, N), rec('N', 1500, [N[0]!, ['n1', 9, 0], N[2]!, N[3]!])]),
      hist('A', [rec('A', 0, box('a', 12, 0, 20, 10)), rec('A', 1300, box('a', 14, 0, 20, 10))]),
    ]);
    const after = move(root, 'A', 1000, [['a0', 10, 0]]);
    expect(idAt(after, 'A', 1000, 10, 0)).toBe('n1');
    expect(at(after, 'A', 1300)).toEqual(at(root, 'A', 1300));
    expect(issues(after)).toEqual([]);
  });

  it('角を隣の境へ動かしたときも、その角が離れる年まで共有する', () => {
    const root = project([
      hist('N', [rec('N', 0, N)]),
      hist('A', [rec('A', 0, box('a', 12, 5, 20, 9)), rec('A', 1500, box('a', 14, 5, 20, 9))]),
    ]);
    const after = move(root, 'A', 1000, [['a0', 10, 5]]);
    expect(starts(after, 'N')).toEqual(['0', '1000', '1500']);
    expect(idAt(after, 'N', 1000, 10, 5)).toBe(idAt(after, 'A', 1000, 10, 5));
    expect(at(after, 'N', 1500)).toEqual(at(root, 'N', 1500));
    sound(after);
  });

  it('より新しい年の記録に、隣の角と同じ位置の別の頂点が前からあれば、その年からはつながない', () => {
    // A の a0 は、1500 年の記録では前から (10,0) にあり、N の n1 とは別の頂点のまま。
    const root = project([
      hist('N', [rec('N', 0, N)]),
      hist('A', [rec('A', 0, box('a', 12, 0, 20, 10)), rec('A', 1500, box('a', 10, 0, 20, 10))]),
    ]);
    const after = move(root, 'A', 1000, [['a0', 10, 0]]);
    expect(idAt(after, 'A', 1000, 10, 0)).toBe('n1');
    expect(at(after, 'A', 1500)).toEqual(at(root, 'A', 1500));
    expect(after.histories[0]).toBe(root.histories[0]);
    expect(issues(after)).toEqual([]);
  });

  it('頂点を動かして隣の角にちょうど重ねると、その年から同じ頂点になる。古い年は変わらない', () => {
    const root = project([hist('N', [rec('N', 0, N)]), hist('A', [rec('A', 0, [['a0', 12, 0], ['a1', 20, 0], ['a2', 20, 10], ['a3', 12, 10]])])]);
    const after = move(root, 'A', 1000, [['a0', 10, 0]]);
    expect(idAt(after, 'A', 1000, 10, 0)).toBe('n1');
    expect(at(after, 'A', 999)).toEqual(at(root, 'A', 999));
    expect(after.histories[0]).toBe(root.histories[0]);
    sound(after);
  });

  it('選んでいた頂点は、隣の頂点になっても選んだままで、続けて一緒に動かせる', () => {
    const rig = rigOf(project([hist('N', [rec('N', 0, N)]), hist('A', [rec('A', 0, [['a0', 12, 1], ['a1', 20, 0], ['a2', 20, 10], ['a3', 12, 10]])])]));
    rig.use(Y(1000), TOOL_ID.EditVertex, 'A');
    rig.selectVertices('A', ['a0', 'a1']);
    expect(rig.drag([12, 1], [10, 0])).toBe('committed');
    const [corner, other] = [idAt(rig.root, 'A', 1000, 10, 0)!, idAt(rig.root, 'A', 1000, 18, -1)!];
    expect(corner).toBe('n1');
    expect([...rig.selected].sort()).toEqual([corner, other].sort());
    expect(rig.drag([10, 0], [11, 1])).toBe('committed');
    expect([idAt(rig.root, 'A', 1000, 11, 1), idAt(rig.root, 'A', 1000, 19, 0)].map(String).sort()).toEqual([...rig.selected].sort());
  });

  it('面を動かして 2 つの角が隣の角に重なれば、2 つとも同じ頂点になる', () => {
    const root = project([hist('N', [rec('N', 0, N)]), hist('A', [rec('A', 0, box('a', 12, 0, 20, 10))])]);
    const after = move(root, 'A', 1000, box('a', 10, 0, 18, 10));
    expect([idAt(after, 'A', 1000, 10, 0), idAt(after, 'A', 1000, 10, 10)]).toEqual(['n1', 'n2']);
    sound(after);
  });

  it('別の面から動かした頂点を、隣の角の頂点を既に引く輪も持つなら、つながない（1 つの頂点を 2 度引かない）', () => {
    // a3 は A と X が共有する。(10,0) は、X には新しい位置で、A には前から n1 がある。
    const state = (a3: Pt): DomainRoot => project([
      hist('N', [rec('N', 0, N)]), hist('A', [rec('A', 0, [['n1', 10, 0], ['a1', 20, 0], ['a2', 20, 10], a3])]),
      hist('X', [rec('X', 0, [a3, ['x1', 20, 20], ['x2', 12, 20]])]),
    ]);
    const after = state(['a3', 10, 0]);
    expect(joinPlacedCorners(state(['a3', 12, 10]), after, new Set([asVertexId('a3')]), Y(0), calendar)).toBe(after);
  });

  it('同じ面の角の上へ別の角を動かすと、断る', () => {
    const A: readonly Pt[] = [['n1', 10, 0], ['a1', 20, 0], ['a2', 20, 10], ['a3', 12, 10]];
    const root = project([hist('N', [rec('N', 0, N)]), hist('A', [rec('A', 0, A)])]);
    const binding = createLiveShapeEditBinding(mintsOf(root), UI_COMMAND_LABEL.Edit);
    const feature = featuresAt(root, Y(1000)).find((f) => f.id === F('A'))!;
    const result = binding.startProcess(createEditProposal(F('A'), Y(1000), buildSnapshot({ feature, vertices: verts([['a3', 10, 0]]) })));
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
  });
});

describe('共有を解除して分けた頂点（FR-33）', () => {
  // N と A の角 (10,0)・(10,10) は、同じ位置の別の頂点。
  const root = project([hist('N', [rec('N', 0, box('n', 0, 0, 10, 10))]), hist('A', [rec('A', 0, box('a', 10, 0, 20, 10))])]);
  const cornersApart = (r: DomainRoot, year: number): void => {
    expect(idAt(r, 'N', year, 10, 10)).toBe('n2');
    expect(idAt(r, 'A', year, 10, 10)).toBe('a3');
  };

  it('別の頂点を動かしても、つなぎ直さない', () => {
    const after = move(root, 'A', 1000, [['a1', 22, 0]]);
    cornersApart(after, 1000);
    expect(after.histories[0]).toBe(root.histories[0]);
  });

  it('別の面をその横に描いても、分けた 2 つの頂点はつながらない。描いた角は、どちらともつながない', () => {
    const after = add(root, 'T', 1000, [['t0', 5, 15], ['t1', 10, 10], ['t2', 15, 15]]);
    cornersApart(after, 1000);
    expect(idAt(after, 'T', 1000, 10, 10)).toBe('t1');
  });

  it('分けた頂点を両方とも同じだけ動かしても、つながらない', () => {
    const P = project([
      hist('P', [{ year: 0, features: [aggOf('P')], vertices: [] }]),
      hist('N', [rec('N', 0, box('n', 0, 0, 10, 10), { parent: 'P' })]), hist('A', [rec('A', 0, box('a', 10, 0, 20, 10), { parent: 'P' })]),
    ]);
    const after = move(P, 'P', 1000, [...box('n', 1, 1, 11, 11), ...box('a', 11, 1, 21, 11)]);
    expect([idAt(after, 'N', 1000, 11, 11), idAt(after, 'A', 1000, 11, 11)]).toEqual(['n2', 'a3']);
    // 動かした先に、別の面 C の角があっても同じ。C の角ともつながない。
    const C = project([...P.histories, hist('C', [rec('C', 0, [['c0', 11, 11], ['c1', 15, 19], ['c2', 7, 19]])])]);
    const onto = move(C, 'P', 1000, [...box('n', 1, 1, 11, 11), ...box('a', 11, 1, 21, 11)]);
    expect(['N', 'A', 'C'].map((id) => idAt(onto, id, 1000, 11, 11))).toEqual(['n2', 'a3', 'c0']);
  });
});

describe('存在しない年の記録の角と同じ位置に置いた頂点', () => {
  // D は 100〜200 年は P の、200 年からは Q の直轄領という記録。Q は 300 年からなので、200〜300 年の D は存在しない。
  const country = (id: string) => ({ features: [aggOf(id)], vertices: [] });
  const domain = (parent: string, year: number): EntrySpec =>
    rec('D', year, [['q', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['p', 10, 10]], { parent, directDomain: true });
  const seat = (id: string, parent: string, w: number, year: number): EntrySpec => rec(id, year, box(id.toLowerCase(), w, 0, w + 5, 5), { parent });
  const histories = [
    hist('P', [{ year: 100, end: 200, ...country('P') }]), hist('Q', [{ year: 300, ...country('Q') }]),
    hist('A', [seat('A', 'P', 60, 100)]), hist('B', [seat('B', 'Q', 70, 300)]),
    hist('D', [domain('P', 100), domain('Q', 200), domain('Q', 300)]),
  ];
  const root = project(histories);
  const T = box('t', 20, 0, 30, 10);

  it('描いた角は、存在しない地物の角とつながらない。描いた面の角を動かしても、その地物は変わらない', () => {
    const after = add(root, 'T', 250, T);
    expect([idAt(after, 'T', 250, 20, 0), idAt(after, 'T', 250, 20, 10)]).toEqual(['t0', 't3']);
    const moved = move(after, 'T', 260, [['t0', 23, 2]]);
    expect(moved.histories.find((h) => h.featureId === F('D'))).toBe(root.histories.find((h) => h.featureId === F('D')));
  });

  it('動かした角も同じ', () => {
    const away = project([...histories, hist('T', [rec('T', 250, [['t0', 22, 0], ...T.slice(1)])])]);
    expect(idAt(move(away, 'T', 250, [['t0', 20, 0]]), 'T', 250, 20, 0)).toBe('t0');
  });

  it('同じ位置に見えている隣の角もあれば、見えている隣の角とつなぐ', () => {
    const seen = project([...histories, hist('S', [rec('S', 250, box('s', 20, -10, 30, 0))])]);
    const after = add(seen, 'T', 250, T);
    expect([idAt(after, 'T', 250, 20, 0), idAt(after, 'T', 250, 30, 0)]).toEqual(['s3', 's2']);
  });
});

describe('動かしてできた境の途中に、隣が前から持つ頂点が来る（B973）', () => {
  const plain = box('n', 0, 0, 10, 10);
  const mid: readonly Pt[] = [plain[0]!, plain[1]!, ['m', 10, 5], plain[2]!, plain[3]!];
  const A: readonly Pt[] = [['a0', 12, 0], ['a1', 20, 0], ['a2', 20, 10], ['a3', 12, 10]];
  const touching = box('a', 10, 0, 18, 10);

  it('面を動かして付けた境は、隣の途中の頂点も持つ。隣の歴史の錨は増えず、取り消しは 1 回', () => {
    const root = project([hist('N', [rec('N', 0, mid)]), hist('A', [rec('A', 0, A)])]);
    const after = move(root, 'A', 1000, touching);
    expect(at(after, 'A', 1000)).toContain('m@10,5');
    expect(at(after, 'A', 999)).toEqual(at(root, 'A', 999));
    expect(after.histories[0]).toBe(root.histories[0]);
    sound(after);
  });

  it('隣が一部の年だけ持つ頂点は、その年だけ持つ', () => {
    const root = project([hist('N', [rec('N', 0, plain), rec('N', 1200, mid), rec('N', 1400, plain)]), hist('A', [rec('A', 0, A)])]);
    const after = move(root, 'A', 1000, touching);
    expect([1000, 1200, 1400].map((year) => at(after, 'A', year).includes('m@10,5'))).toEqual([false, true, false]);
    expect(starts(after, 'A')).toEqual(['0', '1000', '1200', '1400']);
    sound(after);
  });

  it('集約地物を動かしても、下位領域の境に入る', () => {
    const root = project([
      hist('P', [{ year: 0, features: [aggOf('P')], vertices: [] }]),
      hist('N', [rec('N', 0, mid)]), hist('A', [rec('A', 0, A, { parent: 'P' })]),
    ]);
    const after = move(root, 'P', 1000, touching);
    expect(at(after, 'A', 1000)).toContain('m@10,5');
    sound(after);
  });

  it('頂点を 1 つ動かすときも、辺から頂点を引き出すときも入る', () => {
    const tri: readonly Pt[] = [['a0', 10, 0], ['a1', 20, 0], ['a2', 20, 10], ['a3', 13, 9]];
    const root = project([hist('N', [rec('N', 0, mid)]), hist('A', [rec('A', 0, tri)])]);
    const moved = move(root, 'A', 1000, [['a3', 10, 9]]);
    expect(at(moved, 'A', 1000)).toContain('m@10,5');

    const low: readonly Pt[] = [['a0', 10, 0], ['a1', 20, 0], ['a2', 14, 14]];
    const rig = rigOf(project([hist('N', [rec('N', 0, mid)]), hist('A', [rec('A', 0, low)])]));
    rig.use(Y(1000), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([12, 7], [9, 8])).toBe('committed');
    expect(at(rig.root, 'A', 1000)).toContain('m@10,5');
    expect(issues(rig.root)).toEqual([]);
  });

  it('動かした角が隣の頂点になっても、その頂点が無い年の隣に入る', () => {
    // N の (10,6) の m は 1200 年に削除してある。
    const m6: readonly Pt[] = [plain[0]!, plain[1]!, ['m', 10, 6], plain[2]!, plain[3]!];
    const root = project([
      hist('N', [rec('N', 0, m6), rec('N', 1200, plain)]),
      hist('T', [rec('T', 0, [['t0', 12, 6], ['t1', 20, 4], ['t2', 20, 8]])]),
    ]);
    const after = move(root, 'T', 1000, [['t0', 10, 6]]);
    for (const year of [1000, 1200]) expect([idAt(after, 'T', year, 10, 6), idAt(after, 'N', year, 10, 6)]).toEqual(['m', 'm']);
    expect(starts(after, 'N')).toEqual(['0', '1200']);
    sound(after);
    const later = move(after, 'T', 1300, [['m', 11, 6]]);
    expect(idAt(later, 'N', 1300, 11, 6)).toBeDefined();
    sound(later);
  });

  it('追加した飛び地の角が隣の頂点になっても、その頂点が無い年の隣に入る', () => {
    const m6: readonly Pt[] = [plain[0]!, plain[1]!, ['m', 10, 6], plain[2]!, plain[3]!];
    const root = project([hist('N', [rec('N', 0, m6), rec('N', 1200, plain)]), hist('T', [rec('T', 0, box('t', 30, 0, 40, 10))])]);
    const feature = featuresAt(root, Y(1000)).find((f) => f.id === F('T')) as LeafFeature;
    const isle: readonly Pt[] = [['i0', 10, 6], ['i1', 14, 4], ['i2', 14, 8]];
    const rings = [...feature.shape.rings, createTerritoryRing(asRingId('isle'), isle.map(([v]) => asVertexId(v)))];
    const result = createLiveShapeEditBinding(mintsOf(root), UI_COMMAND_LABEL.Edit).startProcess(createEditProposal(F('T'), Y(1000), buildSnapshot({
      feature: withLeafShape(feature, createShape(rings)), vertices: verts(isle),
    })));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
    expect(idAt(result.state, 'N', 1200, 10, 6)).toBe('m');
    sound(result.state);
  });

  it.each(['飛び地', '穴'] as const)('追加した%sの境の途中に隣の頂点が来れば、追加した輪にも入る', (kind) => {
    const isle = box('i', 10, 0, 14, 10);
    // 穴のときは、T の中にある N のまわりを、N と同じ形にくり抜く。
    const around = box('h', 0, 0, 10, 10);
    const outer = kind === '穴' ? box('t', -20, -20, 40, 40) : box('t', 30, 0, 40, 10);
    const root = project([hist('N', [rec('N', 0, mid)]), hist('T', [rec('T', 1000, outer)])]);
    const feature = featuresAt(root, Y(1000)).find((f) => f.id === F('T')) as LeafFeature;
    const ids = (ring: readonly Pt[]) => ring.map(([v]) => asVertexId(v));
    const added = kind === '穴' ? createHoleRing(asRingId('new'), ids(around), feature.shape.rings[0]!.id) : createTerritoryRing(asRingId('new'), ids(isle));
    let minted = 0;
    const boot = createRingEditBootstrap(() => root, () => Y(1000), (prefix) => `${prefix}-new-${String((minted += 1))}`, () => true, startAtOnce);
    const finished = vi.fn<Parameters<typeof boot.startProcess>[2]>();
    boot.startProcess(buildSnapshot({
      feature: withLeafShape(feature, createShape([...feature.shape.rings, added])), vertices: verts(kind === '穴' ? around : isle),
    }), Y(1000), finished);
    const outcome = finished.mock.calls[0]![0];
    if (outcome?.kind !== 'processed' || outcome.result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(outcome));
    expect(shapesAt(outcome.result.state, Y(1000)).get('T')![1]!.map((v) => v.id)).toContain('m');
    expect(outcome.result.state.histories[0]).toBe(root.histories[0]);
    sound(outcome.result.state);
  });

  it('動かした角が隣の角と同じ頂点になったときも、できた境に隣の途中の頂点が入る。触らない第三の面は変わらない', () => {
    const tri: readonly Pt[] = [['n1', 10, 0], ['a1', 20, 0], ['a2', 20, 10], ['a3', 13, 9]];
    // W は N の西の境に接し、境の途中に N の持たない頂点 w を持つ。
    const W: readonly Pt[] = [['w0', -9, 0], ['n0', 0, 0], ['w', 0, 5], ['n3', 0, 10], ['w3', -9, 10]];
    const root = project([hist('N', [rec('N', 0, mid)]), hist('A', [rec('A', 0, tri)]), hist('W', [rec('W', 0, W)])]);
    const after = move(root, 'A', 1000, [['a3', 10, 10]]);
    expect(at(after, 'A', 1000)).toEqual(expect.arrayContaining(['n2@10,10', 'm@10,5']));
    expect(after.histories[0]).toBe(root.histories[0]);
    expect(after.histories[2]).toBe(root.histories[2]);
    expect(issues(after)).toEqual([]);
  });

  it('動かす前から隣の頂点が途中に乗っていた境には、別の頂点を動かしても入れない', () => {
    const root = project([hist('N', [rec('N', 0, mid)]), hist('A', [rec('A', 0, [['n1', 10, 0], ['a1', 20, 0], ['a2', 20, 10], ['n2', 10, 10]])])]);
    const after = move(root, 'A', 1000, [['a1', 22, 0]]);
    expect(at(after, 'A', 1000)).not.toContain('m@10,5');
  });
});
