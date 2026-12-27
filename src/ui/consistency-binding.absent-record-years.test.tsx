// 記録があっても地物が存在しない年には、隣の頂点も歴史の錨も入れない（技術方針 §6.24「存在しない年の記録は見ない」）。
//
//   npx vitest run src/ui/consistency-binding.absent-record-years.test.tsx

import { describe, expect, it } from 'vitest';

import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { asRingId, asVertexId } from '../domain/ids';

import { createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { shapesAt } from './fixtures-edit-rig';
import { F, Y, aggOf, hist, issues, leafOf, project, starts, verts, type EntrySpec } from './fixtures-vanish-shape';
import { featuresAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';

type Pt = readonly [string, number, number];
const rec = (id: string, year: number, ring: readonly Pt[], opts: Parameters<typeof leafOf>[2] = {}): EntrySpec =>
  ({ year, features: [leafOf(id, ring.map(([v]) => v), opts)], vertices: verts(ring) });
const box = (id: string, w: number, s: number, e: number, n: number): readonly Pt[] =>
  [[`${id}0`, w, s], [`${id}1`, e, s], [`${id}2`, e, n], [`${id}3`, w, n]];
function move(root: DomainRoot, id: string, year: number, moved: readonly Pt[]): DomainRoot {
  let n = 0;
  const feature = featuresAt(root, Y(year)).find((f) => f.id === F(id))!;
  const result = createLiveShapeEditBinding({
    getRoot: () => root, nextVertexId: () => asVertexId(`w-${String((n += 1))}`), nextRingId: () => asRingId(`w-${String((n += 1))}`),
  }, UI_COMMAND_LABEL.Edit).startProcess(createEditProposal(F(id), Y(year), buildSnapshot({ feature, vertices: verts(moved) })));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
  return result.state;
}
const at = (root: DomainRoot, id: string, year: number): string[] =>
  shapesAt(root, Y(year)).get(id)![0]!.map((v) => `${v.id}@${String(v.lon)},${String(v.lat)}`);
/** 記録そのもの（存在しない年も含む）の、歴史の錨ごとの頂点。 */
const recorded = (root: DomainRoot, id: string): readonly (readonly string[])[] =>
  root.histories.find((h) => h.featureId === F(id))!.series.entries.map(({ anchor }) => {
    const f = anchor.snapshot.features[0]!;
    return f.kind === 'leaf' ? f.shape.rings[0]!.vertexIds.map(String) : [];
  });

describe('隣の直轄領の記録が、存在し始める年より前からある', () => {
  // 国 P と州 S は 300 年から。直轄領 D が存在するのも 300 年から。記録は `from` 年からある。
  const rootWith = (from: number): DomainRoot => project([
    hist('P', [{ year: 300, features: [aggOf('P')], vertices: [] }]),
    hist('S', [rec('S', 300, box('s', 20, 0, 30, 10), { parent: 'P' })]),
    hist('D', [rec('D', from, box('d', 10, 0, 20, 10), { parent: 'P', directDomain: true })]),
    hist('F', [rec('F', 100, [['f0', 0, 0], ['f1', 5, 5], ['f2', 0, 10]])]),
  ]);

  it.each([200, 250, 260])('%i 年からの記録でも、置いた頂点は、存在し始める年から入る。存在しない年に歴史の錨はできない', (from) => {
    const root = rootWith(from);
    const placed = move(root, 'F', 250, [['f1', 10, 5]]);
    expect(at(placed, 'D', 300)).toContain('f1@10,5');
    expect(starts(placed, 'D')).toEqual([String(from), '300']);
    expect(recorded(placed, 'D')[0]).toEqual(recorded(root, 'D')[0]);
    expect(issues(placed)).toEqual(issues(root));
    // その後の移動も、記録が 300 年から始まるときと同じ結果になる。
    const moved = move(placed, 'F', 260, [['f1', 9, 5]]);
    const plain = move(move(rootWith(300), 'F', 250, [['f1', 10, 5]]), 'F', 260, [['f1', 9, 5]]);
    expect(at(moved, 'D', 300)).toEqual(at(plain, 'D', 300));
    expect(starts(moved, 'D')).toEqual([String(from), '300']);
  });

  it('存在する年に置いた頂点は、その年から入る', () => {
    const placed = move(rootWith(200), 'F', 350, [['f1', 10, 5]]);
    expect(starts(placed, 'D')).toEqual(['200', '350']);
  });
});

describe('直轄領の記録の途中に、存在しない年がある', () => {
  // D は 100〜200 年は国 P の、200 年からは国 Q の直轄領という記録。Q は 300 年からなので、200〜300 年の D は存在しない。
  const country = (id: string, year: number): EntrySpec => ({ year, features: [aggOf(id)], vertices: [] });
  const rootWith = (west: number, neighbour: readonly EntrySpec[], other?: readonly EntrySpec[]): DomainRoot => project([
    hist('P', [{ ...country('P', 100), end: 200 }]), hist('Q', [country('Q', 300)]),
    hist('A', [rec('A', 100, box('a', 60, 0, 65, 5), { parent: 'P' })]), hist('B', [rec('B', 300, box('b', 70, 0, 75, 5), { parent: 'Q' })]),
    hist('D', (['P', 'Q'] as const).map((parent, i) => rec('D', 100 + i * 100, box('d', west, 0, 20, 10), { parent, directDomain: true }))),
    hist('N', neighbour), ...(other === undefined ? [] : [hist('M', other)]),
  ]);

  it('隣の頂点の番号が存在しない年に替わるなら、存在し始める年から替わった後の頂点を使う', () => {
    // 250 年から、M が同じ位置 (10,5) に別の頂点 k を持つ。
    const root = rootWith(10, [rec('N', 100, [['n0', 0, 0], ['n1', 5, 5], ['n2', 0, 10]])], [rec('M', 250, [['k', 10, 5], ['m1', 8, 20], ['m2', 4, 20]])]);
    const placed = move(root, 'N', 150, [['n1', 10, 5]]);
    expect(at(placed, 'D', 150)).toContain('n1@10,5');
    expect(at(placed, 'D', 300)).toContain('k@10,5');
    expect(starts(placed, 'N')).toEqual(['100', '150', '250']);
    expect(starts(placed, 'D')).toEqual(['100', '150', '200', '300']);
    expect(issues(placed)).toEqual(issues(root));
  });

  it('自分の動かした角の番号が存在しない年に替わるときも、存在し始める年から替わった後の頂点を使う', () => {
    const root = rootWith(12, [rec('N', 250, [['k', 10, 0], ['n1', 4, -8], ['n2', 8, -8]])]);
    const placed = move(root, 'D', 150, [['d0', 10, 0], ['d3', 10, 10]]);
    expect(at(placed, 'D', 150)).toContain('d0@10,0');
    expect(at(placed, 'D', 300)).toContain('k@10,0');
    expect(starts(placed, 'D')).toEqual(['100', '150', '200', '300']);
    expect(issues(placed)).toEqual(issues(root));
  });

  it('隣が存在しない年に境の途中の頂点を持ち始めるなら、存在し始める年から入れる', () => {
    const plain = box('n', 0, 0, 10, 10);
    const mid: readonly Pt[] = [plain[0]!, plain[1]!, ['m', 10, 5], plain[2]!, plain[3]!];
    const root = rootWith(12, [rec('N', 100, plain), rec('N', 250, mid)]);
    const placed = move(root, 'D', 150, [['d0', 10, 0], ['d3', 10, 10]]);
    expect(at(placed, 'D', 150)).not.toContain('m@10,5');
    expect(at(placed, 'D', 300)).toContain('m@10,5');
    expect(starts(placed, 'D')).toEqual(['100', '150', '200', '300']);
    expect(issues(placed)).toEqual(issues(root));
  });
});
