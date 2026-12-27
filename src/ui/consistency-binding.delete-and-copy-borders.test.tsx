// 頂点の削除と錨編集でできた境にも、隣が前から持つ頂点を入れる（要件定義書 §4.7 の原則 9。B973 と同じ決まり）。
//
//   npx vitest run src/ui/consistency-binding.delete-and-copy-borders.test.tsx

import { describe, expect, it } from 'vitest';

import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { ANCHOR_EDIT_ITEM } from '../domain/editing/anchor-edit';
import { asAnchorId, asRingId, asVertexId } from '../domain/ids';

import { createLiveAnchorEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createEditRig, shapesAt } from './fixtures-edit-rig';
import { F, Y, hist, issues, leafOf, project, starts, verts, type EntrySpec } from './fixtures-vanish-shape';
import { TOOL_ID } from './shell/tools';

type Pt = readonly [string, number, number];
const rec = (id: string, year: number, ring: readonly Pt[]): EntrySpec =>
  ({ year, features: [leafOf(id, ring.map(([v]) => v))], vertices: verts(ring) });
const at = (root: DomainRoot, id: string, year: number): string[] =>
  shapesAt(root, Y(year)).get(id)![0]!.map((v) => `${v.id}@${String(v.lon)},${String(v.lat)}`);

const west = (...mid: readonly Pt[]): readonly Pt[] => [['w0', 0, 0], ['n1', 10, 0], ...mid, ['n2', 10, 10], ['w3', 0, 10]];
const dented: readonly Pt[] = [['n1', 10, 0], ['a1', 20, 0], ['a2', 20, 10], ['n2', 10, 10], ['a4', 12, 5]];
const plain: readonly Pt[] = [['n1', 10, 0], ['a1', 20, 0], ['a2', 20, 10], ['n2', 10, 10]];
const M: Pt = ['m', 10, 5];

describe('頂点の削除でできた境', () => {
  const rigOf = (...specs: Parameters<typeof project>[0]) => createEditRig(project(specs).histories, { snapDistancePx: 0, zoom: 20, centerLon: 10, centerLat: 5 });

  it('隣が境の途中に前から持つ頂点が入り、後で動かすと一緒に動く。取り消すと戻る', () => {
    const rig = rigOf(hist('N', [rec('N', 0, west(M))]), hist('A', [rec('A', 0, dented)]));
    const before = rig.root;
    expect(rig.deleteVertices('A', Y(1000), ['a4'])).toBe('committed');
    expect(at(rig.root, 'A', 1000)).toEqual(['n1@10,0', 'a1@20,0', 'a2@20,10', 'n2@10,10', 'm@10,5']);
    expect(starts(rig.root, 'A')).toEqual(['0', '1000']);
    expect(starts(rig.root, 'N')).toEqual(['0']);
    expect(issues(rig.root)).toEqual([]);
    expect(at(rig.commands[0]!.undo(rig.root).state, 'A', 1000)).toEqual(at(before, 'A', 1000));
    rig.use(Y(1000), TOOL_ID.EditVertex, 'N');
    rig.selectVertices('N', ['m']);
    expect(rig.drag([10, 5], [11, 6])).toBe('committed');
    const [n, a] = ['N', 'A'].map((id) => at(rig.root, id, 1000).find((v) => v.endsWith('@11,6')));
    expect(a).toBeDefined();
    expect(a).toBe(n);
  });

  it('隣がより新しい年から持つ頂点は、その年から入る', () => {
    const rig = rigOf(hist('N', [rec('N', 0, west()), rec('N', 1500, west(M))]), hist('A', [rec('A', 0, dented)]));
    expect(rig.deleteVertices('A', Y(1000), ['a4'])).toBe('committed');
    expect(at(rig.root, 'A', 1000)).not.toContain('m@10,5');
    expect(at(rig.root, 'A', 1500)).toContain('m@10,5');
    expect(starts(rig.root, 'A')).toEqual(['0', '1000', '1500']);
  });

  it('削除の前から境の途中に乗っていた隣の頂点は入れない', () => {
    const loose: readonly Pt[] = [['a0', 10, 0], ['a1', 20, 0], ['a5', 22, 5], ['a2', 20, 10], ['a3', 10, 10]];
    const rig = rigOf(hist('N', [rec('N', 0, west(M))]), hist('A', [rec('A', 0, loose)]));
    expect(rig.deleteVertices('A', Y(1000), ['a5'])).toBe('committed');
    expect(at(rig.root, 'A', 1000)).toEqual(['a0@10,0', 'a1@20,0', 'a2@20,10', 'a3@10,10']);
  });

  it('隣と共有する、境の途中の頂点を削除すると、両側から消えたままになる', () => {
    const rig = rigOf(hist('N', [rec('N', 0, west(M))]), hist('A', [rec('A', 0, [...plain, M])]));
    expect(rig.deleteVertices('A', Y(1000), ['m'])).toBe('committed');
    for (const id of ['N', 'A']) expect(at(rig.root, id, 1000)).not.toContain('m@10,5');
  });
});

describe('錨編集で写した形の境', () => {
  const copy = (root: DomainRoot, year: number): DomainRoot => {
    const result = createLiveAnchorEditBinding({
      getRoot: () => root, nextVertexId: () => asVertexId('x'), nextRingId: () => asRingId('x'),
    }).startProcess(createEditProposal(F('A'), Y(year), {
      anchorId: asAnchorId(`a-A-${String(year)}`), choices: { [ANCHOR_EDIT_ITEM.Shape]: 'older' }, mintTime: 1,
    }));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
    return result.state;
  };
  const A = [rec('A', 1000, plain), rec('A', 1300, dented), rec('A', 1600, dented)];

  it('隣が写した年に前から持つ頂点が、写した歴史の錨にだけ入る', () => {
    const root = project([hist('A', A), hist('N', [rec('N', 1200, west(M))])]);
    const after = copy(root, 1300);
    expect(at(after, 'A', 1300)).toContain('m@10,5');
    expect(starts(after, 'A')).toEqual(['1000', '1300', '1600']);
    for (const year of [1000, 1250, 1600]) expect(at(after, 'A', year)).toEqual(at(root, 'A', year));
    expect(at(after, 'N', 1300)).toEqual(at(root, 'N', 1300));
    expect(issues(after)).toEqual([]);
  });

  it('隣がより新しい年から持つ頂点は、その年から入る', () => {
    const after = copy(project([hist('A', A), hist('N', [rec('N', 1200, west()), rec('N', 1450, west(M))])]), 1300);
    expect(at(after, 'A', 1300)).not.toContain('m@10,5');
    expect(at(after, 'A', 1450)).toContain('m@10,5');
    expect(starts(after, 'A')).toEqual(['1000', '1300', '1450', '1600']);
  });
});
