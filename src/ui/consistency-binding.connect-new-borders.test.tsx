// 面情報の追加と重なりの解決で新しくできた境を、両側の面情報が同じ頂点で持つ（B815。要件定義書 §4.7 の原則 8）。辺へ足した
// 頂点が、より新しい年に別の形に分かれている隣の境にも入ること（B732）も、ここで確かめる。
//
//   npx vitest run src/ui/consistency-binding.connect-new-borders.test.tsx

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../domain/attributes';
import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import type { LeafFeature } from '../domain/feature';
import { cellRingSignedAreaX2 } from '../domain/geo/planar-area';
import { toCellCoordinates } from '../domain/geometry/quantize';
import { asRingId, asVertexId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { prepareSplit } from '../domain/knife/split-geometry';
import { checkConsistency } from '../domain/persistence/index';
import { applyToEnd } from '../test-support/apply-to-end';
import { splitOnScreen } from '../test-support/screen-proposals';

import { createLiveAddBinding, createLiveKnifeBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createEditRig, shapesAt } from './fixtures-edit-rig';
import { F, Y, aggOf, calendar, hist, issues, leafOf, project, reopen, starts, verts, type EntrySpec } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { TOOL_ID } from './shell/tools';

type Pt = readonly [string, number, number];
const rec = (id: string, year: number, ring: readonly Pt[]): EntrySpec => ({ year, features: [leafOf(id, ring.map(([v]) => v))], vertices: verts(ring) });
const box = (id: string, w: number, s: number, e: number, n: number): readonly Pt[] =>
  [[`${id}0`, w, s], [`${id}1`, e, s], [`${id}2`, e, n], [`${id}3`, w, n]];

/** 面を足す。重なりは、`keep` に挙げた順で先の地物を優先する。 */
function add(root: DomainRoot, id: string, year: number, ring: readonly Pt[], keep: readonly string[] = []): DomainRoot {
  let n = 0;
  const binding = createLiveAddBinding({
    getRoot: () => root, nextVertexId: () => asVertexId(`w-${String((n += 1))}`), nextRingId: () => asRingId(`w-${String((n += 1))}`),
  });
  const proposal = createEditProposal(F(id), Y(year), {
    feature: leafOf(id, ring.map(([v]) => v)), vertices: verts(ring), sharedCandidateIds: new Map(),
  });
  let result = binding.startProcess(proposal);
  if (result.status === PROCESS_STATUS.ConflictsPending) {
    result = applyToEnd(binding, proposal)(result.conflicts.map((c) => {
      const [a, b] = [c.a.featureId, c.b.featureId];
      const first = keep.indexOf(String(a)) <= keep.indexOf(String(b));
      return { conflictId: c.id, priorityFeatureId: first ? a : b, adjustFeatureId: first ? b : a };
    }));
  }
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
  expect(result.command.undo(result.state).state).toBe(root);
  return result.state;
}
/** `id` を線で分け、南側を `id` に残して、残りを面 N にする。 */
function splitLeaf(root: DomainRoot, id: string, year: number, line: readonly (readonly [number, number])[]): DomainRoot {
  const target = featuresAt(root, Y(year)).find((f) => f.id === F(id)) as LeafFeature;
  const store = verticesAt(root, Y(year));
  const result = prepareSplit(target, store, createOpenKnifeLine(line.map(([lon, lat]) => createCoordinate(lon, lat)))).result!;
  const southernmost = (piece: (typeof result.pieces)[number]) => Math.min(...piece.area.flat(2).map(({ lat }) => lat));
  const keeps = southernmost(result.pieces[0]!) < southernmost(result.pieces[1]!) ? 0 : 1;
  let n = 0;
  const ids = {
    nextFeatureId: () => F('N'), nextVertexId: () => asVertexId(`s-${String((n += 1))}`), nextRingId: () => asRingId(`s-${String((n += 1))}`),
  };
  const proposal = splitOnScreen(root, Y(year), {
    target, store: store.byId, result, choice: createInheritanceChoiceAt(keeps),
    nonInherited: { attributes: createBasicAttributes('N', 0, 1), color: target.color }, ids,
  });
  const done = createLiveKnifeBinding({ getRoot: () => root, ...ids }).startProcess(toEditProposal(proposal, Y(year)));
  if (done.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(done));
  return done.state;
}
const at = (root: DomainRoot, id: string, year: number): string[] =>
  shapesAt(root, Y(year)).get(id)![0]!.map((v) => `${v.id}@${String(v.lon)},${String(v.lat)}`);
const areaX2 = (root: DomainRoot, id: string, year: number) =>
  cellRingSignedAreaX2(toCellCoordinates(shapesAt(root, Y(year)).get(id)![0]!));
const sound = (root: DomainRoot): void => {
  expect(issues(root)).toEqual([]);
  expect(checkConsistency(root, calendar).notices ?? []).toEqual([]);
  expect(reopen(root).histories).toEqual(root.histories);
};

describe('吸着せずに隣と接して描いた面', () => {
  const root = project([hist('N', [rec('N', 0, box('n', 4, 14, 8, 28)), rec('N', 1500, box('n', 2, 14, 8, 28))])]);

  it('描いた角は、描いた年から隣にも入り、隣の角は描いた面に入る。隣の古い年は変わらない', () => {
    const after = add(root, 'T', 1000, box('t', 8, 6, 18, 20));
    for (const year of [1000, 1500]) {
      expect(at(after, 'N', year)).toContain('t3@8,20');
      expect(at(after, 'T', year)).toContain('n1@8,14');
    }
    expect(at(after, 'N', 999)).toEqual(at(root, 'N', 999));
    expect(starts(after, 'N')).toEqual(['0', '1000', '1500']);
    expect(starts(after, 'T')).toEqual(['1000']);
    sound(after);
  });

  it('描いた面が先に終わり、その後の年に別の面が同じ境を持つなら、その面にも入る', () => {
    // N の東の辺に、900 年から T が、1500 年からは E が接する。T の角 (8,20) は N に残り続けるので、E も
    // 参照する。
    const E: readonly Pt[] = [['n1', 8, 14], ['e1', 18, 14], ['e2', 18, 28], ['n2', 8, 28]];
    const N = project([hist('N', [rec('N', 0, box('n', 4, 14, 8, 28))]), hist('E', [rec('E', 1500, E)])]);
    const after = add(N, 'T', 900, box('t', 8, 6, 18, 20), ['E', 'T', 'N']);
    for (const year of [900, 1500]) expect(at(after, 'N', year)).toContain('t3@8,20');
    expect(at(after, 'E', 1500)).toContain('t3@8,20');
    expect(starts(after, 'E')).toEqual(['1500']);
    sound(after);
  });

  it('隣から離れて描けば、隣の記録は同じ物のまま', () => {
    expect(add(root, 'T', 1000, box('t', 9, 6, 18, 20)).histories[0]).toBe(root.histories[0]);
  });
});

describe('隣が別の年にだけ持つ頂点（原則 4）', () => {
  const plain = box('n', 0, 0, 10, 10);
  const mid: readonly Pt[] = [plain[0]!, plain[1]!, ['m', 10, 5], plain[2]!, plain[3]!];
  const T: readonly Pt[] = [['n1', 10, 0], ['t1', 20, 0], ['t2', 20, 10], ['n2', 10, 10]];

  it('隣が後の年に頂点を足した後で面を描いても、先に面を描いたのと同じ記録になる', () => {
    const addMid = (root: DomainRoot): DomainRoot => {
      const rig = createEditRig(root.histories, { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 0 });
      rig.use(Y(2000), TOOL_ID.EditVertex, 'N');
      expect(rig.drag([10, 5], [10, 6])).toBe('committed');
      return rig.root;
    };
    const root = project([hist('N', [rec('N', 0, plain)])]);
    const faceFirst = addMid(add(root, 'T', 1000, T));
    const midFirst = add(addMid(root), 'T', 1000, T);
    for (const year of [1000, 1999, 2000, 3000]) expect([...at(midFirst, 'T', year)].sort()).toEqual([...at(faceFirst, 'T', year)].sort());
    expect(starts(midFirst, 'T')).toEqual(starts(faceFirst, 'T'));
    sound(midFirst);
  });

  it('隣が途中の年だけ頂点を持つなら、描いた面もその年だけ持つ', () => {
    const root = project([hist('N', [rec('N', 0, plain), rec('N', 1200, mid), rec('N', 1400, plain)])]);
    const after = add(root, 'T', 1000, T);
    expect(starts(after, 'T')).toEqual(['1000', '1200', '1400']);
    expect([1000, 1200, 1400].map((year) => at(after, 'T', year).includes('m@10,5'))).toEqual([false, true, false]);
    sound(after);
  });

  it('隣が終わるだけの年では、頂点を残し、歴史の錨を分けない。先に面を描いてから隣を終わらせたのと同じ記録になる', () => {
    const N = (end?: number) => project([hist('N', [{ ...rec('N', 900, mid), ...(end === undefined ? {} : { end }) }])]);
    const after = add(N(1500), 'T', 1000, T);
    expect(starts(after, 'T')).toEqual(['1000']);
    expect(at(after, 'T', 1600)).toContain('m@10,5');
    expect(after.histories.find((h) => h.featureId === F('T'))).toEqual(add(N(), 'T', 1000, T).histories.find((h) => h.featureId === F('T')));
    sound(after);
  });

  it('重なりの解決で削った面でも、隣が終わるだけの年では歴史の錨を分けない', () => {
    const root = project([hist('N', [{ ...rec('N', 900, mid), end: 1500 }]), hist('P', [rec('P', 900, box('p', 18, 0, 30, 10))])]);
    const after = add(root, 'T', 1000, T, ['P', 'N', 'T']);
    expect(starts(after, 'T')).toEqual(['1000']);
    expect(at(after, 'T', 1600)).toContain('m@10,5');
    sound(after);
  });

  it('隣が終わった後の年から、同じ境を頂点なしで持つ面があれば、その年からは頂点を外す', () => {
    const E = [{ ...rec('N', 900, mid), end: 1500 }];
    const root = project([hist('N', E), hist('M', [rec('M', 1700, [['m0', 0, 0], ['n1', 10, 0], ['n2', 10, 10], ['m3', 0, 10]])])]);
    const after = add(root, 'T', 1000, T);
    expect(starts(after, 'T')).toEqual(['1000', '1700']);
    expect([1000, 1600, 1700].map((year) => at(after, 'T', year).includes('m@10,5'))).toEqual([true, true, false]);
    sound(after);
  });

  it('境の別々の所に接する隣が次々に終わっても、終わる年では歴史の錨を分けない', () => {
    // 100 年ごとに終わる 10 の隣が、T の西の辺に縦に並ぶ。
    const root = project(Array.from({ length: 10 }, (_, i) => hist(`N${String(i)}`, [{ ...rec(`N${String(i)}`, 900, box(`q${String(i)}-`, 0, i, 10, i + 1)), end: 1100 + i * 100 }])));
    const after = add(root, 'T', 1000, box('t', 10, 0, 20, 10));
    expect(starts(after, 'T')).toEqual(['1000']);
    expect(issues(after)).toEqual([]);
  });

  describe('隣の頂点が、より新しい年に同じ位置で別の番号になっている', () => {
    const mid2 = (id: string, lon: number): readonly Pt[] => [plain[0]!, plain[1]!, [id, lon, 5], plain[2]!, plain[3]!];
    const N = hist('N', [rec('N', 0, mid2('m', 10)), rec('N', 1300, mid2('m2', 9)), rec('N', 1500, mid2('m3', 10))]);
    const idsOf = (root: DomainRoot, years: readonly number[]) =>
      years.map((year) => at(root, 'T', year).filter((v) => v.endsWith('@10,5')).join());

    it('描いた面は、その年から新しい番号の頂点を持つ。隣が離れているだけの年では、歴史の錨を分けない', () => {
      const root = project([N]);
      const after = add(root, 'T', 1000, T);
      expect(idsOf(after, [1000, 1300, 1499, 1500, 2000])).toEqual(['m@10,5', 'm@10,5', 'm@10,5', 'm3@10,5', 'm3@10,5']);
      expect(starts(after, 'T')).toEqual(['1000', '1500']);
      expect(after.histories[0]).toBe(root.histories[0]);
      sound(after);
    });

    it('地図で動かして戻した角は、離れる年で外し、戻った年から新しい番号で共有する', () => {
      const rig = createEditRig(project([hist('N', [rec('N', 0, mid2('m', 10))])]).histories, { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 0 });
      rig.use(Y(1300), TOOL_ID.EditVertex, 'N');
      expect(rig.drag([10, 5], [9, 5])).toBe('committed');
      rig.use(Y(1500), TOOL_ID.EditVertex, 'N');
      expect(rig.drag([9, 5], [10, 5])).toBe('committed');
      const after = add(rig.root, 'T', 1000, box('t', 10, -1, 20, 11));
      expect(starts(after, 'T')).toEqual(['1000', '1300', '1500']);
      expect(idsOf(after, [1000, 1300, 1500])).toEqual(['m@10,5', '', at(after, 'N', 1500).find((v) => v.endsWith('@10,5'))]);
      sound(after);
    });

    it('元の番号の頂点を持つ隣がまだ居れば、番号を替えない', () => {
      // 1500 年からは、同じ位置に W の m と N の m3 が別々にある。
      const W = hist('W', [rec('W', 1400, [['w0', 0, 4], ['w1', 9, 4], ['m', 10, 5], ['w2', 9, 6], ['w3', 0, 6]])]);
      const after = add(project([hist('N', [rec('N', 0, mid2('m', 10)), rec('N', 1300, [['x0', -9, 0], ['x1', -5, 0], ['x2', -5, 9]]), rec('N', 1500, [['x4', 5, 20], ['m3', 10, 5], ['x5', 9, 20]])]), W]), 'T', 1000, T, ['T', 'N', 'W']);
      expect(idsOf(after, [1000, 1500])).toEqual(['m@10,5', 'm@10,5']);
    });

    it('描いた角と同じ位置に、隣が別の番号の頂点を持つ年からは、隣の頂点を使う', () => {
      // 描いた年の N には (10,5) に頂点が無く、描いた角 t0 が入る。1500 年からは N の m3 がそこにある。
      const root = project([hist('N', [rec('N', 0, plain), rec('N', 1500, mid2('m3', 10))])]);
      const after = add(root, 'T', 1000, [['t0', 10, 5], ['t1', 20, 5], ['t2', 20, 10], ['n2', 10, 10]]);
      expect(idsOf(after, [1000, 1499, 1500])).toEqual(['t0@10,5', 't0@10,5', 'm3@10,5']);
      expect(at(after, 'N', 1000)).toContain('t0@10,5');
      expect(at(after, 'N', 1500)).toEqual(at(root, 'N', 1500));
      expect(starts(after, 'T')).toEqual(['1000', '1500']);
      sound(after);
    });

    it('隣の角の番号がより新しい年に替わっていれば、その年からは替わった後の角を使う', () => {
      const root = project([hist('N', [rec('N', 0, plain), rec('N', 1500, [plain[0]!, ['k', 10, 0], plain[2]!, plain[3]!])])]);
      const after = add(root, 'T', 1000, box('t', 10, 0, 20, 10));
      expect([1000, 1500].map((year) => at(after, 'T', year).find((v) => v.endsWith('@10,0')))).toEqual(['n1@10,0', 'k@10,0']);
      expect(starts(after, 'T')).toEqual(['1000', '1500']);
      sound(after);
    });

    it('番号が替わった角も、動く年までは使う', () => {
      const corner = (id: string, lon: number): readonly Pt[] => [plain[0]!, [id, lon, 0], plain[2]!, plain[3]!];
      const root = project([hist('N', [rec('N', 0, plain), rec('N', 1300, corner('k', 10)), rec('N', 1500, corner('k', 9))])]);
      const after = add(root, 'T', 1000, box('t', 10, 0, 20, 10));
      expect([1000, 1300, 1500].map((year) => at(after, 'T', year).find((v) => v.endsWith('@10,0')))).toEqual(['n1@10,0', 'k@10,0', 'n1@10,0']);
      expect(starts(after, 'T')).toEqual(['1000', '1300', '1500']);
      sound(after);
    });

    it('番号が替わった角を地図で動かした場合も、動く年まで使う', () => {
      const swapped: readonly Pt[] = [plain[0]!, ['k', 10, 0], plain[2]!, plain[3]!];
      const rig = createEditRig([hist('N', [rec('N', 0, plain), rec('N', 1300, swapped)])], { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 0 });
      rig.use(Y(1500), TOOL_ID.EditVertex, 'N');
      expect(rig.drag([10, 0], [9, 0])).toBe('committed');
      const after = add(rig.root, 'T', 1000, box('t', 10, 0, 20, 10));
      expect(starts(after, 'T')).toEqual(['1000', '1300', '1500']);
      expect([1000, 1300, 1500].map((year) => at(after, 'T', year).find((v) => v.endsWith('@10,0')))).toEqual(['n1@10,0', 'k@10,0', 'n1@10,0']);
      sound(after);
    });

    it('同じ年に別々の頂点だった角へは、元の角を持つ隣が終わった後の年にも替えない', () => {
      // 1200〜1500 年は、同じ位置に N の n1 と M の k が別々にある。1500 年からは k だけが残る。
      const root = project([
        hist('N', [{ ...rec('N', 0, plain), end: 1500 }]),
        hist('M', [rec('M', 1200, [['m0', 0, -10], ['m1', 10, -10], ['k', 10, 0], ['m3', 0, 0]])]),
      ]);
      const after = add(root, 'T', 1000, box('t', 10, 0, 20, 10));
      expect([1000, 1200, 1500].map((year) => at(after, 'T', year).find((v) => v.endsWith('@10,0')))).toEqual(['n1@10,0', 'n1@10,0', 'n1@10,0']);
      expect(starts(after, 'T')).toEqual(['1000']);
      expect(issues(after)).toEqual([]);
    });

    it('同じ位置に別々の頂点が 2 つある年からは、どちらにも替えない', () => {
      const root = project([
        hist('N', [rec('N', 0, plain), rec('N', 1500, mid2('m3', 10))]),
        hist('W', [rec('W', 1500, [['m4', 10, 5], ['w1', 5, 30], ['w2', 0, 30]])]),
      ]);
      const after = add(root, 'T', 1000, [['t0', 10, 5], ['t1', 20, 5], ['t2', 20, 10], ['n2', 10, 10]], ['N', 'T', 'W']);
      expect(idsOf(after, [1000]).concat(at(after, 'T', 1500).filter((v) => v.startsWith('t0')))).toEqual(['t0@10,5', 't0@10,5']);
    });
  });

  it('同じ番号の角が境から離れて戻ると、接する期間ごとに共有する', () => {
    const tip = (lon: number): readonly Pt[] => [['a', 0, 4], ['m', lon, 5], ['b', 0, 6]];
    const root = project([hist('N', [rec('N', 0, tip(10)), rec('N', 1200, tip(9)), rec('N', 1400, tip(10)), rec('N', 1600, tip(8))])]);
    const after = add(root, 'T', 1000, box('t', 10, 0, 20, 10));
    expect(starts(after, 'T')).toEqual(['1000', '1200', '1400', '1600']);
    expect([1000, 1200, 1400, 1600].map((year) => at(after, 'T', year).includes('m@10,5'))).toEqual([true, false, true, false]);
    sound(after);
  });

  it('隣の角が同じ辺の上で位置を変えると、どちらの位置でも共有し、形は変えない', () => {
    const tip = (lat: number): readonly Pt[] => [['a', 0, 4], ['m', 10, lat], ['b', 0, 6]];
    const root = project([hist('N', [rec('N', 0, tip(5)), rec('N', 1200, tip(6))])]);
    const after = add(root, 'T', 1000, box('t', 10, 0, 20, 10));
    expect(at(after, 'T', 1000)).toContain('m@10,5');
    expect(at(after, 'T', 1200)).toContain('m@10,6');
    sound(after);
  });

  it('境に沿って動いた角は、新しい位置を辺の途中に持つ別の隣に交代した年に外す', () => {
    const tip = (lat: number): readonly Pt[] => [['a', 0, 4], ['m', 10, lat], ['b', 0, 6]];
    const root = project([
      hist('N', [rec('N', 0, tip(5)), { ...rec('N', 1200, tip(7)), end: 1500 }]),
      hist('S', [rec('S', 1500, box('s', 0, 6, 10, 8))]),
    ]);
    const after = add(root, 'T', 1000, box('t', 10, 0, 20, 10));
    expect(at(after, 'T', 1000)).toContain('m@10,5');
    expect(at(after, 'T', 1200)).toContain('m@10,7');
    expect(at(after, 'T', 1500)).not.toContain('m@10,7');
    expect(starts(after, 'T')).toEqual(['1000', '1200', '1500']);
    sound(after);
  });

  it('隣の頂点が境に来る年から動く年までだけ共有する', () => {
    const moved: readonly Pt[] = [plain[0]!, plain[1]!, ['m', 9, 5], plain[2]!, plain[3]!];
    const root = project([hist('N', [rec('N', 0, plain), rec('N', 1200, mid), rec('N', 1400, moved)])]);
    const after = add(root, 'T', 1000, T);
    expect(starts(after, 'T')).toEqual(['1000', '1200', '1400']);
    expect([1000, 1200, 1400].map((year) => at(after, 'T', year).includes('m@10,5'))).toEqual([false, true, false]);
    sound(after);
  });

  it('地図で隣の頂点を動かしてから古い年に描いても、動く年で共有を終える', () => {
    const rig = createEditRig([hist('N', [rec('N', 0, mid)])], { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 0 });
    rig.use(Y(1400), TOOL_ID.EditVertex, 'N');
    expect(rig.drag([10, 5], [9, 5])).toBe('committed');
    const after = add(rig.root, 'T', 1000, T);
    expect(starts(after, 'T')).toEqual(['1000', '1400']);
    expect(at(after, 'T', 1000)).toContain('m@10,5');
    expect(at(after, 'T', 1400)).not.toContain('m@10,5');
    sound(after);
  });

  it('隣の角だけが接する所に描くときも、角が離れる年まで共有する', () => {
    const tip: readonly Pt[] = [['a', 0, 4], ['m', 10, 5], ['b', 0, 6]];
    const rig = createEditRig([hist('N', [rec('N', 0, tip)])], { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 0 });
    rig.use(Y(1400), TOOL_ID.EditVertex, 'N');
    expect(rig.drag([10, 5], [9, 5])).toBe('committed');
    const after = add(rig.root, 'T', 1000, box('t', 10, 0, 20, 10));
    expect(starts(after, 'T')).toEqual(['1000', '1400']);
    expect(at(after, 'T', 1000)).toContain('m@10,5');
    expect(at(after, 'T', 1400)).not.toContain('m@10,5');
    sound(after);
  });
});

describe('存在しない年の記録', () => {
  // D は 100〜200 年は P の、200 年からは Q の直轄領という記録。Q は 300 年からなので、200〜300 年の D は存在しない。
  const country = (id: string) => ({ features: [aggOf(id)], vertices: [] });
  const plain: readonly Pt[] = [['q', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['p', 10, 10]];
  const mid: readonly Pt[] = [plain[0]!, plain[1]!, ['m', 20, 5], plain[2]!, plain[3]!];
  const domain = (parent: string, year: number, ring: readonly Pt[]): EntrySpec =>
    ({ year, features: [leafOf('D', ring.map(([v]) => v), { parent, directDomain: true })], vertices: verts(ring) });
  const seat = (id: string, parent: string, w: number, year: number): EntrySpec => {
    const ring = box(id.toLowerCase(), w, 0, w + 5, 5);
    return { year, features: [leafOf(id, ring.map(([v]) => v), { parent })], vertices: verts(ring) };
  };
  const root = project([
    hist('P', [{ year: 100, end: 200, ...country('P') }]), hist('Q', [{ year: 300, ...country('Q') }]),
    hist('A', [seat('A', 'P', 60, 100)]), hist('B', [seat('B', 'Q', 70, 300)]),
    hist('D', [domain('P', 100, plain), domain('Q', 200, mid), domain('Q', 300, plain)]),
  ]);

  it('隣の記録だけがあって隣が存在しない年の頂点は、描いた面に入らず、歴史の錨も分かれない', () => {
    const after = add(root, 'T', 150, [['d1', 20, 0], ['t1', 30, 0], ['t2', 30, 10], ['d2', 20, 10]]);
    expect(starts(after, 'T')).toEqual(['150']);
    expect(issues(after)).toEqual(issues(root));
  });

  it('描いた角は、隣が存在しない年の記録には入らない', () => {
    const after = add(root, 'T', 150, [['d1', 20, 0], ['t1', 30, 0], ['t2', 30, 7], ['t3', 20, 7]]);
    const ringOf = (r: DomainRoot, year: number): readonly string[] => {
      const f = r.histories.find((h) => h.featureId === F('D'))!.series.entries.find((e) => e.start.year === year)!.anchor.snapshot.features[0]!;
      return f.kind === 'leaf' ? f.shape.rings[0]!.vertexIds.map(String) : [];
    };
    expect([150, 300].map((year) => ringOf(after, year).includes('t3'))).toEqual([true, true]);
    expect(ringOf(after, 200)).toEqual(ringOf(root, 200));
    expect(issues(after)).toEqual(issues(root));
  });
});

describe('まだ存在しない隣の境に接する所へ、角を動かした後で、もう一度動かす', () => {
  // D は 300 年から存在する。F の角を 250 年に D の西の辺の途中 (10,5) へ置き、260 年に離す。
  const F0 = hist('F', [rec('F', 100, box('f', 0, 1, 5, 5))]);
  const west: readonly Pt[] = [['d0', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['d3', 10, 10]];
  const move = (root: DomainRoot, year: number, from: string, to: string, lon: number, lat: number): DomainRoot => {
    let n = 0;
    const result = createLiveShapeEditBinding({
      getRoot: () => root, nextVertexId: () => asVertexId(`m-${String((n += 1))}`), nextRingId: () => asRingId(`m-${String((n += 1))}`),
    }, UI_COMMAND_LABEL.VertexMove).startProcess(createEditProposal(F('F'), Y(year), {
      feature: featuresAt(root, Y(year)).find((f) => f.id === F('F'))!, vertices: verts([[to, lon, lat]]),
      movedVertexRenames: new Map([[asVertexId(from), asVertexId(to)]]),
    }));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
    return result.state;
  };
  const domain = [
    hist('Q', [{ year: 300, features: [aggOf('Q')], vertices: [] }]),
    hist('D', [{ year: 200, features: [leafOf('D', west.map(([v]) => v), { parent: 'Q', directDomain: true })], vertices: verts(west) }]),
    hist('C', [{ year: 300, features: [leafOf('C', ['d1', 'c1', 'c2', 'd2'], { parent: 'Q' })], vertices: verts([['d1', 20, 0], ['c1', 30, 0], ['c2', 30, 10], ['d2', 20, 10]]) }]),
  ];
  it.each([
    ['ふつうの面', [hist('D', [rec('D', 300, west)])]],
    ['国の始まる 300 年から存在する直轄領', domain],
  ] as const)('%s: 角を共有して描いておいたのと同じく、300 年からの隣も一緒に動く', (_name, neighbours) => {
    const placed = move(project([F0, ...neighbours]), 250, 'f2', 'n1', 10, 5);
    expect(at(placed, 'D', 300)).toEqual(['d0@10,0', 'd1@20,0', 'd2@20,10', 'd3@10,10', 'n1@10,5']);
    const alone = move(project([F0]), 250, 'f2', 'n1', 10, 5);
    const drawn = { ...alone, histories: [...alone.histories, hist('D', [rec('D', 300, [...west, ['n1', 10, 5]])])] };
    const [after, control] = [placed, drawn].map((r) => move(r, 260, 'n1', 'n2', 7, 3)) as [DomainRoot, DomainRoot];
    for (const year of [300, 3000]) {
      expect(at(control, 'D', year), String(year)).toContain('n2@7,3');
      for (const id of ['D', 'F']) expect(at(after, id, year), `${id} ${String(year)}`).toEqual(at(control, id, year));
    }
    expect(issues(after)).toEqual([]);
    expect(reopen(after).histories).toEqual(after.histories);
    // B324: 直轄領の 250 年は、記録があるだけで存在しない年。250 年の境界は通知せず、300 年からは
    // 共有している。
    const notices = checkConsistency(after, calendar).notices ?? [];
    expect(notices).toEqual([]);
  });
});

describe('重なりを解決した境', () => {
  it('削る面がもとから持つ角も、残す面の辺に付いた年から離れる年まで共有する', () => {
    const before: readonly Pt[] = [['a', 0, 0], ['m', 10, 0], ['b', 15, 5], ['c', 0, 10]];
    const later: readonly Pt[] = [['a', 0, 0], ['m', 8, 0], ['b', 9, 5], ['c', 0, 10]];
    const root = project([hist('N', [rec('N', 0, before), rec('N', 1500, later)])]);
    const after = add(root, 'T', 1000, box('t', 10, -5, 20, 15), ['T', 'N']);
    expect(at(after, 'N', 1000)).toContain('m@10,0');
    expect(at(after, 'T', 1000)).toContain('m@10,0');
    expect(starts(after, 'T')).toEqual(['1000', '1500']);
    expect(at(after, 'T', 1500)).toEqual(at(after, 'T', 1000).filter((v) => v !== 'm@10,0'));
    sound(after);
  });

  it('削った面も、新しい境に接する隣の角を動く年まで共有する', () => {
    const tip = (lon: number): readonly Pt[] => [['a', 0, 4], ['m', lon, 5], ['b', 0, 6]];
    const root = project([
      hist('N', [rec('N', 0, tip(10)), rec('N', 1500, tip(8))]),
      hist('P', [rec('P', 0, box('p', 15, 0, 25, 10))]),
    ]);
    const after = add(root, 'T', 1000, box('t', 10, 1, 20, 9), ['P', 'T']);
    expect(starts(after, 'T')).toEqual(['1000', '1500']);
    expect(at(after, 'T', 1000)).toContain('m@10,5');
    expect(at(after, 'T', 1500)).toEqual(at(after, 'T', 1000).filter((v) => v !== 'm@10,5'));
    sound(after);
  });

  it('後の年に削った面の角が、描いた面の古い年の境にも入ったら、その年に接する第三の面にも入り、歴史の錨は増えない', () => {
    // T の西の辺には、1500 年まで Z が接し、1500 年からは X が重なる。X を削ると、角 (10,4)・(10,6) が T の 1000 年の記録に入る。
    const T: readonly Pt[] = [['z1', 10, 0], ['t1', 20, 0], ['t2', 20, 10], ['z2', 10, 10]];
    const Z: readonly Pt[] = [['z0', 0, 0], ['z1', 10, 0], ['z2', 10, 10], ['z3', 0, 10]];
    const root = project([hist('Z', [{ ...rec('Z', 0, Z), end: 1500 }]), hist('X', [rec('X', 1500, box('x', 2, 4, 15, 6))])]);
    const after = add(root, 'T', 1000, T, ['T', 'X', 'Z']);
    const corners = at(after, 'X', 1500).filter((v) => /@10,[46]$/.test(v));
    expect(corners).toHaveLength(2);
    for (const corner of corners) {
      expect(at(after, 'T', 1000)).toContain(corner);
      expect(at(after, 'Z', 1000)).toContain(corner);
    }
    expect(['T', 'X', 'Z'].map((id) => starts(after, id))).toEqual([['1000'], ['1500'], ['0-1500']]);
    sound(after);
  });

  it('削りでできた角は、重なりの相手でない面が同じ位置に持つ角には付け替えない', () => {
    // B は P の東の辺に接する。B の角 b3 (4,2) は P の辺の途中に乗り、P は持たない（前からの記録）。P に重ねて描いた T を
    // 削ると、T の角も (4,2) に来る。T の角になるのは、P の辺を切った新しい頂点で、b3 ではない。
    const root = project([hist('P', [rec('P', 0, box('p', 0, 0, 4, 4))]), hist('B', [rec('B', 0, box('b', 4, 0, 5, 2))])]);
    const after = add(root, 'T', 1000, box('t', 2, 2, 6, 6), ['P', 'B', 'T']);
    const corner = at(after, 'T', 1000).find((v) => v.endsWith('@4,2'))!;
    expect(corner).not.toBe('b3@4,2');
    expect(at(after, 'P', 1000)).toContain(corner);
    expect(at(after, 'B', 1000)).toEqual(at(root, 'B', 1000));
    expect(at(after, 'T', 1000)).toContain('p2@4,4');
    expect(issues(after)).toEqual([]);
  });

  it('分かれた辺の一部を共有する子が、別の年に持つ長い辺にも切り口を入れる', () => {
    const a: Pt = ['a', 10, 0];
    const n: Pt = ['n', 10, 8];
    const east: readonly Pt[] = [a, ['d1', 20, 0], ['d2', 20, 10], ['b', 10, 10]];
    const domain = (year: number, ring: readonly Pt[]): EntrySpec => ({
      year, vertices: verts(ring), features: [leafOf('D', ring.map(([id]) => id), { parent: 'P', directDomain: true })],
    });
    const west: readonly Pt[] = [['c0', 0, 0], a, n, ['c3', 0, 8]];
    const root = project([
      hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
      hist('D', [domain(1000, [...east, n]), domain(1500, east)]),
      hist('C', [
        { ...rec('C', 900, box('c', 0, 0, 10, 9)), end: 1000 },
        { year: 1000, end: 1500, vertices: verts(west), features: [leafOf('C', west.map(([id]) => id), { parent: 'P' })] },
      ]),
    ]);
    const after = add(root, 'X', 1500, box('x', 2, 4, 15, 6), ['P', 'D', 'X']);
    const cuts = at(after, 'X', 1500).filter((v) => /@10,[46]$/.test(v));
    expect(cuts).toHaveLength(2);
    const saved = reopen(after);
    for (const [id, year] of [['D', 1000], ['C', 1000], ['C', 900]] as const) {
      expect(at(saved, id, year)).toEqual(expect.arrayContaining(cuts));
      expect(areaX2(saved, id, year)).toBe(areaX2(root, id, year));
      expect(starts(saved, id)).toEqual(starts(root, id));
    }
    sound(after);
  });

  // 1000 年の境は切り口の 1 目盛り隣で分かれる。900 年の子は、別の id か同じ id の両端を持つ斜めの辺を引く。
  it.each([['境の全体', true, false], ['境の一部で、両端の id が同じ', false, true]] as const)(
    '切り口の隣で分かれた境でも、別の年の斜めの辺は変えず、その先のまっすぐな辺には入れる（子は%s）', (_name, full, sameIds) => {
      const a: Pt = ['a', 10, 0];
      const near: readonly Pt[] = [['n', 10, 4.0000001], ['m', 10, 5.9999999]];
      const b: Pt = ['b', 10, 10];
      const later: readonly Pt[] = [a, ['d1', 20, 0], ['d2', 20, 10], b];
      const domain = (year: number, ring: readonly Pt[]): EntrySpec => ({
        year, vertices: verts(ring), features: [leafOf('D', ring.map(([id]) => id), { parent: 'P', directDomain: true })],
      });
      const west: readonly Pt[] = [['c0', 0, 0], a, ...near, ...(full ? [b] : []), ['c3', 0, full ? 10 : 5.9999999]];
      const [low, high] = sameIds ? ['a', 'n'] : ['e1', 'e2'];
      const slanted: readonly Pt[] = [['e0', 0, 0], [low, 10, 0], [high, 10.0000001, 9], ['e3', 0, 9]];
      const root = project([
        hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
        hist('D', [domain(1000, [...later, ...[...near].reverse()]), domain(1500, later)]),
        hist('C', [
          { ...rec('C', 900, slanted), end: 1000 },
          { year: 1000, end: 1500, vertices: verts(west), features: [leafOf('C', west.map(([id]) => id), { parent: 'P' })] },
        ]),
        hist('B', [{ ...rec('B', 800, [[low, 10, 0], ['b1', 20, 0], ['b2', 20, 9], [high, 10, 9]]), end: 900 }]),
      ]);
      const after = add(root, 'X', 1500, box('x', 2, 4, 15, 6), ['P', 'D', 'X']);
      const saved = reopen(after);
      expect(at(saved, 'C', 900)).toEqual(at(root, 'C', 900));
      expect(areaX2(saved, 'C', 900)).toBe(areaX2(root, 'C', 900));
      const cuts = at(after, 'X', 1500).filter((v) => /@10,[46]$/.test(v));
      expect(cuts).toHaveLength(2);
      expect(at(saved, 'B', 800)).toEqual(expect.arrayContaining(cuts));
      sound(after);
    },
  );

  /** 1000 年は途中の頂点 `mid` で分かれ、1500 年からはまっすぐな境を持つ直轄領 D と、1500 年に終わる子 C。C は、`whole` なら境の全体、偽なら `mid` より北だけを持つ。 */
  const dividedBorder = (b: Pt, mid: Pt, whole = false): DomainRoot => {
    const a: Pt = ['a', 10, 0];
    const later: readonly Pt[] = [a, ['d1', 20, 0], ['d2', 20, 10], b];
    const domain = (year: number, ring: readonly Pt[]): EntrySpec => ({
      year, vertices: verts(ring), features: [leafOf('D', ring.map(([id]) => id), { parent: 'P', directDomain: true })],
    });
    const west: readonly Pt[] = [['c0', 0, whole ? 0 : mid[2]], ...(whole ? [a] : []), mid, b, ['c3', 0, 10]];
    return project([
      hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
      hist('D', [domain(1000, [...later, mid]), domain(1500, later)]),
      hist('C', [{ year: 1000, end: 1500, vertices: verts(west), features: [leafOf('C', west.map(([id]) => id), { parent: 'P' })] }]),
    ]);
  };

  it.each([false, true])('端に近い切り口が別の面との境を壊す年にも、もう一方の切り口は両側に入れる（別の面 %s）', (withZ) => {
    const root = dividedBorder(['b', 10, 10], ['n', 10, 4.0000001]);
    const Z: readonly Pt[] = [['z0', 0, 0], ['z1', 9, 0], ['n', 10, 4.0000001]];
    const before: DomainRoot = withZ ? { ...root, histories: [...root.histories, hist('Z', [{ ...rec('Z', 1000, Z), end: 1500 }])] } : root;
    const after = add(before, 'X', 1500, box('x', 2, 4, 15, 6), ['P', 'D', 'X']);
    const upper = at(after, 'X', 1500).find((v) => v.endsWith('@10,6'))!;
    for (const id of ['D', 'C']) {
      expect(at(after, id, 1000)).toContain(upper);
      expect(areaX2(after, id, 1000)).toBe(areaX2(before, id, 1000));
      expect(starts(after, id)).toEqual(starts(before, id));
    }
    expect(at(after, 'D', 1000).some((v) => v.endsWith('@10,4'))).toBe(!withZ);
    sound(after);
  });

  it('古い年の境が 1 目盛りだけ斜めでも、その年の形を分割した後に、より新しい年の境を共有する', () => {
    const root = dividedBorder(['b', 10, 10], ['n', 9.9999999, 4.0000001]);
    const added = reopen(add(root, 'X', 1500, box('x', 2, 4, 15, 6), ['P', 'D', 'X']));
    const upper = at(added, 'X', 1500).find((v) => v.endsWith('@10,6'))!;
    for (const id of ['D', 'C']) expect(at(added, id, 1000)).toContain(upper);
    const after = splitLeaf(added, 'C', 1100, [[-1, 7.1], [11, 5.9]]);
    const shared = ['D', 'N', 'X'].map((id) => at(after, id, 1500).find((v) => v.endsWith('@10,6')));
    expect(shared[0]).toBeDefined();
    expect(shared).toEqual([shared[0], shared[0], shared[0]]);
    sound(after);
  });

  it('斜めの境の線から丸めの分だけ外れる切り口も、途中の頂点で分かれた古い年の両側に入れる', () => {
    const root = dividedBorder(['b', 11.0000001, 10], ['n', 10.8000001, 8], true);
    const after = add(root, 'X', 1500, box('x', 2, 4, 15, 6), ['P', 'D', 'X']);
    const cuts = at(after, 'X', 1500).filter((v) => /@10\.\d+,[46]$/.test(v));
    expect(cuts).toHaveLength(2);
    for (const id of ['D', 'C']) expect(at(after, id, 1000)).toEqual(expect.arrayContaining(cuts));
    sound(after);
  });

  it.each(['全体', '南側', '全体から南側'])('直轄領と子が 1 目盛り隣に頂点を持つ年にも、切り口を両方に入れる（%s）', (span) => {
    const edge: readonly Pt[] = [['a', 10, 0], ['b', 10, 10]];
    const near: Pt = ['n', 10, 4.0000001];
    const domain = (year: number, ring: readonly Pt[]): EntrySpec => ({
      year, vertices: verts(ring), features: [leafOf('D', ring.map(([id]) => id), { parent: 'P', directDomain: true })],
    });
    const later: readonly Pt[] = [edge[0]!, ['d1', 20, 0], ['d2', 20, 10], edge[1]!];
    const child = (year: number, full: boolean): EntrySpec => {
      const ring: readonly Pt[] = [['c0', 0, 0], edge[0]!, near, ...(full ? [edge[1]!] : []), ['c3', 0, full ? 10 : near[2]]];
      return {
        year, end: year === 1000 && span === '全体から南側' ? 1200 : 1500, vertices: verts(ring),
        features: [leafOf('C', ring.map(([id]) => id), { parent: 'P' })],
      };
    };
    const root = project([
      hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
      hist('D', [domain(1000, [...later, near]), domain(1500, later)]),
      hist('C', span === '全体から南側' ? [child(1000, true), child(1200, false)] : [child(1000, span === '全体')]),
    ]);
    const after = add(root, 'X', 1500, box('x', 2, 4, 15, 6), ['P', 'D', 'X']);
    const cuts = at(after, 'X', 1500).filter((v) => /@10,[46]$/.test(v));
    expect(cuts).toHaveLength(2);
    for (const id of ['D', 'C']) {
      for (const year of [1000, 1200]) {
        const full = id === 'D' || span === '全体' || (span === '全体から南側' && year === 1000);
        const expected = full ? cuts : cuts.filter((v) => v.endsWith('@10,4'));
        expect(at(after, id, year)).toEqual(expect.arrayContaining([...expected, 'n@10,4.0000001']));
        expect(areaX2(reopen(after), id, year)).toBe(areaX2(root, id, year));
      }
      expect(starts(after, id)).toEqual(starts(root, id));
    }
    sound(after);
  });

  it.each([19, 14.0000001, 14.0000003])('削った面が引き継いだ角は、反対側で接する面にも入る（東端 %s）', (east) => {
    // T の角 (14,6) は、1500 年までは P の角 p1 で、1500 年からは Q の南の辺の途中に来る。
    const later: readonly Pt[] = [['p0', 7, 6], ['q0', 11, 6], ['q3', 11, 8], ['r', 11, 13], ['p3', 7, 13]];
    const root = project([
      hist('P', [rec('P', 1000, box('p', 7, 6, 14, 13)), rec('P', 1500, later)]),
      hist('Q', [rec('Q', 1500, box('q', 11, 6, east, 8))]),
    ]);
    const after = add(root, 'T', 900, [['t0', 6, 2], ['t1', 14, 2], ['t2', 14, 7], ['t3', 6, 8]], ['P', 'Q', 'T']);
    expect(at(after, 'T', 1500)).toContain('p1@14,6');
    expect(at(after, 'Q', 1500)).toContain('p1@14,6');
    expect(at(after, 'Q', 1500)).toContain(`q1@${String(east)},6`);
    expect(starts(after, 'Q')).toEqual(['1500']);
    expect(areaX2(reopen(after), 'Q', 1500)).toBe(areaX2(root, 'Q', 1500));
    sound(after);
  });
});

describe('辺へ足した頂点と、より新しい年の隣（B732）', () => {
  it('隣の辺がより新しい年に途中の頂点で分かれていても、その年の隣に入る', () => {
    const A: readonly Pt[] = [['a1', 0, 0], ['p', 10, 0], ['q', 10, 10], ['a4', 0, 10]];
    const B: readonly Pt[] = [['p', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['q', 10, 10]];
    const split: readonly Pt[] = [...B, ['m', 10, 8]];
    const rig = createEditRig([hist('A', [rec('A', 0, A)]), hist('B', [rec('B', 0, B), rec('B', 1500, split)])], { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 0 });
    rig.use(Y(1000), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([10, 5], [10, 6])).toBe('committed');
    const added = at(rig.root, 'A', 1000).find((v) => v.endsWith('@10,6'))!;
    for (const year of [1000, 1500]) expect(at(rig.root, 'B', year)).toContain(added);
    expect(at(rig.root, 'B', 999)).not.toContain(added);
    expect(starts(rig.root, 'B')).toEqual(['0', '1000', '1500']);
    expect(issues(rig.root)).toEqual([]);
  });
});
