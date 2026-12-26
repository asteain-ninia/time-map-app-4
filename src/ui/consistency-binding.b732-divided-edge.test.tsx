// 重なりの解決で削った角を、優先した面のより新しい年の歴史の錨にも入れる（B732）。その年に、優先した面の辺の一部を
// 別の面が削っていて、辺が途中の頂点で分かれていても入れる。分割・穴あけの切り口も同じ。
//
//   npx vitest run src/ui/consistency-binding.b732-divided-edge.test.tsx

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { referencedVertexIds, type LeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../domain/knife/proposal';
import { executeSplit } from '../domain/knife/split-geometry';
import { checkConsistency, detectUnsharedSeamInconsistencies } from '../domain/persistence/consistency';
import { createVertex, getVertex } from '../domain/vertex';
import { createVertexReuseCheck } from '../domain/vertex-reuse';
import { applyToEnd } from '../test-support/apply-to-end';
import { createLiveAddBinding, createLiveKnifeBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { Y, calendar, hist, leafOf, project, reopen, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';

let made = 0;
const access = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`made-v${String((made += 1))}`),
  nextRingId: () => asRingId(`made-r${String((made += 1))}`),
});
function committed(result: ProcessResult<DomainRoot>): DomainRoot {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 300));
  return result.state;
}
function leafAt(root: DomainRoot, id: string, year: number): LeafFeature {
  const f = featuresAt(root, Y(year)).find((x) => x.id === asFeatureId(id));
  if (f?.kind !== 'leaf') throw new Error(`${id} が ${String(year)} 年に居ない`);
  return f;
}
/** その年に面が引く頂点のうち、(lon, lat) のごく近くにあるものの id。 */
const cornerAt = (root: DomainRoot, id: string, year: number, lon: number, lat: number) =>
  referencedVertexIds(leafAt(root, id, year)).find((x) => {
    const { coordinate: p } = getVertex(verticesAt(root, Y(year)), x)!;
    return Math.abs(p.lon - lon) < 1e-5 && Math.abs(p.lat - lat) < 1e-5;
  });
const seams = (root: DomainRoot) => detectUnsharedSeamInconsistencies(root.histories, calendar).map((x) => [...x.featureIds, x.detail].map(String));

/** 面を `year` 年に追加し、重なりは `order` で先に書いた面を残す。 */
function add(root: DomainRoot, id: string, points: readonly (readonly [number, number])[], year: number, order: string): DomainRoot {
  const vertices = verts(points.map(([lon, lat], i) => [`${id}${String(i)}`, lon, lat]));
  const feature = leafOf(id, vertices.map((x) => String(x.id)));
  const proposal = createEditProposal(feature.id, Y(year), { feature, vertices, sharedCandidateIds: new Map() });
  const binding = createLiveAddBinding(access(root));
  const first = binding.startProcess(proposal);
  if (first.status !== PROCESS_STATUS.ConflictsPending) return committed(first);
  return committed(applyToEnd(binding, proposal)(first.conflicts.map((c) => {
    const [kept, trimmed] = order.indexOf(String(c.a.featureId)) < order.indexOf(String(c.b.featureId)) ? [c.a, c.b] : [c.b, c.a];
    return { conflictId: c.id, priorityFeatureId: kept.featureId, adjustFeatureId: trimmed.featureId };
  })));
}

/** 甲が 1000 年から、乙が 1600 年から居る。乙は甲の東の辺を横切り、1600 年の甲を削っている。座標は画面で描いて保存した値。 */
function kinoeAndKinoto(): DomainRoot {
  const cut = verts([['c1', 63.7391285, -16.8260916], ['c2', 39.999992, -15], ['c3', 39.999992, -7.9999984], ['c4', 60.9465643, -4.2595429]]);
  const old = verts([['k0', 0, 0], ['k1', 60, 0], ['k2', 69.999992, -45], ['k3', 0, -33.0000024]]);
  const east = verts([['o2', 66.0000048, -17.0000056], ['o3', 67.9999984, -3.0000024]]);
  return project([
    hist('甲', [
      { year: 1000, end: 1600, features: [leafOf('甲', ['k0', 'k1', 'k2', 'k3'])], vertices: old },
      { year: 1600, features: [leafOf('甲', ['k3', 'k2', 'c1', 'c2', 'c3', 'c4', 'k1', 'k0'])], vertices: [...old, ...cut] },
    ]),
    hist('乙', [{ year: 1600, features: [leafOf('乙', ['c3', 'c2', 'c1', 'o2', 'o3', 'c4'])], vertices: [...cut, ...east] }]),
  ]);
}
const HINOE = [[50, -22], [63, -29], [68, 3], [53, 4]] as const;

describe('B732: 辺の一部が削られた、より新しい年の歴史の錨にも、削った角を入れる', () => {
  it.each([['そのまま', (r: DomainRoot) => r], ['保存して開き直した後', reopen]])('丙の角が、甲の 1000 年と 1600 年の両方に入る（%s）', (_, prepare) => {
    const before = prepare(kinoeAndKinoto());
    expect(seams(before)).toEqual([]);
    const after = add(before, '丙', HINOE, 1200, '甲丙乙');
    const corner = cornerAt(after, '丙', 1200, 64.42202, -19.89909);
    expect(corner).toBeDefined();
    expect(referencedVertexIds(leafAt(after, '甲', 1000))).toContain(corner);
    expect(referencedVertexIds(leafAt(after, '甲', 1600))).toContain(corner);
    expect(seams(after)).toEqual([]);
    expect(checkConsistency(after, calendar).ok).toBe(true);
    expect(after.histories.map((h) => h.series.entries.length)).toEqual([2, 1, 1]);
  });

  it('後で角を動かすと、1600 年の甲の境も一緒に動く', () => {
    const root = add(kinoeAndKinoto(), '丙', HINOE, 1200, '甲丙乙');
    const corner = cornerAt(root, '丙', 1600, 64.42202, -19.89909)!;
    const feature = leafAt(root, '丙', 1600);
    const moved = committed(createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(feature.id, Y(1600), buildSnapshot({ feature, vertices: [createVertex(corner, { lon: 63, lat: -21 })] }))));
    for (const id of ['甲', '丙']) expect(cornerAt(moved, id, 1600, 63, -21)).toBe(corner);
    expect(seams(moved)).toEqual([]);
  });

  it('分割の切り口も、隣の分かれた辺に入る', () => {
    // 西 A と東 B が (10,0)–(10,20) を共有する。1600 年の B は、その境に自分だけの頂点 n を持つ。
    const a = verts([['a0', 0, 0], ['p', 10, 0], ['q', 10, 20], ['a3', 0, 20]]);
    const b = verts([['p', 10, 0], ['b1', 20, 0], ['b2', 20, 20], ['q', 10, 20], ['n', 10, 12]]);
    const root = project([
      hist('A', [{ year: 1000, end: 1600, features: [leafOf('A', ['a0', 'p', 'q', 'a3'])], vertices: a },
        { year: 1600, features: [leafOf('A', ['a0', 'p', 'n', 'q', 'a3'])], vertices: [...a, b[4]!] }]),
      hist('B', [{ year: 1000, end: 1600, features: [leafOf('B', ['p', 'b1', 'b2', 'q'])], vertices: b.slice(0, 4) },
        { year: 1600, features: [leafOf('B', ['p', 'b1', 'b2', 'q', 'n'])], vertices: b }]),
    ]);
    const store = verticesAt(root, Y(1000));
    const target = leafAt(root, 'A', 1000);
    const result = executeSplit(target, store, createOpenKnifeLine([{ lon: -5, lat: 4 }, { lon: 15, lat: 4 }]))!;
    const after = committed(createLiveKnifeBinding(access(root)).startProcess(toEditProposal(assembleSplitProposal({
      target, store: store.byId, result, choice: createInheritanceChoiceAt(0),
      nonInherited: { attributes: createBasicAttributes('片', 0, 9999), color: createColorInfo(true, '#111111', '#222222', '#333333') },
      ids: { ...access(root), nextFeatureId: () => asFeatureId(`made-f${String((made += 1))}`) },
      reusable: createVertexReuseCheck(root.histories, Y(1000), calendar),
    }), Y(1000))));
    for (const year of [1000, 1600]) expect(cornerAt(after, 'B', year, 10, 4)).toBeDefined();
    expect(seams(after)).toEqual([]);
  });
});
